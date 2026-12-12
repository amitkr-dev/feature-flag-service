import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../../src/app.js';
import { loadConfig } from '../../src/config/env.js';
import type { Db } from '../../src/db.js';
import { TypedEventBus, type FlagConfigChangedEvent } from '../../src/realtime/event-bus.js';
import { createTestPrisma, getTestDatabaseUrl, truncateAllTables } from '../helpers/pg-db.js';

const testConfig = loadConfig({
  NODE_ENV: 'test',
  DATABASE_URL: getTestDatabaseUrl(),
  JWT_SECRET: 'test_jwt_secret_that_is_at_least_32_characters_long',
  ALLOW_REGISTRATION: 'true',
});

let db: Db;
let app: FastifyInstance;
let bus: TypedEventBus;
let emitted: FlagConfigChangedEvent[];
let aliceId: string;
let aliceToken: string;
let bobToken: string;
let projectId: string;
let devEnvId: string;
let prodEnvId: string;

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
  bus = new TypedEventBus();
  emitted = [];
  bus.on('flag.changed', (ev) => emitted.push(ev));
  app = buildApp({ config: testConfig, db, eventBus: bus });

  const alice = await registerUser('alice@example.com', 'Alice');
  aliceId = alice.userId;
  aliceToken = alice.token;

  const bob = await registerUser('bob@example.com', 'Bob');
  bobToken = bob.token;

  const projRes = await app.inject({
    method: 'POST',
    url: '/api/v1/projects',
    headers: { authorization: `Bearer ${aliceToken}` },
    payload: { name: 'Flags Project' },
  });
  projectId = projRes.json().project.id as string;

  const devRes = await app.inject({
    method: 'POST',
    url: `/api/v1/projects/${projectId}/environments`,
    headers: { authorization: `Bearer ${aliceToken}` },
    payload: { key: 'development' },
  });
  devEnvId = devRes.json().environment.id as string;

  const prodRes = await app.inject({
    method: 'POST',
    url: `/api/v1/projects/${projectId}/environments`,
    headers: { authorization: `Bearer ${aliceToken}` },
    payload: { key: 'production' },
  });
  prodEnvId = prodRes.json().environment.id as string;
});

afterEach(async () => {
  await app?.close();
});

