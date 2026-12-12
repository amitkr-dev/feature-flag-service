import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { hashAnalyticsUserKey } from '../../src/analytics/event-buffer.js';
import { RetentionJob, runRetentionCleanup } from '../../src/analytics/retention-job.js';
import { buildApp } from '../../src/app.js';
import { loadConfig } from '../../src/config/env.js';
import type { Db } from '../../src/db.js';
import { createTestPrisma, getTestDatabaseUrl, truncateAllTables } from '../helpers/pg-db.js';

const testConfig = loadConfig({
  NODE_ENV: 'test',
  DATABASE_URL: getTestDatabaseUrl(),
  JWT_SECRET: 'test_jwt_secret_that_is_at_least_32_characters_long',
  ALLOW_REGISTRATION: 'true',
  ANALYTICS_SAMPLE_RATE: '1',
  ANALYTICS_FLUSH_MS: '50',
});

let db: Db;
let app: FastifyInstance;
let aliceId: string;
let aliceToken: string;
let bobToken: string;
let projectId: string;
let prodEnvId: string;
let devEnvId: string;
let prodClientKey: string;
let devClientKey: string;
let flagId: string;

async function registerUser(email: string, name: string) {
  const res = await app.inject({
    method: 'POST',
    url: '/api/v1/auth/register',
    payload: { email, name, password: 'StrongPassword123!' },
  });
  return res.json() as { user: { id: string }; accessToken: string };
}

beforeEach(async () => {
  db = createTestPrisma();
  await truncateAllTables(db);
  app = buildApp({ config: testConfig, db });

  const alice = await registerUser('alice@example.com', 'Alice');
  aliceId = alice.user.id;
  aliceToken = alice.accessToken;

  const bob = await registerUser('bob@example.com', 'Bob');
  bobToken = bob.accessToken;

  const proj = await app.inject({
    method: 'POST',
    url: '/api/v1/projects',
    headers: { authorization: `Bearer ${aliceToken}` },
    payload: { name: 'Analytics Project' },
  });
  projectId = proj.json().project.id as string;

  const prodEnv = await app.inject({
    method: 'POST',
    url: `/api/v1/projects/${projectId}/environments`,
    headers: { authorization: `Bearer ${aliceToken}` },
    payload: { key: 'production' },
  });
  prodEnvId = prodEnv.json().environment.id as string;

  const devEnv = await app.inject({
    method: 'POST',
    url: `/api/v1/projects/${projectId}/environments`,
    headers: { authorization: `Bearer ${aliceToken}` },
    payload: { key: 'development' },
  });
  devEnvId = devEnv.json().environment.id as string;

  const prodKeyRes = await app.inject({
    method: 'POST',
    url: `/api/v1/projects/${projectId}/environments/${prodEnvId}/api-keys`,
    headers: { authorization: `Bearer ${aliceToken}` },
    payload: { name: 'Prod Key', type: 'client' },
  });
  prodClientKey = prodKeyRes.json().rawKey as string;

  const devKeyRes = await app.inject({
    method: 'POST',
    url: `/api/v1/projects/${projectId}/environments/${devEnvId}/api-keys`,
    headers: { authorization: `Bearer ${aliceToken}` },
    payload: { name: 'Dev Key', type: 'client' },
  });
  devClientKey = devKeyRes.json().rawKey as string;

  const flagRes = await app.inject({
    method: 'POST',
    url: `/api/v1/projects/${projectId}/flags`,
    headers: { authorization: `Bearer ${aliceToken}` },
    payload: {
      key: 'button-color',
      name: 'Button Color',
      type: 'variant',
      defaultValue: 'blue',
      offVariantKey: 'blue',
      variants: [
        { key: 'blue', value: 'blue', weight: 50 },
        { key: 'green', value: 'green', weight: 50 },
      ],
    },
  });
  flagId = flagRes.json().flag.id as string;

  await app.inject({
    method: 'PUT',
    url: `/api/v1/flags/${flagId}/environments/${prodEnvId}`,
    headers: { authorization: `Bearer ${aliceToken}` },
    payload: {
      enabled: true,
      rolloutPercentage: 100,
      rules: [
        {
          conditions: [{ attribute: 'plan', operator: 'equals', value: 'enterprise' }],
          serveVariant: 'green',
        },
      ],
    },
  });
});

afterEach(async () => {
  await app?.close();
});

