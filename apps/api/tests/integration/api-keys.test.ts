import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../../src/app.js';
import { loadConfig } from '../../src/config/env.js';
import { verifySdkApiKey } from '../../src/services/api-key.service.js';
import { hashApiKey } from '../../src/utils/crypto.js';
import { createInMemoryDb, type InMemoryStore } from '../helpers/in-memory-db.js';
import type { Db } from '../../src/db.js';

const testConfig = loadConfig({
  NODE_ENV: 'test',
  DATABASE_URL: 'postgresql://test:test@localhost:5432/test',
  JWT_SECRET: 'test_jwt_secret_that_is_at_least_32_characters_long',
  ALLOW_REGISTRATION: 'true',
});

let app: FastifyInstance;
let db: Db;
let store: InMemoryStore;
let aliceToken: string;
let bobToken: string;
let projectId: string;
let envId: string;

async function registerAndToken(email: string, name: string): Promise<string> {
  const res = await app.inject({
    method: 'POST',
    url: '/api/v1/auth/register',
    payload: { email, name, password: 'StrongPassword123!' },
  });
  return res.json().accessToken as string;
}

beforeEach(async () => {
  const mem = createInMemoryDb();
  db = mem.db;
  store = mem.store;
  app = buildApp({ config: testConfig, db });

  aliceToken = await registerAndToken('alice@example.com', 'Alice');
  bobToken = await registerAndToken('bob@example.com', 'Bob');

  const projRes = await app.inject({
    method: 'POST',
    url: '/api/v1/projects',
    headers: { authorization: `Bearer ${aliceToken}` },
    payload: { name: 'SDK Project' },
  });
  projectId = projRes.json().project.id as string;

  const envRes = await app.inject({
    method: 'POST',
    url: `/api/v1/projects/${projectId}/environments`,
    headers: { authorization: `Bearer ${aliceToken}` },
    payload: { key: 'production' },
  });
  envId = envRes.json().environment.id as string;
});

afterEach(async () => {
  await app.close();
});