describe('PostgreSQL integration: Flag management', () => {
  it('creates FlagStates for all existing environments and new states for active flags when creating an environment', async () => {
    const createActive = await app.inject({
      method: 'POST',
      url: `/api/v1/projects/${projectId}/flags`,
      headers: { authorization: `Bearer ${aliceToken}` },
      payload: {
        key: 'new-checkout',
        name: 'New Checkout',
        type: 'boolean',
        defaultValue: false,
      },
    });
    expect(createActive.statusCode).toBe(201);
    const activeFlag = createActive.json().flag;
    expect(activeFlag.states).toHaveLength(2);
    for (const state of activeFlag.states) {
      expect(state.enabled).toBe(false);
      expect(state.rolloutPercentage).toBe(0);
      expect(state.version).toBe(1);
    }

    // Also confirm emitted events on creation.
    expect(emitted).toHaveLength(2);
    expect(emitted.map((e) => e.version)).toEqual([1, 1]);

    // Create a second flag and archive it so it must NOT get a state on new environments.
    const createToArchive = await app.inject({
      method: 'POST',
      url: `/api/v1/projects/${projectId}/flags`,
      headers: { authorization: `Bearer ${aliceToken}` },
      payload: {
        key: 'legacy-banner',
        name: 'Legacy Banner',
        type: 'boolean',
        defaultValue: false,
      },
    });
    const archivedFlagId = createToArchive.json().flag.id as string;

    const archiveRes = await app.inject({
      method: 'DELETE',
      url: `/api/v1/flags/${archivedFlagId}`,
      headers: { authorization: `Bearer ${aliceToken}` },
    });
    expect(archiveRes.statusCode).toBe(200);
    expect(archiveRes.json().flag.archived).toBe(true);

    // Create a new staging environment; only the non-archived flag gets a new FlagState.
    const stagingRes = await app.inject({
      method: 'POST',
      url: `/api/v1/projects/${projectId}/environments`,
      headers: { authorization: `Bearer ${aliceToken}` },
      payload: { key: 'staging' },
    });
    expect(stagingRes.statusCode).toBe(201);
    const stagingId = stagingRes.json().environment.id as string;

    const stagingStates = await db.flagState.findMany({ where: { environmentId: stagingId } });
    expect(stagingStates).toHaveLength(1);
    expect(stagingStates[0]).toMatchObject({
      flagId: activeFlag.id,
      enabled: false,
      rolloutPercentage: 0,
      version: 1,
    });
  });

  it('rejects duplicate flag keys (409), invalid keys, invalid weights (!= 100), invalid operators (400), and invalid rollout', async () => {
    const validCreate = await app.inject({
      method: 'POST',
      url: `/api/v1/projects/${projectId}/flags`,
      headers: { authorization: `Bearer ${aliceToken}` },
      payload: {
        key: 'pricing-tier',
        name: 'Pricing Tier',
        type: 'variant',
        defaultValue: 'control',
        offVariantKey: 'control',
        variants: [
          { key: 'control', value: 'control', weight: 50 },
          { key: 'pro', value: 'pro', weight: 50 },
        ],
      },
    });
    expect(validCreate.statusCode).toBe(201);
    const flagId = validCreate.json().flag.id as string;

    const duplicate = await app.inject({
      method: 'POST',
      url: `/api/v1/projects/${projectId}/flags`,
      headers: { authorization: `Bearer ${aliceToken}` },
      payload: {
        key: 'pricing-tier',
        name: 'Duplicate',
        type: 'boolean',
        defaultValue: false,
      },
    });
    expect(duplicate.statusCode).toBe(409);

    const invalidKey = await app.inject({
      method: 'POST',
      url: `/api/v1/projects/${projectId}/flags`,
      headers: { authorization: `Bearer ${aliceToken}` },
      payload: {
        key: 'Bad_Key!',
        name: 'Invalid Key',
        type: 'boolean',
        defaultValue: false,
      },
    });
    expect(invalidKey.statusCode).toBe(400);

    const badWeights = await app.inject({
      method: 'PUT',
      url: `/api/v1/flags/${flagId}/environments/${prodEnvId}`,
      headers: { authorization: `Bearer ${aliceToken}` },
      payload: {
        enabled: true,
        rolloutPercentage: 100,
        variants: [
          { key: 'control', value: 'control', weight: 60 },
          { key: 'pro', value: 'pro', weight: 30 },
        ],
        rules: [],
      },
    });
    expect(badWeights.statusCode).toBe(400);
    expect(badWeights.json().error.code).toBe('VALIDATION_ERROR');

    const badOperator = await app.inject({
      method: 'PUT',
      url: `/api/v1/flags/${flagId}/environments/${prodEnvId}`,
      headers: { authorization: `Bearer ${aliceToken}` },
      payload: {
        enabled: true,
        rolloutPercentage: 100,
        rules: [
          {
            conditions: [{ attribute: 'country', operator: 'regexMatch', value: 'US' }],
            serveVariant: 'pro',
          },
        ],
      },
    });
    expect(badOperator.statusCode).toBe(400);

    const badRollout = await app.inject({
      method: 'PUT',
      url: `/api/v1/flags/${flagId}/environments/${prodEnvId}`,
      headers: { authorization: `Bearer ${aliceToken}` },
      payload: {
        enabled: true,
        rolloutPercentage: 105,
        rules: [],
      },
    });
    expect(badRollout.statusCode).toBe(400);
  });

  it('increments version on every change, replaces rules atomically, records before/after audit rows, and emits events', async () => {
    const createRes = await app.inject({
      method: 'POST',
      url: `/api/v1/projects/${projectId}/flags`,
      headers: { authorization: `Bearer ${aliceToken}` },
      payload: {
        key: 'dark-mode',
        name: 'Dark Mode',
        type: 'boolean',
        defaultValue: false,
      },
    });
    const flagId = createRes.json().flag.id as string;
    emitted.length = 0;

    // 1. PUT state + rules (version 1 -> 2)
    const put1 = await app.inject({
      method: 'PUT',
      url: `/api/v1/flags/${flagId}/environments/${devEnvId}`,
      headers: { authorization: `Bearer ${aliceToken}` },
      payload: {
        enabled: true,
        rolloutPercentage: 50,
        rules: [
          {
            conditions: [{ attribute: 'email', operator: 'endsWith', value: '@acme.com' }],
            serveValue: true,
          },
          {
            conditions: [{ attribute: 'plan', operator: 'in', value: ['pro', 'enterprise'] }],
            serveValue: true,
          },
        ],
      },
    });
    expect(put1.statusCode).toBe(200);
    expect(put1.json().state.version).toBe(2);
    expect(put1.json().state.rules).toHaveLength(2);
    expect(emitted).toEqual([{ environmentId: devEnvId, flagKey: 'dark-mode', version: 2 }]);

    // 2. Replace rules atomically on second PUT (version 2 -> 3)
    const put2 = await app.inject({
      method: 'PUT',
      url: `/api/v1/flags/${flagId}/environments/${devEnvId}`,
      headers: { authorization: `Bearer ${aliceToken}` },
      payload: {
        enabled: true,
        rolloutPercentage: 75,
        rules: [
          {
            conditions: [{ attribute: 'age', operator: 'gt', value: 21 }],
            serveValue: true,
          },
        ],
      },
    });
    expect(put2.statusCode).toBe(200);
    expect(put2.json().state.version).toBe(3);
    expect(put2.json().state.rules).toHaveLength(1);

    // 3. Toggle (version 3 -> 4)
    const toggleRes = await app.inject({
      method: 'POST',
      url: `/api/v1/flags/${flagId}/environments/${devEnvId}/toggle`,
      headers: { authorization: `Bearer ${aliceToken}` },
    });
    expect(toggleRes.statusCode).toBe(200);
    expect(toggleRes.json().state.enabled).toBe(false);
    expect(toggleRes.json().state.version).toBe(4);

    // 4. PATCH flag metadata (version 4 -> 5)
    const patchRes = await app.inject({
      method: 'PATCH',
      url: `/api/v1/flags/${flagId}`,
      headers: { authorization: `Bearer ${aliceToken}` },
      payload: { name: 'Dark Mode UI', defaultValue: true },
    });
    expect(patchRes.statusCode).toBe(200);
    expect(patchRes.json().flag.name).toBe('Dark Mode UI');

    // 5. DELETE = archive (version 5 -> 6), record still exists in DB
    const delRes = await app.inject({
      method: 'DELETE',
      url: `/api/v1/flags/${flagId}`,
      headers: { authorization: `Bearer ${aliceToken}` },
    });
    expect(delRes.statusCode).toBe(200);
    expect(delRes.json().flag.archived).toBe(true);

    const getRes = await app.inject({
      method: 'GET',
      url: `/api/v1/flags/${flagId}`,
      headers: { authorization: `Bearer ${aliceToken}` },
    });
    expect(getRes.statusCode).toBe(200);
    const devState = (
      getRes.json().flag.states as Array<{ environmentId: string; version: number }>
    ).find((s) => s.environmentId === devEnvId);
    expect(devState?.version).toBe(6);

    const logs = await db.auditLog.findMany({
      where: { flagId },
      orderBy: { createdAt: 'asc' },
    });
    expect(logs.map((l) => l.action)).toEqual([
      'flag.created',
      'flag_state.updated',
      'flag_state.updated',
      'flag_state.toggled',
      'flag.updated',
      'flag.archived',
    ]);
    for (const log of logs) {
      expect(log.actor).toBe(aliceId);
    }
    expect(logs[3]?.before).toMatchObject({ enabled: true, version: 3 });
    expect(logs[3]?.after).toMatchObject({ enabled: false, version: 4 });
    expect(logs[4]?.before).toMatchObject({ name: 'Dark Mode', defaultValue: false });
    expect(logs[4]?.after).toMatchObject({ name: 'Dark Mode UI', defaultValue: true });
    expect(logs[5]?.before).toEqual({ archived: false });
    expect(logs[5]?.after).toEqual({ archived: true });
  });

  it('supports list search, archived filter, pagination, and enforces 403 cross-user access', async () => {
    await app.inject({
      method: 'POST',
      url: `/api/v1/projects/${projectId}/flags`,
      headers: { authorization: `Bearer ${aliceToken}` },
      payload: { key: 'alpha-search', name: 'Alpha Search', type: 'boolean', defaultValue: false },
    });
    const betaRes = await app.inject({
      method: 'POST',
      url: `/api/v1/projects/${projectId}/flags`,
      headers: { authorization: `Bearer ${aliceToken}` },
      payload: { key: 'beta-feature', name: 'Beta Feature', type: 'boolean', defaultValue: true },
    });
    const betaId = betaRes.json().flag.id as string;
    await app.inject({
      method: 'DELETE',
      url: `/api/v1/flags/${betaId}`,
      headers: { authorization: `Bearer ${aliceToken}` },
    });

    const listSearch = await app.inject({
      method: 'GET',
      url: `/api/v1/projects/${projectId}/flags?search=alpha&archived=false&page=1&pageSize=10`,
      headers: { authorization: `Bearer ${aliceToken}` },
    });
    expect(listSearch.statusCode).toBe(200);
    expect(listSearch.json().flags).toHaveLength(1);
    expect(listSearch.json().flags[0].states).toHaveLength(2);
    expect(listSearch.json().pagination.total).toBe(1);

    const listArchived = await app.inject({
      method: 'GET',
      url: `/api/v1/projects/${projectId}/flags?archived=true`,
      headers: { authorization: `Bearer ${aliceToken}` },
    });
    expect(listArchived.json().flags).toHaveLength(1);
    expect(listArchived.json().flags[0].key).toBe('beta-feature');

    // Cross-user access must return 403 across all flag routes.
    const bobList = await app.inject({
      method: 'GET',
      url: `/api/v1/projects/${projectId}/flags`,
      headers: { authorization: `Bearer ${bobToken}` },
    });
    expect(bobList.statusCode).toBe(403);

    const bobCreate = await app.inject({
      method: 'POST',
      url: `/api/v1/projects/${projectId}/flags`,
      headers: { authorization: `Bearer ${bobToken}` },
      payload: { key: 'hijack', name: 'Hijack', type: 'boolean', defaultValue: false },
    });
    expect(bobCreate.statusCode).toBe(403);

    const bobGet = await app.inject({
      method: 'GET',
      url: `/api/v1/flags/${betaId}`,
      headers: { authorization: `Bearer ${bobToken}` },
    });
    expect(bobGet.statusCode).toBe(403);

    const bobPatch = await app.inject({
      method: 'PATCH',
      url: `/api/v1/flags/${betaId}`,
      headers: { authorization: `Bearer ${bobToken}` },
      payload: { name: 'Hijacked' },
    });
    expect(bobPatch.statusCode).toBe(403);

    const bobDelete = await app.inject({
      method: 'DELETE',
      url: `/api/v1/flags/${betaId}`,
      headers: { authorization: `Bearer ${bobToken}` },
    });
    expect(bobDelete.statusCode).toBe(403);

    const bobPut = await app.inject({
      method: 'PUT',
      url: `/api/v1/flags/${betaId}/environments/${devEnvId}`,
      headers: { authorization: `Bearer ${bobToken}` },
      payload: { enabled: true, rolloutPercentage: 100, rules: [] },
    });
    expect(bobPut.statusCode).toBe(403);

    const bobToggle = await app.inject({
      method: 'POST',
      url: `/api/v1/flags/${betaId}/environments/${devEnvId}/toggle`,
      headers: { authorization: `Bearer ${bobToken}` },
    });
    expect(bobToggle.statusCode).toBe(403);
  });
});
