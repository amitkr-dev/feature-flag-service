import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../../src/app.js';
import { loadConfig } from '../../src/config/env.js';
import type { Db } from '../../src/db.js';
import { createTestPrisma, getTestDatabaseUrl, truncateAllTables } from '../helpers/pg-db.js';

const testConfig = loadConfig({
  NODE_ENV: 'test',
  DATABASE_URL: getTestDatabaseUrl(),
  JWT_SECRET: 'test_jwt_secret_that_is_at_least_32_characters_long',
  ALLOW_REGISTRATION: 'true',
});

let db: Db;
let app: FastifyInstance;
let aliceId: string;
let aliceToken: string;
let bobToken: string;
let aliceProjectId: string;
let aliceEnvId: string;
let bobProjectId: string;

async function registerUser(email: string, name: string) {
  const res = await app.inject({
    method: 'POST',
    url: '/api/v1/auth/register',
    payload: { email, name, password: 'StrongPassword123!' },
  });
  const body = res.json() as { user: { id: string }; accessToken: string };
  return { userId: body.user.id, token: body.accessToken };
}

beforeEach(async () => {
  db = createTestPrisma();
  await truncateAllTables(db);
  app = buildApp({ config: testConfig, db });

  const alice = await registerUser('alice@example.com', 'Alice');
  aliceId = alice.userId;
  aliceToken = alice.token;

  const bob = await registerUser('bob@example.com', 'Bob');
  bobToken = bob.token;

  const aliceProj = await app.inject({
    method: 'POST',
    url: '/api/v1/projects',
    headers: { authorization: `Bearer ${aliceToken}` },
    payload: { name: 'Alice Project' },
  });
  aliceProjectId = aliceProj.json().project.id as string;

  const aliceEnv = await app.inject({
    method: 'POST',
    url: `/api/v1/projects/${aliceProjectId}/environments`,
    headers: { authorization: `Bearer ${aliceToken}` },
    payload: { key: 'production' },
  });
  aliceEnvId = aliceEnv.json().environment.id as string;

  const bobProj = await app.inject({
    method: 'POST',
    url: '/api/v1/projects',
    headers: { authorization: `Bearer ${bobToken}` },
    payload: { name: 'Bob Project' },
  });
  bobProjectId = bobProj.json().project.id as string;
});

afterEach(async () => {
  await app?.close();
});

describe('PostgreSQL integration: Audit Logs', () => {
  it('scopes audit logs to projects the user owns and supports flagId, actor, from/to, and page filters', async () => {
    const flagARes = await app.inject({
      method: 'POST',
      url: `/api/v1/projects/${aliceProjectId}/flags`,
      headers: { authorization: `Bearer ${aliceToken}` },
      payload: { key: 'flag-a', name: 'Flag A', type: 'boolean', defaultValue: false },
    });
    const flagAId = flagARes.json().flag.id as string;

    const flagBRes = await app.inject({
      method: 'POST',
      url: `/api/v1/projects/${aliceProjectId}/flags`,
      headers: { authorization: `Bearer ${aliceToken}` },
      payload: { key: 'flag-b', name: 'Flag B', type: 'boolean', defaultValue: false },
    });
    const flagBId = flagBRes.json().flag.id as string;

    await app.inject({
      method: 'POST',
      url: `/api/v1/flags/${flagAId}/environments/${aliceEnvId}/toggle`,
      headers: { authorization: `Bearer ${aliceToken}` },
    });

    // Bob creates a flag in Bob's project; Alice must never see it.
    await app.inject({
      method: 'POST',
      url: `/api/v1/projects/${bobProjectId}/flags`,
      headers: { authorization: `Bearer ${bobToken}` },
      payload: { key: 'bob-secret-flag', name: 'Bob Secret', type: 'boolean', defaultValue: false },
    });

    const aliceAll = await app.inject({
      method: 'GET',
      url: '/api/v1/audit-logs',
      headers: { authorization: `Bearer ${aliceToken}` },
    });
    expect(aliceAll.statusCode).toBe(200);
    const allLogs = aliceAll.json().auditLogs as Array<{
      projectId: string;
      flagId: string | null;
    }>;
    expect(allLogs.every((l) => l.projectId === aliceProjectId)).toBe(true);
    expect(allLogs.some((l) => l.projectId === bobProjectId)).toBe(false);

    // Filter by flagId (returns both flag.created and flag_state.toggled for flag A, excluding flag B).
    const byFlagA = await app.inject({
      method: 'GET',
      url: `/api/v1/audit-logs?flagId=${flagAId}`,
      headers: { authorization: `Bearer ${aliceToken}` },
    });
    expect(byFlagA.statusCode).toBe(200);
    const flagALogs = byFlagA.json().auditLogs as Array<{ action: string; flagId: string }>;
    expect(flagALogs.map((l) => l.action)).toEqual(['flag_state.toggled', 'flag.created']);
    expect(flagALogs.every((l) => l.flagId === flagAId)).toBe(true);
    expect(flagALogs.some((l) => l.flagId === flagBId)).toBe(false);

    // Filter by actor.
    const byActor = await app.inject({
      method: 'GET',
      url: `/api/v1/audit-logs?actor=${aliceId}&page=1&pageSize=2`,
      headers: { authorization: `Bearer ${aliceToken}` },
    });
    expect(byActor.statusCode).toBe(200);
    expect(byActor.json().auditLogs).toHaveLength(2);
    expect(byActor.json().pagination.page).toBe(1);
    expect(byActor.json().pagination.total).toBeGreaterThanOrEqual(5);

    // Filter by future `from` returns empty; valid range returns matches.
    const futureFrom = new Date(Date.now() + 60 * 60 * 1000).toISOString();
    const emptyRange = await app.inject({
      method: 'GET',
      url: `/api/v1/audit-logs?from=${encodeURIComponent(futureFrom)}`,
      headers: { authorization: `Bearer ${aliceToken}` },
    });
    expect(emptyRange.statusCode).toBe(200);
    expect(emptyRange.json().auditLogs).toEqual([]);

    const pastFrom = new Date(Date.now() - 60 * 60 * 1000).toISOString();
    const futureTo = new Date(Date.now() + 60 * 60 * 1000).toISOString();
    const validRange = await app.inject({
      method: 'GET',
      url: `/api/v1/audit-logs?flagId=${flagAId}&from=${encodeURIComponent(pastFrom)}&to=${encodeURIComponent(futureTo)}`,
      headers: { authorization: `Bearer ${aliceToken}` },
    });
    expect(validRange.statusCode).toBe(200);
    expect(validRange.json().auditLogs).toHaveLength(2);
  });

  it('exposes audit logs as read-only (no edit or delete routes)', async () => {
    const postRes = await app.inject({
      method: 'POST',
      url: '/api/v1/audit-logs',
      headers: { authorization: `Bearer ${aliceToken}` },
      payload: {},
    });
    expect(postRes.statusCode).toBe(404);

    const delRes = await app.inject({
      method: 'DELETE',
      url: '/api/v1/audit-logs/00000000-0000-0000-0000-000000000000',
      headers: { authorization: `Bearer ${aliceToken}` },
    });
    expect(delRes.statusCode).toBe(404);
  });
});
