import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../../src/app.js';
import { loadConfig } from '../../src/config/env.js';
import { createInMemoryDb, type InMemoryStore } from '../helpers/in-memory-db.js';

const testConfig = loadConfig({
  NODE_ENV: 'test',
  DATABASE_URL: 'postgresql://test:test@localhost:5432/test',
  JWT_SECRET: 'test_jwt_secret_that_is_at_least_32_characters_long',
  ALLOW_REGISTRATION: 'true',
});

let app: FastifyInstance;
let store: InMemoryStore;
let aliceToken: string;
let bobToken: string;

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
  store = mem.store;
  app = buildApp({ config: testConfig, db: mem.db });
  aliceToken = await registerAndToken('alice@example.com', 'Alice');
  bobToken = await registerAndToken('bob@example.com', 'Bob');
});

afterEach(async () => {
  await app.close();
});

describe('Projects and Environments CRUD + Authorization', () => {
  it('supports full project CRUD and records audit logs', async () => {
    const createRes = await app.inject({
      method: 'POST',
      url: '/api/v1/projects',
      headers: { authorization: `Bearer ${aliceToken}` },
      payload: { name: 'Checkout Service', description: 'Flag project' },
    });
    expect(createRes.statusCode).toBe(201);
    const projectId = createRes.json().project.id as string;

    const listRes = await app.inject({
      method: 'GET',
      url: '/api/v1/projects',
      headers: { authorization: `Bearer ${aliceToken}` },
    });
    expect(listRes.statusCode).toBe(200);
    expect(listRes.json().projects).toHaveLength(1);

    const getRes = await app.inject({
      method: 'GET',
      url: `/api/v1/projects/${projectId}`,
      headers: { authorization: `Bearer ${aliceToken}` },
    });
    expect(getRes.statusCode).toBe(200);
    expect(getRes.json().project.name).toBe('Checkout Service');

    const patchRes = await app.inject({
      method: 'PATCH',
      url: `/api/v1/projects/${projectId}`,
      headers: { authorization: `Bearer ${aliceToken}` },
      payload: { name: 'Checkout v2' },
    });
    expect(patchRes.statusCode).toBe(200);
    expect(patchRes.json().project.name).toBe('Checkout v2');

    const delRes = await app.inject({
      method: 'DELETE',
      url: `/api/v1/projects/${projectId}`,
      headers: { authorization: `Bearer ${aliceToken}` },
    });
    expect(delRes.statusCode).toBe(204);

    const actions = store.auditLogs.map((l) => l.action);
    expect(actions).toEqual(
      expect.arrayContaining(['project.created', 'project.updated', 'project.deleted']),
    );
  });

  it('supports environment CRUD (development, staging, production) and rejects duplicates', async () => {
    const projRes = await app.inject({
      method: 'POST',
      url: '/api/v1/projects',
      headers: { authorization: `Bearer ${aliceToken}` },
      payload: { name: 'Web App' },
    });
    const projectId = projRes.json().project.id as string;

    for (const key of ['development', 'staging', 'production']) {
      const envRes = await app.inject({
        method: 'POST',
        url: `/api/v1/projects/${projectId}/environments`,
        headers: { authorization: `Bearer ${aliceToken}` },
        payload: { key },
      });
      expect(envRes.statusCode).toBe(201);
    }

    const dupEnv = await app.inject({
      method: 'POST',
      url: `/api/v1/projects/${projectId}/environments`,
      headers: { authorization: `Bearer ${aliceToken}` },
      payload: { key: 'production' },
    });
    expect(dupEnv.statusCode).toBe(409);

    const listRes = await app.inject({
      method: 'GET',
      url: `/api/v1/projects/${projectId}/environments`,
      headers: { authorization: `Bearer ${aliceToken}` },
    });
    expect(listRes.statusCode).toBe(200);
    const envs = listRes.json().environments as Array<{ id: string; key: string; name: string }>;
    expect(envs.map((e) => e.key)).toEqual(['development', 'staging', 'production']);

    const stagingId = envs[1]!.id;
    const patchEnv = await app.inject({
      method: 'PATCH',
      url: `/api/v1/projects/${projectId}/environments/${stagingId}`,
      headers: { authorization: `Bearer ${aliceToken}` },
      payload: { name: 'Staging QA' },
    });
    expect(patchEnv.statusCode).toBe(200);
    expect(patchEnv.json().environment.name).toBe('Staging QA');

    const delEnv = await app.inject({
      method: 'DELETE',
      url: `/api/v1/projects/${projectId}/environments/${stagingId}`,
      headers: { authorization: `Bearer ${aliceToken}` },
    });
    expect(delEnv.statusCode).toBe(204);

    const actions = store.auditLogs.map((l) => l.action);
    expect(actions).toEqual(
      expect.arrayContaining(['environment.created', 'environment.updated', 'environment.deleted']),
    );
  });

  it('prevents cross-project access by other users', async () => {
    const projRes = await app.inject({
      method: 'POST',
      url: '/api/v1/projects',
      headers: { authorization: `Bearer ${aliceToken}` },
      payload: { name: 'Alice Secret Project' },
    });
    const aliceProjectId = projRes.json().project.id as string;

    const envRes = await app.inject({
      method: 'POST',
      url: `/api/v1/projects/${aliceProjectId}/environments`,
      headers: { authorization: `Bearer ${aliceToken}` },
      payload: { key: 'production' },
    });
    const aliceEnvId = envRes.json().environment.id as string;

    // Bob's project list must not include Alice's project.
    const bobList = await app.inject({
      method: 'GET',
      url: '/api/v1/projects',
      headers: { authorization: `Bearer ${bobToken}` },
    });
    expect(bobList.json().projects).toEqual([]);

    // Bob cannot view, update, or delete Alice's project.
    const bobGet = await app.inject({
      method: 'GET',
      url: `/api/v1/projects/${aliceProjectId}`,
      headers: { authorization: `Bearer ${bobToken}` },
    });
    expect(bobGet.statusCode).toBe(403);

    const bobPatch = await app.inject({
      method: 'PATCH',
      url: `/api/v1/projects/${aliceProjectId}`,
      headers: { authorization: `Bearer ${bobToken}` },
      payload: { name: 'Hijacked' },
    });
    expect(bobPatch.statusCode).toBe(403);

    const bobDel = await app.inject({
      method: 'DELETE',
      url: `/api/v1/projects/${aliceProjectId}`,
      headers: { authorization: `Bearer ${bobToken}` },
    });
    expect(bobDel.statusCode).toBe(403);

    // Bob cannot list, create, update, or delete environments in Alice's project.
    const bobEnvCreate = await app.inject({
      method: 'POST',
      url: `/api/v1/projects/${aliceProjectId}/environments`,
      headers: { authorization: `Bearer ${bobToken}` },
      payload: { key: 'staging' },
    });
    expect(bobEnvCreate.statusCode).toBe(403);

    const bobEnvDelete = await app.inject({
      method: 'DELETE',
      url: `/api/v1/projects/${aliceProjectId}/environments/${aliceEnvId}`,
      headers: { authorization: `Bearer ${bobToken}` },
    });
    expect(bobEnvDelete.statusCode).toBe(403);
  });
});
