import http from 'node:http';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp, redactSensitiveUrl } from '../../src/app.js';
import { loadConfig } from '../../src/config/env.js';
import type { Db } from '../../src/db.js';
import { TypedEventBus } from '../../src/realtime/event-bus.js';
import { SseRegistry } from '../../src/realtime/sse-registry.js';
import { createTestPrisma, getTestDatabaseUrl, truncateAllTables } from '../helpers/pg-db.js';

interface ParsedSseChunk {
  raw: string;
  event?: string;
  data?: unknown;
  retry?: number;
  isComment?: boolean;
}

interface SseTestClient {
  statusCode: number;
  headers: http.IncomingHttpHeaders;
  events: ParsedSseChunk[];
  waitFor: (
    predicate: (chunk: ParsedSseChunk) => boolean,
    timeoutMs?: number,
  ) => Promise<ParsedSseChunk>;
  waitForClose: (timeoutMs?: number) => Promise<void>;
  close: () => Promise<void>;
}

function connectSse(url: string, headers: Record<string, string> = {}): Promise<SseTestClient> {
  return new Promise((resolve, reject) => {
    const req = http.get(url, { headers }, (res) => {
      const events: ParsedSseChunk[] = [];
      const waiters: Array<{
        predicate: (chunk: ParsedSseChunk) => boolean;
        resolve: (chunk: ParsedSseChunk) => void;
      }> = [];
      const closeWaiters: Array<() => void> = [];
      let buffer = '';
      let ended = false;

      const emitFrame = (frame: string) => {
        if (!frame.trim()) return;
        const lines = frame.split(/\r?\n/);
        const parsed: ParsedSseChunk = { raw: frame };
        const dataLines: string[] = [];

        for (const line of lines) {
          if (line.startsWith(':')) {
            parsed.isComment = true;
          } else if (line.startsWith('event:')) {
            parsed.event = line.slice('event:'.length).trim();
          } else if (line.startsWith('data:')) {
            dataLines.push(line.slice('data:'.length).trim());
          } else if (line.startsWith('retry:')) {
            parsed.retry = Number(line.slice('retry:'.length).trim());
          }
        }

        if (dataLines.length > 0) {
          const joined = dataLines.join('\n');
          try {
            parsed.data = JSON.parse(joined);
          } catch {
            parsed.data = joined;
          }
        }

        events.push(parsed);
        for (let i = waiters.length - 1; i >= 0; i--) {
          const waiter = waiters[i]!;
          if (waiter.predicate(parsed)) {
            waiters.splice(i, 1);
            waiter.resolve(parsed);
          }
        }
      };

      res.setEncoding('utf8');
      res.on('data', (chunk: string) => {
        buffer += chunk;
        const parts = buffer.split('\n\n');
        buffer = parts.pop() ?? '';
        for (const part of parts) {
          emitFrame(part);
        }
      });

      const markClosed = () => {
        if (ended) return;
        ended = true;
        for (const fn of closeWaiters.splice(0)) {
          fn();
        }
      };

      res.on('end', markClosed);
      res.on('close', markClosed);

      const client: SseTestClient = {
        statusCode: res.statusCode ?? 0,
        headers: res.headers,
        events,
        waitFor: (predicate, timeoutMs = 1000) => {
          const existing = events.find(predicate);
          if (existing) return Promise.resolve(existing);
          return new Promise((resWait, rejWait) => {
            const timer = setTimeout(() => {
              const idx = waiters.findIndex((w) => w.resolve === wrappedResolve);
              if (idx >= 0) waiters.splice(idx, 1);
              rejWait(new Error(`Timed out after ${timeoutMs}ms waiting for SSE frame`));
            }, timeoutMs);
            const wrappedResolve = (frame: ParsedSseChunk) => {
              clearTimeout(timer);
              resWait(frame);
            };
            waiters.push({ predicate, resolve: wrappedResolve });
          });
        },
        waitForClose: (timeoutMs = 1000) => {
          if (ended) return Promise.resolve();
          return new Promise((resClose, rejClose) => {
            const timer = setTimeout(() => {
              rejClose(new Error(`Timed out after ${timeoutMs}ms waiting for SSE stream close`));
            }, timeoutMs);
            closeWaiters.push(() => {
              clearTimeout(timer);
              resClose();
            });
          });
        },
        close: () =>
          new Promise((resClose) => {
            if (ended) {
              resClose();
              return;
            }
            res.once('close', () => resClose());
            req.destroy();
          }),
      };

      resolve(client);
    });

    req.on('error', reject);
  });
}

