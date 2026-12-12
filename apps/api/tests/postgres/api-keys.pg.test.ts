import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../../src/app.js';
import { loadConfig } from '../../src/config/env.js';
import type { Db } from '../../src/db.js';
import { verifySdkApiKey } from '../../src/services/api-key.service.js';
import { hashApiKey } from '../../src/utils/crypto.js';
import { createTestPrisma, getTestDatabaseUrl, truncateAllTables } from '../helpers/pg-db.js';

const testConfig = loadConfig({
  NODE_ENV: 'test',
  DATABASE_URL: getTestDatabaseUrl(),
  JWT_SECRET: 'test_jwt_secret_that_is_at_least_32_characters_long',
  ALLOW_REGISTRATION: 'true',
});

let db: Db;
let app: FastifyInstance;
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
  db = createTestPrisma();
  await truncateAllTables(db);
  app = buildApp({ config: testConfig, db });

  aliceToken = await registerAndToken('alice@example.com', 'Alice');
  bobToken = await registerAndToken('bob@example.com', 'Bob');

  const projRes = await app.inject({
    method: 'POST',
    url: '/api/v1/projects',
    headers: { authorization: `Bearer ${aliceToken}` },
    payload: { name: 'PG Project' },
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
  await app?.close();
});

describe('PostgreSQL integration: API Key management and verification', () => {
  it('generates hashed API keys, verifies via HTTP & SDK helper, and revokes keys', async () => {
    const createClient = await app.inject({
      method: 'POST',
      url: `/api/v1/projects/${projectId}/environments/${envId}/api-keys`,
      headers: { authorization: `Bearer ${aliceToken}` },
      payload: { name: 'Web SDK', type: 'client' },
    });
    expect(createClient.statusCode).toBe(201);
    const { apiKey: clientKey, rawKey: clientRaw } = createClient.json();
    expect(clientKey.keyHash).toBeUndefined();

    const createAdmin = await app.inject({
      method: 'POST',
      url: `/api/v1/projects/${projectId}/environments/${envId}/api-keys`,
      headers: { authorization: `Bearer ${aliceToken}` },
      payload: { name: 'Admin Key', type: 'admin' },
    });
    expect(createAdmin.statusCode).toBe(201);
    const { rawKey: adminRaw } = createAdmin.json();

    const stored = await db.apiKey.findUnique({ where: { id: clientKey.id } });
    expect(stored?.keyHash).toBe(hashApiKey(clientRaw));
    expect(stored?.keyHash).not.toBe(clientRaw);

    const listRes = await app.inject({
      method: 'GET',
      url: `/api/v1/projects/${projectId}/environments/${envId}/api-keys`,
      headers: { authorization: `Bearer ${aliceToken}` },
    });
    expect(listRes.statusCode).toBe(200);
    expect(listRes.json().apiKeys).toHaveLength(2);
    expect(listRes.json().apiKeys[0].keyHash).toBeUndefined();

    const verifyHttp = await app.inject({
      method: 'POST',
      url: '/api/v1/api-keys/verify',
      headers: { 'x-api-key': clientRaw },
      payload: { requiredScope: 'client' },
    });
    expect(verifyHttp.statusCode).toBe(200);

    // SDK verification helper accepts client key, rejects admin key (403).
    const sdkOk = await verifySdkApiKey(db, clientRaw);
    expect(sdkOk).toMatchObject({ environmentId: envId, projectId, type: 'client' });

    await expect(verifySdkApiKey(db, adminRaw)).rejects.toMatchObject({
      statusCode: 403,
      code: 'FORBIDDEN',
    });

    // Revoke client key and confirm both HTTP verify and verifySdkApiKey reject with 401.
    const revokeRes = await app.inject({
      method: 'POST',
      url: `/api/v1/projects/${projectId}/environments/${envId}/api-keys/${clientKey.id}/revoke`,
      headers: { authorization: `Bearer ${aliceToken}` },
    });
    expect(revokeRes.statusCode).toBe(200);

    const verifyRevokedHttp = await app.inject({
      method: 'POST',
      url: '/api/v1/api-keys/verify',
      headers: { 'x-api-key': clientRaw },
    });
    expect(verifyRevokedHttp.statusCode).toBe(401);

    await expect(verifySdkApiKey(db, clientRaw)).rejects.toMatchObject({
      statusCode: 401,
      code: 'UNAUTHORIZED',
    });

    const revokeAudits = await db.auditLog.count({ where: { action: 'api_key.revoked' } });
    expect(revokeAudits).toBe(1);
  });

  it('prevents cross-project API key generation, listing, and revocation', async () => {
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
      payload: { name: 'Intruder', type: 'client' },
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
});