describe('PostgreSQL integration: Analytics buffer, /stats endpoint, and RetentionJob', () => {
  it('records hashed evaluation events via /v1, flushes on shutdown, and aggregates /stats by env, date, reason, and variant', async () => {
    // 2 production evaluations + 1 development evaluation (disabled in dev)
    await app.inject({
      method: 'POST',
      url: '/v1/evaluate',
      headers: { 'x-api-key': prodClientKey },
      payload: {
        flagKey: 'button-color',
        user: { key: 'user-ent', attributes: { plan: 'enterprise' } },
      },
    });
    await app.inject({
      method: 'POST',
      url: '/v1/evaluate',
      headers: { 'x-api-key': prodClientKey },
      payload: {
        flagKey: 'button-color',
        user: { key: 'user-free', attributes: { plan: 'free' } },
      },
    });
    await app.inject({
      method: 'POST',
      url: '/v1/evaluate',
      headers: { 'x-api-key': devClientKey },
      payload: { flagKey: 'button-color', user: { key: 'user-dev' } },
    });

    // Closing app flushes analytics buffer cleanly to Postgres before disconnect.
    await app.close();

    db = createTestPrisma();
    app = buildApp({ config: testConfig, db });

    const stored = await db.evaluationEvent.findMany({ where: { flagId } });
    expect(stored).toHaveLength(3);
    expect(stored.some((e) => e.userKey === hashAnalyticsUserKey('user-ent'))).toBe(true);
    expect(stored.some((e) => e.userKey === 'user-ent')).toBe(false);

    // All-environments stats
    const allStats = await app.inject({
      method: 'GET',
      url: `/api/v1/flags/${flagId}/stats`,
      headers: { authorization: `Bearer ${aliceToken}` },
    });
    expect(allStats.statusCode).toBe(200);
    expect(allStats.json()).toMatchObject({
      flagId,
      environmentId: null,
      totalEvaluations: 3,
    });
    expect(allStats.json().byDay).toHaveLength(1);
    expect(allStats.json().byReason).toEqual(
      expect.arrayContaining([
        { reason: 'RULE_MATCH', count: 1 },
        { reason: 'VARIANT', count: 1 },
        { reason: 'DISABLED', count: 1 },
      ]),
    );

    // Filtered by environment key (?env=production)
    const prodStats = await app.inject({
      method: 'GET',
      url: `/api/v1/flags/${flagId}/stats?env=production`,
      headers: { authorization: `Bearer ${aliceToken}` },
    });
    expect(prodStats.statusCode).toBe(200);
    expect(prodStats.json().totalEvaluations).toBe(2);
    expect(prodStats.json().environmentId).toBe(prodEnvId);

    // Filtered by date range
    const futureFrom = new Date(Date.now() + 86_400_000).toISOString();
    const emptyStats = await app.inject({
      method: 'GET',
      url: `/api/v1/flags/${flagId}/stats?from=${encodeURIComponent(futureFrom)}`,
      headers: { authorization: `Bearer ${aliceToken}` },
    });
    expect(emptyStats.statusCode).toBe(200);
    expect(emptyStats.json().totalEvaluations).toBe(0);
    expect(emptyStats.json().byDay).toEqual([]);

    // Cross-user access must return 403
    const bobStats = await app.inject({
      method: 'GET',
      url: `/api/v1/flags/${flagId}/stats`,
      headers: { authorization: `Bearer ${bobToken}` },
    });
    expect(bobStats.statusCode).toBe(403);
  });

  it('retention job deletes evaluation events older than 30 days and expired revoked_tokens while preserving recent records', async () => {
    const now = new Date('2026-12-12T12:00:00.000Z');
    const oldEventDate = new Date(now.getTime() - 31 * 24 * 60 * 60 * 1000);
    const recentEventDate = new Date(now.getTime() - 5 * 24 * 60 * 60 * 1000);

    await db.evaluationEvent.createMany({
      data: [
        {
          flagId,
          environmentId: prodEnvId,
          userKey: hashAnalyticsUserKey('old-user'),
          result: 'blue',
          variant: 'blue',
          reason: 'VARIANT',
          createdAt: oldEventDate,
        },
        {
          flagId,
          environmentId: prodEnvId,
          userKey: hashAnalyticsUserKey('recent-user'),
          result: 'green',
          variant: 'green',
          reason: 'RULE_MATCH',
          createdAt: recentEventDate,
        },
      ],
    });

    await db.revokedToken.createMany({
      data: [
        {
          jti: 'expired-token-1',
          userId: aliceId,
          expiresAt: new Date(now.getTime() - 10_000),
        },
        {
          jti: 'active-token-1',
          userId: aliceId,
          expiresAt: new Date(now.getTime() + 600_000),
        },
      ],
    });

    const result = await runRetentionCleanup(db, { retentionDays: 30, now });
    expect(result).toEqual({ deletedEvents: 1, deletedRevokedTokens: 1 });

    const remainingEvents = await db.evaluationEvent.findMany({ where: { flagId } });
    expect(remainingEvents).toHaveLength(1);
    expect(remainingEvents[0]?.userKey).toBe(hashAnalyticsUserKey('recent-user'));

    const remainingTokens = await db.revokedToken.findMany();
    expect(remainingTokens.map((t) => t.jti)).toEqual(['active-token-1']);

    // Verify RetentionJob interval start/stop cleanup
    const job = new RetentionJob(db, { intervalMs: 60_000 });
    job.start();
    expect(job.hasActiveTimer()).toBe(true);
    job.stop();
    expect(job.hasActiveTimer()).toBe(false);
  });
});