describe('API Key management and verification', () => {
  it('generates hashed API keys, never exposes keyHash, and verifies scopes', async () => {
    const createClient = await app.inject({
      method: 'POST',
      url: `/api/v1/projects/${projectId}/environments/${envId}/api-keys`,
      headers: { authorization: `Bearer ${aliceToken}` },
      payload: { name: 'Browser SDK', type: 'client' },
    });
    expect(createClient.statusCode).toBe(201);
    const { apiKey, rawKey } = createClient.json();
    expect(rawKey).toMatch(/^ffs_cli_/);
    expect(apiKey.keyHash).toBeUndefined();
    expect(apiKey.keyPrefix).toBe((rawKey as string).slice(0, 12));

    // Confirm database stores SHA-256 hash, never raw secret.
    expect(store.apiKeys[0]?.keyHash).toBe(hashApiKey(rawKey));
    expect(store.apiKeys[0]?.keyHash).not.toBe(rawKey);

    const listRes = await app.inject({
      method: 'GET',
      url: `/api/v1/projects/${projectId}/environments/${envId}/api-keys`,
      headers: { authorization: `Bearer ${aliceToken}` },
    });
    expect(listRes.statusCode).toBe(200);
    expect(listRes.json().apiKeys).toHaveLength(1);
    expect(listRes.json().apiKeys[0].keyHash).toBeUndefined();

    // Verify via x-api-key header.
    const verifyOk = await app.inject({
      method: 'POST',
      url: '/api/v1/api-keys/verify',
      headers: { 'x-api-key': rawKey },
      payload: { requiredScope: 'client' },
    });
    expect(verifyOk.statusCode).toBe(200);
    expect(verifyOk.json()).toMatchObject({
      valid: true,
      environmentId: envId,
      projectId,
      type: 'client',
    });

    // Scope mismatch must fail with 403.
    const verifyScopeMismatch = await app.inject({
      method: 'POST',
      url: '/api/v1/api-keys/verify',
      headers: { authorization: `Bearer ${rawKey}` },
      payload: { requiredScope: 'admin' },
    });
    expect(verifyScopeMismatch.statusCode).toBe(403);
  });

  it('supports admin keys, revokes keys, and rejects revoked keys', async () => {
    const createAdmin = await app.inject({
      method: 'POST',
      url: `/api/v1/projects/${projectId}/environments/${envId}/api-keys`,
      headers: { authorization: `Bearer ${aliceToken}` },
      payload: { name: 'CI Admin Key', type: 'admin' },
    });
    expect(createAdmin.statusCode).toBe(201);
    const { apiKey, rawKey } = createAdmin.json();
    expect(rawKey).toMatch(/^ffs_adm_/);

    const revokeRes = await app.inject({
      method: 'POST',
      url: `/api/v1/projects/${projectId}/environments/${envId}/api-keys/${apiKey.id}/revoke`,
      headers: { authorization: `Bearer ${aliceToken}` },
    });
    expect(revokeRes.statusCode).toBe(200);
    expect(revokeRes.json().apiKey.revokedAt).toBeTruthy();
    expect(revokeRes.json().apiKey.keyHash).toBeUndefined();

    const doubleRevoke = await app.inject({
      method: 'POST',
      url: `/api/v1/projects/${projectId}/environments/${envId}/api-keys/${apiKey.id}/revoke`,
      headers: { authorization: `Bearer ${aliceToken}` },
    });
    expect(doubleRevoke.statusCode).toBe(409);

    const verifyAfterRevoke = await app.inject({
      method: 'POST',
      url: '/api/v1/api-keys/verify',
      headers: { 'x-api-key': rawKey },
    });
    expect(verifyAfterRevoke.statusCode).toBe(401);

    const actions = store.auditLogs.map((l) => l.action);
    expect(actions).toEqual(expect.arrayContaining(['api_key.created', 'api_key.revoked']));
  });

  it('blocks unauthorized cross-project API key operations', async () => {
    const createRes = await app.inject({
      method: 'POST',
      url: `/api/v1/projects/${projectId}/environments/${envId}/api-keys`,
      headers: { authorization: `Bearer ${aliceToken}` },
      payload: { name: 'Server Key', type: 'server' },
    });
    const keyId = createRes.json().apiKey.id as string;

    const bobCreate = await app.inject({
      method: 'POST',
      url: `/api/v1/projects/${projectId}/environments/${envId}/api-keys`,
      headers: { authorization: `Bearer ${bobToken}` },
      payload: { name: 'Bob Key', type: 'client' },
    });
    expect(bobCreate.statusCode).toBe(403);

    const bobList = await app.inject({
      method: 'GET',
      url: `/api/v1/projects/${projectId}/environments/${envId}/api-keys`,
      headers: { authorization: `Bearer ${bobToken}` },
    });
    expect(bobList.statusCode).toBe(403);

    const bobRevoke = await app.inject({
      method: 'POST',
      url: `/api/v1/projects/${projectId}/environments/${envId}/api-keys/${keyId}/revoke`,
      headers: { authorization: `Bearer ${bobToken}` },
    });
    expect(bobRevoke.statusCode).toBe(403);
  });

  it('verifySdkApiKey accepts client/server keys and rejects admin (403) and revoked (401) keys', async () => {
    const createKey = async (type: 'admin' | 'server' | 'client', name: string) => {
      const res = await app.inject({
        method: 'POST',
        url: `/api/v1/projects/${projectId}/environments/${envId}/api-keys`,
        headers: { authorization: `Bearer ${aliceToken}` },
        payload: { name, type },
      });
      return res.json() as { apiKey: { id: string }; rawKey: string };
    };

    const client = await createKey('client', 'Web');
    const server = await createKey('server', 'Backend');
    const admin = await createKey('admin', 'Admin');

    const verifiedClient = await verifySdkApiKey(db, client.rawKey);
    expect(verifiedClient).toMatchObject({ environmentId: envId, projectId, type: 'client' });

    const verifiedServer = await verifySdkApiKey(db, server.rawKey);
    expect(verifiedServer).toMatchObject({ environmentId: envId, projectId, type: 'server' });

    await expect(verifySdkApiKey(db, admin.rawKey)).rejects.toMatchObject({
      statusCode: 403,
      code: 'FORBIDDEN',
    });

    await app.inject({
      method: 'POST',
      url: `/api/v1/projects/${projectId}/environments/${envId}/api-keys/${client.apiKey.id}/revoke`,
      headers: { authorization: `Bearer ${aliceToken}` },
    });

    await expect(verifySdkApiKey(db, client.rawKey)).rejects.toMatchObject({
      statusCode: 401,
      code: 'UNAUTHORIZED',
    });
  });
});
