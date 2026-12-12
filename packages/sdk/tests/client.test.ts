import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  createClient,
  type EvaluatedFlag,
  type EventSourceConstructor,
  type EventSourceLike,
  type FeatureFlagClient,
} from '../src/index.js';

interface MockServerState {
  flags: Record<string, EvaluatedFlag>;
  evaluateAllCalls: Array<{ apiKey: string | undefined; user: unknown }>;
  evaluateCalls: Array<{ flagKey: string; user: unknown }>;
  streamConnections: number;
  failEvaluateAll: boolean;
  failStreamStatus: number | null;
  sendFlagUpdated: (flagKey: string, version: number) => void;
  dropAllStreams: () => void;
  activeStreamCount: () => number;
  baseUrl: string;
  close: () => Promise<void>;
}

async function startMockServer(
  initialFlags: Record<string, EvaluatedFlag>,
): Promise<MockServerState> {
  const openStreams = new Set<http.ServerResponse>();

  const state: MockServerState = {
    flags: structuredClone(initialFlags),
    evaluateAllCalls: [],
    evaluateCalls: [],
    streamConnections: 0,
    failEvaluateAll: false,
    failStreamStatus: null,
    sendFlagUpdated: (flagKey: string, version: number) => {
      const frame = `event: flag-updated\ndata: ${JSON.stringify({ flagKey, version })}\n\n`;
      for (const res of openStreams) {
        if (!res.destroyed && !res.writableEnded) {
          res.write(frame);
        }
      }
    },
    dropAllStreams: () => {
      for (const res of openStreams) {
        res.destroy();
      }
      openStreams.clear();
    },
    activeStreamCount: () => openStreams.size,
    baseUrl: '',
    close: async () => undefined,
  };

  const server = http.createServer((req, res) => {
    const reqUrl = new URL(req.url ?? '/', 'http://127.0.0.1');

    if (req.method === 'POST' && reqUrl.pathname === '/v1/evaluate/all') {
      let rawBody = '';
      req.on('data', (chunk: Buffer) => {
        rawBody += chunk.toString('utf8');
      });
      req.on('end', () => {
        if (state.failEvaluateAll) {
          res.writeHead(503, { 'Content-Type': 'application/json' });
          res.end(
            JSON.stringify({ error: { code: 'UNAVAILABLE', message: 'down', details: null } }),
          );
          return;
        }
        const parsed = rawBody ? (JSON.parse(rawBody) as { user?: unknown }) : {};
        state.evaluateAllCalls.push({
          apiKey: req.headers['x-api-key'] as string | undefined,
          user: parsed.user,
        });
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ flags: state.flags }));
      });
      return;
    }

    if (req.method === 'POST' && reqUrl.pathname === '/v1/evaluate') {
      let rawBody = '';
      req.on('data', (chunk: Buffer) => {
        rawBody += chunk.toString('utf8');
      });
      req.on('end', () => {
        const parsed = JSON.parse(rawBody) as {
          flagKey: string;
          user?: unknown;
          defaultValue?: unknown;
        };
        state.evaluateCalls.push({ flagKey: parsed.flagKey, user: parsed.user });
        const flag = state.flags[parsed.flagKey];
        res.writeHead(200, { 'Content-Type': 'application/json' });
        if (!flag) {
          res.end(
            JSON.stringify({
              value: parsed.defaultValue ?? null,
              variant: null,
              reason: 'DEFAULT',
            }),
          );
          return;
        }
        res.end(
          JSON.stringify({
            value: flag.value,
            variant: flag.variant,
            reason: flag.reason,
          }),
        );
      });
      return;
    }

    if (req.method === 'GET' && reqUrl.pathname === '/v1/stream') {
      state.streamConnections += 1;
      if (state.failStreamStatus !== null) {
        res.writeHead(state.failStreamStatus, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({ error: { code: 'SSE_ERROR', message: 'blocked', details: null } }),
        );
        return;
      }

      res.writeHead(200, {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache',
        Connection: 'keep-alive',
      });
      res.flushHeaders();
      openStreams.add(res);
      res.on('close', () => openStreams.delete(res));
      res.write('retry: 3000\nevent: connected\ndata: {"environmentId":"env-1"}\n\n');
      return;
    }

    res.writeHead(404);
    res.end();
  });

  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve());
  });
  const addr = server.address() as { port: number };
  state.baseUrl = `http://127.0.0.1:${addr.port}`;
  state.close = () =>
    new Promise((resolve) => {
      state.dropAllStreams();
      server.closeAllConnections?.();
      server.close(() => resolve());
    });

  return state;
}

