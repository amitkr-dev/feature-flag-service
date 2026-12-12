import { afterEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../../src/app.js';
import { loadConfig } from '../../src/config/env.js';
import type { Db } from '../../src/db.js';
import { createInMemoryDb } from '../helpers/in-memory-db.js';

const testConfig = loadConfig({
  NODE_ENV: 'test',
  DATABASE_URL: 'postgresql://test:test@localhost:5432/test',
  JWT_SECRET: 'test_jwt_secret_that_is_at_least_32_characters_long',
});

let app: FastifyInstance;
afterEach(async () => {
  await app?.close();
});

describe('GET /health', () => {
  it('returns 200 when the database responds', async () => {
    const { db } = createInMemoryDb();
    app = buildApp({ config: testConfig, db });
    const res = await app.inject({ method: 'GET', url: '/health' });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ status: 'ok', database: 'up' });
  });

  it('returns 503 when the database is unreachable', async () => {
    const failingDb = {
      $queryRaw: async () => {
        throw new Error('connection refused');
      },
      $disconnect: async () => undefined,
    } as unknown as Db;

    app = buildApp({ config: testConfig, db: failingDb });
    const res = await app.inject({ method: 'GET', url: '/health' });
    expect(res.statusCode).toBe(503);
    expect(res.json()).toMatchObject({ status: 'degraded', database: 'down' });
  });
});

describe('error handling and config', () => {
  it('returns the standard error shape for unknown routes', async () => {
    const { db } = createInMemoryDb();
    app = buildApp({ config: testConfig, db });
    const res = await app.inject({ method: 'GET', url: '/nope' });
    expect(res.statusCode).toBe(404);
    expect(res.json()).toEqual({
      error: { code: 'NOT_FOUND', message: 'Route GET /nope not found', details: null },
    });
  });

  it('throws a readable error when required env vars are missing or invalid', () => {
    expect(() => loadConfig({ NODE_ENV: 'test' })).toThrow(/DATABASE_URL/);
    expect(() =>
      loadConfig({ NODE_ENV: 'test', DATABASE_URL: 'postgresql://x', JWT_SECRET: 'short' }),
    ).toThrow(/JWT_SECRET/);
    expect(() =>
      loadConfig({
        NODE_ENV: 'test',
        DATABASE_URL: 'postgresql://x',
        JWT_SECRET: 'test_jwt_secret_that_is_at_least_32_characters_long',
        ALLOW_REGISTRATION: 'invalid',
      }),
    ).toThrow(/ALLOW_REGISTRATION/);
  });

  it('defaults ALLOW_REGISTRATION to false and parses boolean string values safely', () => {
    const base = {
      DATABASE_URL: 'postgresql://x',
      JWT_SECRET: 'test_jwt_secret_that_is_at_least_32_characters_long',
    };
    expect(loadConfig(base).ALLOW_REGISTRATION).toBe(false);
    expect(loadConfig({ ...base, ALLOW_REGISTRATION: 'false' }).ALLOW_REGISTRATION).toBe(false);
    expect(loadConfig({ ...base, ALLOW_REGISTRATION: 'true' }).ALLOW_REGISTRATION).toBe(true);
  });
});
