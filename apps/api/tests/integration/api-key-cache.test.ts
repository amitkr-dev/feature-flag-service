import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../../src/app.js';
import { apiKeyCache } from '../../src/cache/api-key-cache.js';
import { loadConfig } from '../../src/config/env.js';
import { verifySdkApiKey } from '../../src/services/api-key.service.js';
import { createInMemoryDb } from '../helpers/in-memory-db.js';
import type { Db } from '../../src/db.js';

const testConfig = loadConfig({
  NODE_ENV: 'test',
  DATABASE_URL: 'postgresql://test:test@localhost:5432/test',
  JWT_SECRET: 'test_jwt_secret_that_is_at_least_32_characters_long',
  ALLOW_REGISTRATION: 'true',
});

let app: FastifyInstance;
let db: Db;
let token: string;
let projectId: string;
let envId: string;

async function createKey(
  type: 'client' | 'server' | 'admin',
): Promise<{ id: string; raw: string }> {
  const res = await app.inject({
    method: 'POST',
    url: `/api/v1/projects/${projectId}/environments/${envId}/api-keys`,
    headers: { authorization: `Bearer ${token}` },
    payload: { name: `${type} key`, type },
  });
  expect(res.statusCode).toBe(201);
  return { id: res.json().apiKey.id as string, raw: res.json().rawKey as string };
}

/** Calls the same function the SDK routes use to authenticate; returns "ok" or the error status. */
async function sdkAuth(rawKey: string): Promise<'ok' | number> {
  try {
    await verifySdkApiKey(db, rawKey);
    return 'ok';
  } catch (err) {
    return (err as { statusCode?: number }).statusCode ?? 500;
  }
}

beforeEach(async () => {
  apiKeyCache.clear();
  db = createInMemoryDb().db;
  app = buildApp({ config: testConfig, db });

  const reg = await app.inject({
    method: 'POST',
    url: '/api/v1/auth/register',
    payload: { email: 'cache@example.com', name: 'Cache', password: 'StrongPassword123!' },
  });
  token = reg.json().accessToken as string;

  const proj = await app.inject({
    method: 'POST',
    url: '/api/v1/projects',
    headers: { authorization: `Bearer ${token}` },
    payload: { name: 'Cache Project' },
  });
  projectId = proj.json().project.id as string;

  const env = await app.inject({
    method: 'POST',
    url: `/api/v1/projects/${projectId}/environments`,
    headers: { authorization: `Bearer ${token}` },
    payload: { key: 'production' },
  });
  envId = env.json().environment.id as string;
});

afterEach(async () => {
  vi.restoreAllMocks();
  await app.close();
});

describe('SDK API key cache', () => {
  it('looks the key up once, then serves repeat requests from memory', async () => {
    const { raw } = await createKey('server');
    const lookup = vi.spyOn(db.apiKey, 'findUnique');

    for (let i = 0; i < 5; i++) {
      expect(await sdkAuth(raw)).toBe('ok');
    }

    expect(lookup).toHaveBeenCalledTimes(1);
  });

  it('writes lastUsedAt at most once per interval, not on every request', async () => {
    const { raw } = await createKey('server');
    const update = vi.spyOn(db.apiKey, 'update');

    for (let i = 0; i < 5; i++) {
      await sdkAuth(raw);
    }

    expect(update).toHaveBeenCalledTimes(1);
  });

  it('rejects a cached key immediately after it is revoked', async () => {
    const { id, raw } = await createKey('server');
    expect(await sdkAuth(raw)).toBe('ok'); // now cached

    const revoke = await app.inject({
      method: 'POST',
      url: `/api/v1/projects/${projectId}/environments/${envId}/api-keys/${id}/revoke`,
      headers: { authorization: `Bearer ${token}` },
    });
    expect(revoke.statusCode).toBe(200);

    expect(await sdkAuth(raw)).toBe(401);
  });

  it('rejects cached keys immediately after their environment is deleted', async () => {
    const { raw } = await createKey('client');
    expect(await sdkAuth(raw)).toBe('ok'); // now cached

    const del = await app.inject({
      method: 'DELETE',
      url: `/api/v1/projects/${projectId}/environments/${envId}`,
      headers: { authorization: `Bearer ${token}` },
    });
    expect(del.statusCode).toBeLessThan(300);

    expect(await sdkAuth(raw)).toBe(401);
  });

  it('still rejects admin keys on SDK routes when the key is cached', async () => {
    const { raw } = await createKey('admin');

    expect(await sdkAuth(raw)).toBe(403);
    expect(await sdkAuth(raw)).toBe(403);
  });

  it('does not cache failures: unknown keys always hit the database', async () => {
    const lookup = vi.spyOn(db.apiKey, 'findUnique');

    expect(await sdkAuth('ffs_srv_not_a_real_key')).toBe(401);
    expect(await sdkAuth('ffs_srv_not_a_real_key')).toBe(401);

    expect(lookup).toHaveBeenCalledTimes(2);
  });
});