async function waitUntil(predicate: () => boolean, timeoutMs = 1500): Promise<void> {
  const start = Date.now();
  while (!predicate()) {
    if (Date.now() - start > timeoutMs) {
      throw new Error('Timed out waiting for condition');
    }
    await new Promise((r) => setTimeout(r, 15));
  }
}

const clients: FeatureFlagClient[] = [];
const servers: MockServerState[] = [];
const tempDirs: string[] = [];

afterEach(async () => {
  while (clients.length > 0) {
    clients.pop()?.close();
  }
  while (servers.length > 0) {
    await servers.pop()?.close();
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) await fs.rm(dir, { recursive: true, force: true });
  }
  vi.restoreAllMocks();
});

describe('@ffs/sdk client', () => {
  it('performs initial load and serves synchronous reads even after the server shuts down', async () => {
    const server = await startMockServer({
      'new-checkout': { value: true, variant: null, reason: 'ROLLOUT', version: 1 },
      'hero-copy': {
        value: { headline: 'Save 20%' },
        variant: 'promo',
        reason: 'VARIANT',
        version: 2,
      },
    });
    servers.push(server);

    const client = createClient({
      baseUrl: server.baseUrl,
      apiKey: 'ffs_cli_test123',
      user: { key: 'user-1', attributes: { plan: 'pro' } },
      defaults: { 'new-checkout': false, 'hero-copy': { headline: 'Default' } },
      storage: false,
    });
    clients.push(client);

    await client.ready();
    expect(server.evaluateAllCalls).toHaveLength(1);
    expect(server.evaluateAllCalls[0]?.apiKey).toBe('ffs_cli_test123');

    expect(client.isEnabled('new-checkout', false)).toBe(true);
    expect(client.getVariant('hero-copy', { headline: 'Fallback' })).toEqual({
      headline: 'Save 20%',
    });
    expect(client.getFlagDetail('hero-copy')).toEqual({
      value: { headline: 'Save 20%' },
      variant: 'promo',
      reason: 'VARIANT',
      version: 2,
    });
    await waitUntil(() => client.getStatus() === 'live');

    // Shut down server completely; cached synchronous reads still work and never throw.
    await server.close();
    expect(client.isEnabled('new-checkout', false)).toBe(true);
    expect(client.getVariant('hero-copy', { headline: 'Fallback' })).toEqual({
      headline: 'Save 20%',
    });
    expect(client.isEnabled('unknown-flag', true)).toBe(true);
  });

  it('serves safe defaults when first fetch fails and never throws', async () => {
    const client = createClient({
      baseUrl: 'http://127.0.0.1:1', // unreachable port
      apiKey: 'ffs_cli_test123',
      defaults: { 'feature-a': true, 'banner-text': 'Offline Banner' },
      timeoutMs: 150,
      reconnectBaseMs: 5000,
      storage: false,
    });
    clients.push(client);

    await expect(client.ready()).resolves.toBeUndefined();
    expect(client.isEnabled('feature-a', false)).toBe(true);
    expect(client.isEnabled('unknown-bool', true)).toBe(true);
    expect(client.isEnabled('unknown-bool', false)).toBe(false);
    expect(client.getVariant('banner-text', 'Fallback')).toBe('Offline Banner');
    expect(client.getVariant('unknown-variant', 'Fallback')).toBe('Fallback');
  });

  it('falls back to persisted JSON file cache in Node when service is unreachable', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'ffs-sdk-'));
    tempDirs.push(dir);
    const cacheFilePath = path.join(dir, 'flags.json');

    const server = await startMockServer({
      'persisted-flag': { value: true, variant: null, reason: 'ROLLOUT', version: 4 },
    });
    servers.push(server);

    const client1 = createClient({
      baseUrl: server.baseUrl,
      apiKey: 'ffs_cli_test123',
      cacheFilePath,
    });
    clients.push(client1);
    await client1.ready();
    expect(client1.isEnabled('persisted-flag', false)).toBe(true);
    client1.close();

    // Stop server, then boot a new client pointing at the same cache file.
    await server.close();
    const client2 = createClient({
      baseUrl: server.baseUrl,
      apiKey: 'ffs_cli_test123',
      cacheFilePath,
      defaults: { 'persisted-flag': false },
      timeoutMs: 150,
      reconnectBaseMs: 5000,
    });
    clients.push(client2);
    await client2.ready();
    expect(client2.isEnabled('persisted-flag', false)).toBe(true);
  });

  it('updates cache and notifies listeners on flag-updated events, and ignores older versions', async () => {
    const server = await startMockServer({
      'dark-mode': { value: false, variant: null, reason: 'DISABLED', version: 2 },
    });
    servers.push(server);

    const client = createClient({
      baseUrl: server.baseUrl,
      apiKey: 'ffs_cli_test123',
      storage: false,
    });
    clients.push(client);
    await client.ready();
    await waitUntil(() => server.activeStreamCount() === 1);

    const received: Array<{ flagKey: string; value: unknown; previousValue: unknown }> = [];
    const unsubscribe = client.onChange((ev) => {
      received.push({ flagKey: ev.flagKey, value: ev.value, previousValue: ev.previousValue });
    });

    // Stale version (< 2) must be ignored completely (no evaluate call, no listener call).
    server.sendFlagUpdated('dark-mode', 1);
    await new Promise((r) => setTimeout(r, 60));
    expect(server.evaluateCalls).toHaveLength(0);
    expect(received).toHaveLength(0);
    expect(client.isEnabled('dark-mode', true)).toBe(false);

    // Newer version (3) refetches, updates cache, and fires listener.
    server.flags['dark-mode'] = { value: true, variant: null, reason: 'ROLLOUT', version: 3 };
    server.sendFlagUpdated('dark-mode', 3);

    await waitUntil(() => received.length === 1);
    expect(received[0]).toEqual({ flagKey: 'dark-mode', value: true, previousValue: false });
    expect(client.isEnabled('dark-mode', false)).toBe(true);

    // Unsubscribe stops further notifications.
    unsubscribe();
    server.flags['dark-mode'] = { value: false, variant: null, reason: 'DISABLED', version: 4 };
    server.sendFlagUpdated('dark-mode', 4);
    await waitUntil(() => client.isEnabled('dark-mode', true) === false);
    expect(received).toHaveLength(1);
  });

  it('reconnects with exponential backoff and falls back to polling after repeated SSE failures, then recovers SSE', async () => {
    const server = await startMockServer({
      'beta-ui': { value: false, variant: null, reason: 'DISABLED', version: 1 },
    });
    servers.push(server);

    const streamTimestamps: number[] = [];
    const origFetch = globalThis.fetch;
    const wrappedFetch: typeof globalThis.fetch = (input, init) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.includes('/v1/stream')) {
        streamTimestamps.push(Date.now());
      }
      return origFetch(input, init);
    };

    server.failStreamStatus = 503;

    const client = createClient({
      baseUrl: server.baseUrl,
      apiKey: 'ffs_cli_test123',
      reconnectBaseMs: 30,
      reconnectMaxMs: 200,
      maxStreamFailuresBeforePoll: 3,
      pollIntervalMs: 50,
      fetch: wrappedFetch,
      storage: false,
    });
    clients.push(client);

    await client.ready();

    // Wait for 3 SSE failures -> polling kicks in and fetches /v1/evaluate/all again.
    const initialEvalCount = server.evaluateAllCalls.length;
    server.flags['beta-ui'] = { value: true, variant: null, reason: 'ROLLOUT', version: 2 };

    await waitUntil(() => client.isEnabled('beta-ui', false) === true, 2000);
    expect(server.evaluateAllCalls.length).toBeGreaterThan(initialEvalCount);
    expect(streamTimestamps.length).toBeGreaterThanOrEqual(3);

    // Allow SSE again; next successful poll recovers the SSE stream.
    server.failStreamStatus = null;
    await waitUntil(() => server.activeStreamCount() === 1, 2000);
  });

  it('setUser refetches flags for the new user context and notifies listeners on changes', async () => {
    const server = await startMockServer({
      'vip-feature': { value: false, variant: null, reason: 'DEFAULT', version: 1 },
    });
    servers.push(server);

    const client = createClient({
      baseUrl: server.baseUrl,
      apiKey: 'ffs_cli_test123',
      user: { key: 'free-user' },
      storage: false,
    });
    clients.push(client);
    await client.ready();
    expect(client.isEnabled('vip-feature', false)).toBe(false);

    const listener = vi.fn();
    client.onChange(listener);

    server.flags['vip-feature'] = { value: true, variant: null, reason: 'RULE_MATCH', version: 1 };
    await client.setUser({ key: 'vip-user', attributes: { plan: 'enterprise' } });

    expect(client.isEnabled('vip-feature', false)).toBe(true);
    expect(listener).toHaveBeenCalledTimes(1);
    expect(server.evaluateAllCalls.at(-1)?.user).toEqual({
      key: 'vip-user',
      attributes: { plan: 'enterprise' },
    });
  });

  it('close() closes active SSE streams and stops all timers/activity cleanly', async () => {
    const server = await startMockServer({
      'flag-1': { value: true, variant: null, reason: 'ROLLOUT', version: 1 },
    });
    servers.push(server);

    const client = createClient({
      baseUrl: server.baseUrl,
      apiKey: 'ffs_cli_test123',
      pollIntervalMs: 30,
      reconnectBaseMs: 20,
      storage: false,
    });
    clients.push(client);
    await client.ready();
    await waitUntil(() => server.activeStreamCount() === 1);

    const evalCountBeforeClose = server.evaluateAllCalls.length;
    const streamCountBeforeClose = server.streamConnections;

    client.close();
    await waitUntil(() => server.activeStreamCount() === 0);

    await new Promise((r) => setTimeout(r, 120));
    expect(server.evaluateAllCalls.length).toBe(evalCountBeforeClose);
    expect(server.streamConnections).toBe(streamCountBeforeClose);
  });

  it('supports browser EventSource and localStorage without any static Node imports in src/', async () => {
    // Verify no static node:* imports exist anywhere in packages/sdk/src.
    const srcFiles = await fs.readdir(path.resolve(import.meta.dirname, '../src'));
    for (const file of srcFiles) {
      if (!file.endsWith('.ts')) continue;
      const content = await fs.readFile(path.resolve(import.meta.dirname, '../src', file), 'utf8');
      expect(content).not.toMatch(/from\s+['"]node:/);
      expect(content).not.toMatch(/require\(['"]node:/);
    }

    const server = await startMockServer({
      'browser-flag': { value: false, variant: null, reason: 'DISABLED', version: 1 },
    });
    servers.push(server);

    const listeners = new Map<string, Array<(event: { data: string }) => void>>();
    let esClosed = false;

    const MockEventSource = function (this: EventSourceLike, _url: string) {
      return {
        addEventListener(type: string, cb: (event: { data: string }) => void) {
          const list = listeners.get(type) ?? [];
          list.push(cb);
          listeners.set(type, list);
          if (type === 'connected') {
            setTimeout(() => cb({ data: '{}' }), 0);
          }
        },
        onerror: null,
        close() {
          esClosed = true;
        },
      };
    } as unknown as EventSourceConstructor;

    const memStorage = new Map<string, string>();
    vi.stubGlobal('localStorage', {
      getItem: (k: string) => memStorage.get(k) ?? null,
      setItem: (k: string, v: string) => {
        memStorage.set(k, v);
      },
    });

    const client = createClient({
      baseUrl: server.baseUrl,
      apiKey: 'ffs_cli_browser',
      EventSource: MockEventSource,
    });
    clients.push(client);
    await client.ready();
    expect(memStorage.get('ffs_flag_cache')).toContain('browser-flag');

    server.flags['browser-flag'] = { value: true, variant: null, reason: 'ROLLOUT', version: 2 };
    for (const cb of listeners.get('flag-updated') ?? []) {
      cb({ data: JSON.stringify({ flagKey: 'browser-flag', version: 2 }) });
    }

    await waitUntil(() => client.isEnabled('browser-flag', false) === true);
    client.close();
    expect(esClosed).toBe(true);
    vi.unstubAllGlobals();
  });
});
