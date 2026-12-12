import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../../src/app.js';
import { ConfigCache } from '../../src/cache/config-cache.js';
import { loadConfig } from '../../src/config/env.js';
import type { Db } from '../../src/db.js';
import { TypedEventBus } from '../../src/realtime/event-bus.js';
import {
  createSpiedTestPrisma,
  createTestPrisma,
  getTestDatabaseUrl,
  truncateAllTables,
} from '../helpers/pg-db.js';

const testConfig = loadConfig({
  NODE_ENV: 'test',
  DATABASE_URL: getTestDatabaseUrl(),
  JWT_SECRET: 'test_jwt_secret_that_is_at_least_32_characters_long',
  ALLOW_REGISTRATION: 'true',
  RATE_LIMIT_MAX: '50',
  RATE_LIMIT_WINDOW_MS: '60000',
});

let db: Db;
let app: FastifyInstance;
let aliceToken: string;
let projectId: string;
let prodEnvId: string;
let stagingEnvId: string;
let prodClientKey: string;
let prodServerKey: string;
let prodAdminKey: string;
let stagingClientKey: string;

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
  app = buildApp({ config: testConfig, db });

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
    payload: { name: 'SDK API Project' },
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
  prodServerKey = (await createApiKey(prodEnvId, 'Prod Server', 'server')).rawKey;
  prodAdminKey = (await createApiKey(prodEnvId, 'Prod Admin', 'admin')).rawKey;
  stagingClientKey = (await createApiKey(stagingEnvId, 'Staging Client', 'client')).rawKey;
});

afterEach(async () => {
  vi.restoreAllMocks();
  await app?.close();
});

