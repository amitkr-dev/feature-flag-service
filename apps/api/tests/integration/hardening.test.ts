import { PassThrough } from 'node:stream';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { AnalyticsEventBuffer } from '../../src/analytics/event-buffer.js';
import { buildApp, buildLoggerOptions } from '../../src/app.js';
import { loadConfig } from '../../src/config/env.js';
import type { Db } from '../../src/db.js';
import { SseRegistry } from '../../src/realtime/sse-registry.js';
import { createInMemoryDb } from '../helpers/in-memory-db.js';

function makeConfig(overrides: Record<string, string> = {}) {
  return loadConfig({
    NODE_ENV: 'test',
    DATABASE_URL: 'postgresql://test:test@localhost:5432/test',
    JWT_SECRET: 'test_jwt_secret_that_is_at_least_32_characters_long',
    ...overrides,
  });
}

let app: FastifyInstance | undefined;

afterEach(async () => {
  await app?.close();
  app = undefined;
});

describe('API hardening', () => {
  it('sets helmet security headers and x-request-id on responses', async () => {
    const { db } = createInMemoryDb();
    app = buildApp({ config: makeConfig(), db });

    const res = await app.inject({
      method: 'GET',
      url: '/health',
      headers: { 'x-request-id': 'req-security-check' },
    });

    expect(res.statusCode).toBe(200);
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['x-frame-options']).toBe('SAMEORIGIN');
    expect(res.headers['cross-origin-resource-policy']).toBe('cross-origin');
    expect(res.headers['content-security-policy']).toContain("default-src 'none'");
    expect(res.headers['x-request-id']).toBe('req-security-check');
  });

  it('enforces comma-separated CORS_ORIGIN allowlist', async () => {
    const { db } = createInMemoryDb();
    app = buildApp({
      config: makeConfig({ CORS_ORIGIN: 'https://console.example.com, https://demo.example.com' }),
      db,
    });

    const firstAllowed = await app.inject({
      method: 'GET',
      url: '/health',
      headers: { origin: 'https://console.example.com' },
    });
    expect(firstAllowed.headers['access-control-allow-origin']).toBe('https://console.example.com');
    expect(firstAllowed.headers['access-control-allow-credentials']).toBe('true');

    const secondAllowed = await app.inject({
      method: 'GET',
      url: '/health',
      headers: { origin: 'https://demo.example.com' },
    });
    expect(secondAllowed.headers['access-control-allow-origin']).toBe('https://demo.example.com');

    const disallowed = await app.inject({
      method: 'GET',
      url: '/health',
      headers: { origin: 'https://evil.example.com' },
    });
    expect(disallowed.headers['access-control-allow-origin']).toBeUndefined();
  });

  it('enforces BODY_LIMIT_BYTES and returns standard 413 error payload', async () => {
    const { db } = createInMemoryDb();
    app = buildApp({ config: makeConfig({ BODY_LIMIT_BYTES: '1024' }), db });

    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: {
        email: 'user@example.com',
        password: 'x'.repeat(2048),
      },
    });

    expect(res.statusCode).toBe(413);
    expect(res.json()).toEqual({
      error: {
        code: 'PAYLOAD_TOO_LARGE',
        message: expect.any(String),
        details: null,
      },
    });
  });

  it('writes structured JSON logs with reqId and redacts Authorization, X-API-Key, and query apiKey', async () => {
    const { db } = createInMemoryDb();
    const chunks: string[] = [];
    const logStream = new PassThrough();
    logStream.on('data', (chunk: Buffer) => {
      chunks.push(chunk.toString('utf8'));
    });

    const config = makeConfig({ LOG_LEVEL: 'info' });
    app = buildApp({
      config,
      db,
      logger: buildLoggerOptions(config, logStream),
    });

    await app.inject({
      method: 'GET',
      url: '/api/v1/projects',
      headers: {
        'x-request-id': 'trace-auth-1',
        authorization: 'Bearer top-secret-jwt-token',
        'x-api-key': 'ffs_header_secret_123',
      },
    });

    const notFoundRes = await app.inject({
      method: 'GET',
      url: '/missing-route?apiKey=ffs_query_secret_456&keep=yes',
      headers: {
        'x-request-id': 'trace-query-2',
      },
    });

    expect(notFoundRes.statusCode).toBe(404);
    expect(notFoundRes.json()).toEqual({
      error: {
        code: 'NOT_FOUND',
        message: 'Route GET /missing-route?apiKey=[REDACTED]&keep=yes not found',
        details: null,
      },
    });

    const rawLogs = chunks.join('');
    expect(rawLogs).not.toContain('top-secret-jwt-token');
    expect(rawLogs).not.toContain('ffs_header_secret_123');
    expect(rawLogs).not.toContain('ffs_query_secret_456');

    const parsedLines = rawLogs
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean)
      .map((line) => JSON.parse(line) as Record<string, unknown>);

    const requestLogs = parsedLines.filter((entry) => entry.req !== undefined);
    expect(requestLogs.length).toBeGreaterThanOrEqual(2);
    expect(requestLogs.some((entry) => entry.reqId === 'trace-auth-1')).toBe(true);
    expect(requestLogs.some((entry) => entry.reqId === 'trace-query-2')).toBe(true);
    expect(
      requestLogs.some((entry) => {
        const req = entry.req as { url?: string } | undefined;
        return req?.url?.includes('apiKey=[REDACTED]');
      }),
    ).toBe(true);
  });

  it('closes SSE clients, flushes analytics buffer, and disconnects Prisma on shutdown', async () => {
    const createMany = vi.fn(async () => ({ count: 1 }));
    const disconnect = vi.fn(async () => undefined);
    const db = {
      evaluationEvent: { createMany },
      $disconnect: disconnect,
      $queryRaw: async () => [{ '?column?': 1 }],
    } as unknown as Db;

    const sseRegistry = new SseRegistry({ heartbeatMs: 60_000, maxConnectionsPerKey: 10 });
    const closeAllSpy = vi.spyOn(sseRegistry, 'closeAll');
    const eventBuffer = new AnalyticsEventBuffer(db, {
      sampleRate: 1,
      flushIntervalMs: 60_000,
      batchSize: 500,
    });

    eventBuffer.enqueue({
      flagId: 'flag-1',
      environmentId: 'env-1',
      rawUserKey: 'user-shutdown',
      result: true,
      variant: null,
      reason: 'ROLLOUT',
    });

    app = buildApp({ config: makeConfig(), db, sseRegistry, eventBuffer });
    await app.close();
    app = undefined;

    expect(closeAllSpy).toHaveBeenCalled();
    expect(createMany).toHaveBeenCalledTimes(1);
    expect(disconnect).toHaveBeenCalledTimes(1);
  });

  it('serves Swagger UI at /docs and OpenAPI 3.0.3 spec matching real endpoints at /docs/json', async () => {
    const { db } = createInMemoryDb();
    app = buildApp({ config: makeConfig(), db });

    const uiRes = await app.inject({ method: 'GET', url: '/docs' });
    expect([200, 302]).toContain(uiRes.statusCode);
    const docsPageRes = await app.inject({ method: 'GET', url: '/docs/' });
    expect(docsPageRes.statusCode).toBe(200);
    expect(docsPageRes.headers['content-type']).toContain('text/html');
    expect(docsPageRes.body).toContain('Swagger');
    expect(docsPageRes.headers['content-security-policy']).toContain("'unsafe-inline'");

    const specRes = await app.inject({ method: 'GET', url: '/docs/json' });
    expect(specRes.statusCode).toBe(200);
    const spec = specRes.json() as {
      openapi: string;
      paths: Record<string, Record<string, { summary?: string }>>;
      components?: { securitySchemes?: Record<string, unknown> };
    };

    expect(spec.openapi).toBe('3.0.3');
    expect(spec.components?.securitySchemes).toHaveProperty('bearerAuth');
    expect(spec.components?.securitySchemes).toHaveProperty('apiKeyAuth');
    expect(spec.components?.securitySchemes).toHaveProperty('apiKeyQuery');
    expect(spec.paths['/health']?.get?.summary).toBe('Health check');
    expect(spec.paths['/api/v1/flags/{flagId}/stats']?.get?.summary).toContain('analytics');
    expect(spec.paths['/v1/evaluate']?.post?.summary).toContain('Evaluate');
    expect(spec.paths['/v1/stream']?.get?.summary).toContain('Server-Sent Events');
  });
});