async function waitUntil(predicate: () => boolean, timeoutMs = 1000): Promise<void> {
  const start = Date.now();
  while (!predicate()) {
    if (Date.now() - start > timeoutMs) {
      throw new Error('Timed out waiting for condition');
    }
    await new Promise((r) => setTimeout(r, 15));
  }
}

let db: Db;
let app: FastifyInstance;
let bus: TypedEventBus;
let registry: SseRegistry;
let baseUrl: string;
let aliceToken: string;
let projectId: string;
let prodEnvId: string;
let stagingEnvId: string;
let prodClientKey: string;
let prodAdminKey: string;
let stagingClientKey: string;
const openClients: SseTestClient[] = [];

async function startServer(overrides: Partial<Record<string, string>> = {}) {
  const config = loadConfig({
    NODE_ENV: 'test',
    DATABASE_URL: getTestDatabaseUrl(),
    JWT_SECRET: 'test_jwt_secret_that_is_at_least_32_characters_long',
    ALLOW_REGISTRATION: 'true',
    CORS_ORIGIN: 'http://localhost:5173',
    SSE_HEARTBEAT_MS: '60',
    MAX_SSE_CONNECTIONS_PER_KEY: '50',
    RATE_LIMIT_MAX: '50',
    RATE_LIMIT_WINDOW_MS: '60000',
    ...overrides,
  });

  bus = new TypedEventBus();
  registry = new SseRegistry({
    heartbeatMs: config.SSE_HEARTBEAT_MS,
    maxConnectionsPerKey: config.MAX_SSE_CONNECTIONS_PER_KEY,
  });

  app = buildApp({ config, db, eventBus: bus, sseRegistry: registry });
  const address = await app.listen({ port: 0, host: '127.0.0.1' });
  baseUrl = address;
}

async function createApiKey(envId: string, name: string, type: 'admin' | 'server' | 'client') {
  const res = await app.inject({
    method: 'POST',
    url: `/api/v1/projects/${projectId}/environments/${envId}/api-keys`,
    headers: { authorization: `Bearer ${aliceToken}` },
    payload: { name, type },
  });
  return res.json() as { apiKey: { id: string }; rawKey: string };
}

beforeEach(async () => {
  db = createTestPrisma();
  await truncateAllTables(db);
  await startServer();

  const reg = await app.inject({
    method: 'POST',
    url: '/api/v1/auth/register',
    payload: { email: 'alice@example.com', name: 'Alice', password: 'StrongPassword123!' },
  });
  aliceToken = reg.json().accessToken as string;

  const proj = await app.inject({
    method: 'POST',
    url: '/api/v1/projects',
    headers: { authorization: `Bearer ${aliceToken}` },
    payload: { name: 'SSE Project' },
  });
  projectId = proj.json().project.id as string;

  const prodEnv = await app.inject({
    method: 'POST',
    url: `/api/v1/projects/${projectId}/environments`,
    headers: { authorization: `Bearer ${aliceToken}` },
    payload: { key: 'production' },
  });
  prodEnvId = prodEnv.json().environment.id as string;

  const stagingEnv = await app.inject({
    method: 'POST',
    url: `/api/v1/projects/${projectId}/environments`,
    headers: { authorization: `Bearer ${aliceToken}` },
    payload: { key: 'staging' },
  });
  stagingEnvId = stagingEnv.json().environment.id as string;

  prodClientKey = (await createApiKey(prodEnvId, 'Prod Client', 'client')).rawKey;
  prodAdminKey = (await createApiKey(prodEnvId, 'Prod Admin', 'admin')).rawKey;
  stagingClientKey = (await createApiKey(stagingEnvId, 'Staging Client', 'client')).rawKey;
});