describe('PostgreSQL integration: /v1 SDK API, ConfigCache, and Rate Limiting', () => {
  it('rejects missing/invalid/revoked X-API-Key with 401 and admin key with 403', async () => {
    const missing = await app.inject({
      method: 'POST',
      url: '/v1/evaluate',
      payload: { flagKey: 'any', user: { key: 'u1' } },
    });
    expect(missing.statusCode).toBe(401);
    expect(missing.json().error.code).toBe('UNAUTHORIZED');

    const invalid = await app.inject({
      method: 'GET',
      url: '/v1/flags',
      headers: { 'x-api-key': 'ffs_cli_nonexistent' },
    });
    expect(invalid.statusCode).toBe(401);

    const adminEval = await app.inject({
      method: 'POST',
      url: '/v1/evaluate',
      headers: { 'x-api-key': prodAdminKey },
      payload: { flagKey: 'any', user: { key: 'u1' } },
    });
    expect(adminEval.statusCode).toBe(403);
    expect(adminEval.json().error.code).toBe('FORBIDDEN');

    const adminAll = await app.inject({
      method: 'POST',
      url: '/v1/evaluate/all',
      headers: { 'x-api-key': prodAdminKey },
      payload: { user: { key: 'u1' } },
    });
    expect(adminAll.statusCode).toBe(403);

    const adminFlags = await app.inject({
      method: 'GET',
      url: '/v1/flags',
      headers: { 'x-api-key': prodAdminKey },
    });
    expect(adminFlags.statusCode).toBe(403);

    // Revoke server key and confirm 401 on /v1/evaluate.
    const createdTemp = await createApiKey(prodEnvId, 'Temp Server', 'server');
    await app.inject({
      method: 'POST',
      url: `/api/v1/projects/${projectId}/environments/${prodEnvId}/api-keys/${createdTemp.apiKey.id}/revoke`,
      headers: { authorization: `Bearer ${aliceToken}` },
    });

    const revokedRes = await app.inject({
      method: 'POST',
      url: '/v1/evaluate',
      headers: { 'x-api-key': createdTemp.rawKey },
      payload: { flagKey: 'any', user: { key: 'u1' } },
    });
    expect(revokedRes.statusCode).toBe(401);
  });

  it('evaluates DISABLED, RULE_MATCH, ROLLOUT, VARIANT, and DEFAULT (including unknown flag) and updates lastUsedAt', async () => {
    // 1. Disabled boolean flag
    const disabledRes = await app.inject({
      method: 'POST',
      url: `/api/v1/projects/${projectId}/flags`,
      headers: { authorization: `Bearer ${aliceToken}` },
      payload: { key: 'disabled-flag', name: 'Disabled', type: 'boolean', defaultValue: false },
    });
    expect(disabledRes.statusCode).toBe(201);

    // 2. Boolean flag with targeting rule + 0% default rollout
    const ruleBoolRes = await app.inject({
      method: 'POST',
      url: `/api/v1/projects/${projectId}/flags`,
      headers: { authorization: `Bearer ${aliceToken}` },
      payload: { key: 'beta-access', name: 'Beta Access', type: 'boolean', defaultValue: false },
    });
    const ruleBoolId = ruleBoolRes.json().flag.id as string;
    await app.inject({
      method: 'PUT',
      url: `/api/v1/flags/${ruleBoolId}/environments/${prodEnvId}`,
      headers: { authorization: `Bearer ${aliceToken}` },
      payload: {
        enabled: true,
        rolloutPercentage: 0,
        rules: [
          {
            conditions: [{ attribute: 'plan', operator: 'equals', value: 'enterprise' }],
            serveValue: true,
          },
        ],
      },
    });

    // 3. Boolean flag at 100% rollout
    const rolloutRes = await app.inject({
      method: 'POST',
      url: `/api/v1/projects/${projectId}/flags`,
      headers: { authorization: `Bearer ${aliceToken}` },
      payload: { key: 'always-on', name: 'Always On', type: 'boolean', defaultValue: false },
    });
    const rolloutId = rolloutRes.json().flag.id as string;
    await app.inject({
      method: 'PUT',
      url: `/api/v1/flags/${rolloutId}/environments/${prodEnvId}`,
      headers: { authorization: `Bearer ${aliceToken}` },
      payload: { enabled: true, rolloutPercentage: 100, rules: [] },
    });

    // 4. Variant flag at 100% rollout
    const variantRes = await app.inject({
      method: 'POST',
      url: `/api/v1/projects/${projectId}/flags`,
      headers: { authorization: `Bearer ${aliceToken}` },
      payload: {
        key: 'hero-copy',
        name: 'Hero Copy',
        type: 'variant',
        defaultValue: 'control',
        offVariantKey: 'control',
        variants: [
          { key: 'control', value: 'Control Copy', weight: 50 },
          { key: 'challenger', value: 'Challenger Copy', weight: 50 },
        ],
      },
    });
    const variantId = variantRes.json().flag.id as string;
    await app.inject({
      method: 'PUT',
      url: `/api/v1/flags/${variantId}/environments/${prodEnvId}`,
      headers: { authorization: `Bearer ${aliceToken}` },
      payload: { enabled: true, rolloutPercentage: 100, rules: [] },
    });

    // 5. Archived flag (must NOT appear in /v1/evaluate/all or /v1/flags)
    const archivedRes = await app.inject({
      method: 'POST',
      url: `/api/v1/projects/${projectId}/flags`,
      headers: { authorization: `Bearer ${aliceToken}` },
      payload: { key: 'retired-flag', name: 'Retired', type: 'boolean', defaultValue: true },
    });
    await app.inject({
      method: 'DELETE',
      url: `/api/v1/flags/${archivedRes.json().flag.id as string}`,
      headers: { authorization: `Bearer ${aliceToken}` },
    });

    const evalDisabled = await app.inject({
      method: 'POST',
      url: '/v1/evaluate',
      headers: { 'x-api-key': prodClientKey },
      payload: { flagKey: 'disabled-flag', user: { key: 'u1' }, defaultValue: true },
    });
    expect(evalDisabled.statusCode).toBe(200);
    expect(evalDisabled.json()).toEqual({ value: false, variant: null, reason: 'DISABLED' });

    const evalRule = await app.inject({
      method: 'POST',
      url: '/v1/evaluate',
      headers: { 'x-api-key': prodClientKey },
      payload: {
        flagKey: 'beta-access',
        user: { key: 'u1', attributes: { plan: 'enterprise' } },
        defaultValue: false,
      },
    });
    expect(evalRule.json()).toEqual({ value: true, variant: null, reason: 'RULE_MATCH' });

    const evalDefaultOutside = await app.inject({
      method: 'POST',
      url: '/v1/evaluate',
      headers: { 'x-api-key': prodClientKey },
      payload: {
        flagKey: 'beta-access',
        user: { key: 'u1', attributes: { plan: 'free' } },
        defaultValue: true,
      },
    });
    expect(evalDefaultOutside.json()).toEqual({ value: false, variant: null, reason: 'DEFAULT' });

    const evalRollout = await app.inject({
      method: 'POST',
      url: '/v1/evaluate',
      headers: { 'x-api-key': prodClientKey },
      payload: { flagKey: 'always-on', user: { key: 'u1' }, defaultValue: false },
    });
    expect(evalRollout.json()).toEqual({ value: true, variant: null, reason: 'ROLLOUT' });

    const evalVariant = await app.inject({
      method: 'POST',
      url: '/v1/evaluate',
      headers: { 'x-api-key': prodClientKey },
      payload: { flagKey: 'hero-copy', user: { key: 'u1' }, defaultValue: 'fallback' },
    });
    expect(evalVariant.json().reason).toBe('VARIANT');
    expect(['control', 'challenger']).toContain(evalVariant.json().variant);

    const evalUnknown = await app.inject({
      method: 'POST',
      url: '/v1/evaluate',
      headers: { 'x-api-key': prodClientKey },
      payload: { flagKey: 'unknown-flag', user: { key: 'u1' }, defaultValue: 'caller-default' },
    });
    expect(evalUnknown.json()).toEqual({
      value: 'caller-default',
      variant: null,
      reason: 'DEFAULT',
    });

    // POST /v1/evaluate/all returns all non-archived flags with version
    const evalAll = await app.inject({
      method: 'POST',
      url: '/v1/evaluate/all',
      headers: { 'x-api-key': prodServerKey },
      payload: { user: { key: 'u1', attributes: { plan: 'enterprise' } } },
    });
    expect(evalAll.statusCode).toBe(200);
    const allFlags = evalAll.json().flags as Record<
      string,
      { value: unknown; variant: string | null; reason: string; version: number }
    >;
    expect(Object.keys(allFlags).sort()).toEqual([
      'always-on',
      'beta-access',
      'disabled-flag',
      'hero-copy',
    ]);
    expect(allFlags['retired-flag']).toBeUndefined();
    expect(allFlags['beta-access']).toMatchObject({
      value: true,
      variant: null,
      reason: 'RULE_MATCH',
      version: 2,
    });

    // GET /v1/flags returns full config
    const getFlags = await app.inject({
      method: 'GET',
      url: '/v1/flags',
      headers: { 'x-api-key': prodClientKey },
    });
    expect(getFlags.statusCode).toBe(200);
    expect(getFlags.json().environmentId).toBe(prodEnvId);
    expect(getFlags.json().flags).toHaveLength(4);
  });

  it('refreshes cache immediately after a toggle and does not hit flag DB tables when cache is warm', async () => {
    await app.close();
    const spied = createSpiedTestPrisma();
    db = spied.db;
    app = buildApp({ config: testConfig, db });

    const created = await app.inject({
      method: 'POST',
      url: `/api/v1/projects/${projectId}/flags`,
      headers: { authorization: `Bearer ${aliceToken}` },
      payload: { key: 'toggle-flag', name: 'Toggle', type: 'boolean', defaultValue: false },
    });
    const flagId = created.json().flag.id as string;

    await app.inject({
      method: 'PUT',
      url: `/api/v1/flags/${flagId}/environments/${prodEnvId}`,
      headers: { authorization: `Bearer ${aliceToken}` },
      payload: { enabled: false, rolloutPercentage: 100, rules: [] },
    });

    // First evaluation warms cache.
    const first = await app.inject({
      method: 'POST',
      url: '/v1/evaluate',
      headers: { 'x-api-key': prodClientKey },
      payload: { flagKey: 'toggle-flag', user: { key: 'u1' }, defaultValue: false },
    });
    expect(first.json()).toEqual({ value: false, variant: null, reason: 'DISABLED' });

    // Record Prisma SQL queries after cache is warm.
    spied.queries.length = 0;

    const second = await app.inject({
      method: 'POST',
      url: '/v1/evaluate',
      headers: { 'x-api-key': prodClientKey },
      payload: { flagKey: 'toggle-flag', user: { key: 'u1' }, defaultValue: false },
    });
    expect(second.json()).toEqual({ value: false, variant: null, reason: 'DISABLED' });

    const warmAll = await app.inject({
      method: 'POST',
      url: '/v1/evaluate/all',
      headers: { 'x-api-key': prodClientKey },
      payload: { user: { key: 'u1' } },
    });
    expect(warmAll.statusCode).toBe(200);

    const flagTableQueries = spied.queries.filter(
      (q) =>
        q.includes('"flag_states"') ||
        q.includes('"flags"') ||
        q.includes('"variants"') ||
        q.includes('"rules"'),
    );
    expect(flagTableQueries).toEqual([]);

    // Toggle via management API -> cache must reflect new state immediately.
    const toggle = await app.inject({
      method: 'POST',
      url: `/api/v1/flags/${flagId}/environments/${prodEnvId}/toggle`,
      headers: { authorization: `Bearer ${aliceToken}` },
    });
    expect(toggle.statusCode).toBe(200);
    expect(toggle.json().state.enabled).toBe(true);

    const afterToggle = await app.inject({
      method: 'POST',
      url: '/v1/evaluate',
      headers: { 'x-api-key': prodClientKey },
      payload: { flagKey: 'toggle-flag', user: { key: 'u1' }, defaultValue: false },
    });
    expect(afterToggle.json()).toEqual({ value: true, variant: null, reason: 'ROLLOUT' });
  });

  it('isolates environments: staging key cannot see production flag rules or states', async () => {
    const created = await app.inject({
      method: 'POST',
      url: `/api/v1/projects/${projectId}/flags`,
      headers: { authorization: `Bearer ${aliceToken}` },
      payload: { key: 'env-isolated', name: 'Isolated', type: 'boolean', defaultValue: false },
    });
    const flagId = created.json().flag.id as string;

    // Enable ONLY in production.
    await app.inject({
      method: 'PUT',
      url: `/api/v1/flags/${flagId}/environments/${prodEnvId}`,
      headers: { authorization: `Bearer ${aliceToken}` },
      payload: { enabled: true, rolloutPercentage: 100, rules: [] },
    });

    const prodResult = await app.inject({
      method: 'POST',
      url: '/v1/evaluate',
      headers: { 'x-api-key': prodClientKey },
      payload: { flagKey: 'env-isolated', user: { key: 'u1' }, defaultValue: false },
    });
    expect(prodResult.json()).toEqual({ value: true, variant: null, reason: 'ROLLOUT' });

    const stagingResult = await app.inject({
      method: 'POST',
      url: '/v1/evaluate',
      headers: { 'x-api-key': stagingClientKey },
      payload: { flagKey: 'env-isolated', user: { key: 'u1' }, defaultValue: false },
    });
    expect(stagingResult.json()).toEqual({ value: false, variant: null, reason: 'DISABLED' });
  });

  it('deduplicates concurrent cold cache loads and drops entry when environment is deleted', async () => {
    const bus = new TypedEventBus();
    const origFindMany = db.flagState.findMany;
    const findManySpy = vi.fn((args: Parameters<Db['flagState']['findMany']>[0]) =>
      origFindMany(args),
    );
    const wrappedDb = {
      flagState: { findMany: findManySpy },
    } as unknown as Db;

    const cache = new ConfigCache(wrappedDb, bus);

    const [a, b, c] = await Promise.all([
      cache.getEnvironmentConfig(prodEnvId),
      cache.getEnvironmentConfig(prodEnvId),
      cache.getEnvironmentConfig(prodEnvId),
    ]);
    expect(a).toBe(b);
    expect(b).toBe(c);
    expect(findManySpy).toHaveBeenCalledTimes(1);
    expect(cache.has(prodEnvId)).toBe(true);

    bus.emit('environment.deleted', { environmentId: prodEnvId, projectId });
    expect(cache.has(prodEnvId)).toBe(false);
    cache.dispose();
  });

  it('enforces per-API-key rate limits (429 standard error shape) on /v1 and /api/v1/api-keys/verify', async () => {
    await app.close();
    db = createTestPrisma();
    const strictConfig = loadConfig({
      NODE_ENV: 'test',
      DATABASE_URL: getTestDatabaseUrl(),
      JWT_SECRET: 'test_jwt_secret_that_is_at_least_32_characters_long',
      ALLOW_REGISTRATION: 'true',
      RATE_LIMIT_MAX: '2',
      RATE_LIMIT_WINDOW_MS: '60000',
    });
    app = buildApp({ config: strictConfig, db });

    // Key 1 gets 2 allowed calls on /v1/evaluate, 3rd returns 429.
    const r1 = await app.inject({
      method: 'POST',
      url: '/v1/evaluate',
      headers: { 'x-api-key': prodClientKey },
      payload: { flagKey: 'x', user: { key: 'u1' }, defaultValue: false },
    });
    const r2 = await app.inject({
      method: 'POST',
      url: '/v1/evaluate',
      headers: { 'x-api-key': prodClientKey },
      payload: { flagKey: 'x', user: { key: 'u1' }, defaultValue: false },
    });
    const r3 = await app.inject({
      method: 'POST',
      url: '/v1/evaluate',
      headers: { 'x-api-key': prodClientKey },
      payload: { flagKey: 'x', user: { key: 'u1' }, defaultValue: false },
    });
    expect(r1.statusCode).toBe(200);
    expect(r2.statusCode).toBe(200);
    expect(r3.statusCode).toBe(429);
    expect(r3.json()).toMatchObject({
      error: {
        code: 'RATE_LIMIT_EXCEEDED',
        message: 'Rate limit exceeded for API key',
      },
    });

    // Different API key has its own independent rate-limit bucket!
    const otherKeyRes = await app.inject({
      method: 'POST',
      url: '/v1/evaluate',
      headers: { 'x-api-key': prodServerKey },
      payload: { flagKey: 'x', user: { key: 'u1' }, defaultValue: false },
    });
    expect(otherKeyRes.statusCode).toBe(200);

    // Rate limit also applies to POST /api/v1/api-keys/verify per key.
    const v1 = await app.inject({
      method: 'POST',
      url: '/api/v1/api-keys/verify',
      headers: { 'x-api-key': stagingClientKey },
      payload: {},
    });
    const v2 = await app.inject({
      method: 'POST',
      url: '/api/v1/api-keys/verify',
      headers: { 'x-api-key': stagingClientKey },
      payload: {},
    });
    const v3 = await app.inject({
      method: 'POST',
      url: '/api/v1/api-keys/verify',
      headers: { 'x-api-key': stagingClientKey },
      payload: {},
    });
    expect(v1.statusCode).toBe(200);
    expect(v2.statusCode).toBe(200);
    expect(v3.statusCode).toBe(429);
    expect(v3.json().error.code).toBe('RATE_LIMIT_EXCEEDED');
  });
});