afterEach(async () => {
  while (openClients.length > 0) {
    const client = openClients.pop();
    if (client) await client.close();
  }
  await app?.close();
});

describe('PostgreSQL + Real HTTP integration: GET /v1/stream SSE', () => {
  it('sets SSE & CORS headers, sends retry + connected event, and delivers flag-updated only to matching environment', async () => {
    const flagRes = await app.inject({
      method: 'POST',
      url: `/api/v1/projects/${projectId}/flags`,
      headers: { authorization: `Bearer ${aliceToken}` },
      payload: { key: 'live-flag', name: 'Live Flag', type: 'boolean', defaultValue: false },
    });
    const flagId = flagRes.json().flag.id as string;

    const prodStream = await connectSse(`${baseUrl}/v1/stream`, {
      'x-api-key': prodClientKey,
      origin: 'http://localhost:5173',
    });
    openClients.push(prodStream);

    const stagingStream = await connectSse(
      `${baseUrl}/v1/stream?apiKey=${encodeURIComponent(stagingClientKey)}`,
    );
    openClients.push(stagingStream);

    expect(prodStream.statusCode).toBe(200);
    expect(prodStream.headers['content-type']).toBe('text/event-stream');
    expect(prodStream.headers['cache-control']).toBe('no-cache');
    expect(prodStream.headers.connection).toBe('keep-alive');
    expect(prodStream.headers['x-accel-buffering']).toBe('no');
    expect(prodStream.headers['access-control-allow-origin']).toBe('http://localhost:5173');

    const connectedProd = await prodStream.waitFor((e) => e.event === 'connected');
    expect(connectedProd.retry).toBe(3000);
    expect(connectedProd.data).toEqual({ environmentId: prodEnvId });

    const connectedStaging = await stagingStream.waitFor((e) => e.event === 'connected');
    expect(connectedStaging.data).toEqual({ environmentId: stagingEnvId });

    // Toggle flag in production via management API -> must arrive within 1 second.
    const toggleRes = await app.inject({
      method: 'POST',
      url: `/api/v1/flags/${flagId}/environments/${prodEnvId}/toggle`,
      headers: { authorization: `Bearer ${aliceToken}` },
    });
    expect(toggleRes.statusCode).toBe(200);
    const expectedVersion = toggleRes.json().state.version as number;

    const updatedEvent = await prodStream.waitFor((e) => e.event === 'flag-updated', 1000);
    expect(updatedEvent.data).toEqual({ flagKey: 'live-flag', version: expectedVersion });

    // Staging client must NOT have received any flag-updated event.
    await new Promise((r) => setTimeout(r, 80));
    expect(stagingStream.events.some((e) => e.event === 'flag-updated')).toBe(false);
  });

  it('rejects bad/revoked keys with 401, admin keys with 403, and redacts query apiKey in URLs', async () => {
    expect(redactSensitiveUrl('/v1/stream?apiKey=ffs_cli_secret&foo=1')).toBe(
      '/v1/stream?apiKey=[REDACTED]&foo=1',
    );

    const badRes = await fetch(`${baseUrl}/v1/stream`, {
      headers: { 'x-api-key': 'ffs_cli_bad' },
    });
    expect(badRes.status).toBe(401);

    const adminRes = await fetch(`${baseUrl}/v1/stream?apiKey=${encodeURIComponent(prodAdminKey)}`);
    expect(adminRes.status).toBe(403);

    const temp = await createApiKey(prodEnvId, 'Temp', 'client');
    await app.inject({
      method: 'POST',
      url: `/api/v1/projects/${projectId}/environments/${prodEnvId}/api-keys/${temp.apiKey.id}/revoke`,
      headers: { authorization: `Bearer ${aliceToken}` },
    });

    const revokedRes = await fetch(
      `${baseUrl}/v1/stream?apiKey=${encodeURIComponent(temp.rawKey)}`,
    );
    expect(revokedRes.status).toBe(401);
  });

  it('sends periodic heartbeat pings and cleans up client and timer on disconnect', async () => {
    const stream = await connectSse(`${baseUrl}/v1/stream`, { 'x-api-key': prodClientKey });
    openClients.push(stream);

    await stream.waitFor((e) => e.event === 'connected');
    expect(registry.count()).toBe(1);
    expect(registry.hasActiveHeartbeat()).toBe(true);

    const ping = await stream.waitFor(
      (e) => e.isComment === true && e.raw.includes(': ping'),
      1000,
    );
    expect(ping.raw).toContain(': ping');

    await stream.close();
    await waitUntil(() => registry.count() === 0);
    expect(registry.count(prodEnvId)).toBe(0);
    expect(registry.hasActiveHeartbeat()).toBe(false);
  });

  it('enforces MAX_SSE_CONNECTIONS_PER_KEY (429) and does not consume rate limit for open SSE stream', async () => {
    await app.close();
    db = createTestPrisma();
    await startServer({ MAX_SSE_CONNECTIONS_PER_KEY: '1', RATE_LIMIT_MAX: '2' });

    const s1 = await connectSse(`${baseUrl}/v1/stream`, { 'x-api-key': prodClientKey });
    openClients.push(s1);
    await s1.waitFor((e) => e.event === 'connected');

    // Wait for >2 heartbeats to verify heartbeats do NOT burn request rate limit.
    await new Promise((r) => setTimeout(r, 150));

    // Normal /v1/evaluate still works once (count 2/2).
    const evalOk = await fetch(`${baseUrl}/v1/evaluate`, {
      method: 'POST',
      headers: { 'x-api-key': prodClientKey, 'content-type': 'application/json' },
      body: JSON.stringify({ flagKey: 'missing', user: { key: 'u1' }, defaultValue: false }),
    });
    expect(evalOk.status).toBe(200);

    // Extra SSE connection for the same key is rejected with 429 (even before rate limit, or via MAX_SSE_CONNECTIONS_PER_KEY).
    await app.close();
    db = createTestPrisma();
    await startServer({ MAX_SSE_CONNECTIONS_PER_KEY: '1', RATE_LIMIT_MAX: '20' });

    const first = await connectSse(`${baseUrl}/v1/stream`, { 'x-api-key': prodClientKey });
    openClients.push(first);
    await first.waitFor((e) => e.event === 'connected');

    const secondRes = await fetch(`${baseUrl}/v1/stream`, {
      headers: { 'x-api-key': prodClientKey },
    });
    expect(secondRes.status).toBe(429);
    const secondBody = (await secondRes.json()) as { error: { code: string } };
    expect(secondBody.error.code).toBe('RATE_LIMIT_EXCEEDED');
  });

  it('broadcasts environment-deleted and closes affected clients, and closeAll ends streams on shutdown with zero leftover listeners', async () => {
    const stagingStream = await connectSse(`${baseUrl}/v1/stream`, {
      'x-api-key': stagingClientKey,
    });
    openClients.push(stagingStream);
    await stagingStream.waitFor((e) => e.event === 'connected');

    const prodStream = await connectSse(`${baseUrl}/v1/stream`, {
      'x-api-key': prodClientKey,
    });
    openClients.push(prodStream);
    await prodStream.waitFor((e) => e.event === 'connected');

    // Delete staging environment -> staging stream receives environment-deleted and closes; prod stays open.
    const delEnv = await app.inject({
      method: 'DELETE',
      url: `/api/v1/projects/${projectId}/environments/${stagingEnvId}`,
      headers: { authorization: `Bearer ${aliceToken}` },
    });
    expect(delEnv.statusCode).toBe(204);

    const envDeleted = await stagingStream.waitFor((e) => e.event === 'environment-deleted');
    expect(envDeleted.data).toEqual({ environmentId: stagingEnvId });
    await stagingStream.waitForClose(1000);
    expect(registry.count(stagingEnvId)).toBe(0);
    expect(registry.count(prodEnvId)).toBe(1);

    // Shutdown app -> prod stream closes, heartbeat stops, and eventBus listeners are removed.
    await app.close();
    await prodStream.waitForClose(1000);
    expect(registry.count()).toBe(0);
    expect(registry.hasActiveHeartbeat()).toBe(false);
    expect(bus.listenerCount('flag.changed')).toBe(0);
    expect(bus.listenerCount('environment.deleted')).toBe(0);
  });
});
