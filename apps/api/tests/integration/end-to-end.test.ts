import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { createClient, type FeatureFlagClient } from '@ffs/sdk';
import { buildApp } from '../../src/app.js';
import { loadConfig } from '../../src/config/env.js';
import type { Db } from '../../src/db.js';
import { TypedEventBus } from '../../src/realtime/event-bus.js';
import { createTestPrisma, getTestDatabaseUrl, truncateAllTables } from '../helpers/pg-db.js';

const testConfig = loadConfig({
  NODE_ENV: 'test',
  DATABASE_URL: getTestDatabaseUrl(),
  JWT_SECRET: 'test_jwt_secret_that_is_at_least_32_characters_long',
  ALLOW_REGISTRATION: 'true',
  SSE_HEARTBEAT_MS: '5000',
  ANALYTICS_FLUSH_MS: '60000',
});

let db: Db;
let app: FastifyInstance | undefined;
let sdkClient: FeatureFlagClient | undefined;
let baseUrl: string;

beforeEach(async () => {
  db = createTestPrisma();
  await truncateAllTables(db);
  app = buildApp({ config: testConfig, db, eventBus: new TypedEventBus() });
  await app.listen({ port: 0, host: '127.0.0.1' });
  const addr = app.server.address() as AddressInfo;
  baseUrl = `http://127.0.0.1:${addr.port}`;
});

afterEach(async () => {
  sdkClient?.close();
  sdkClient = undefined;
  await app?.close();
  app = undefined;
});

async function apiJson<T>(
  path: string,
  options: { method?: string; token?: string; body?: unknown } = {},
): Promise<{ status: number; data: T }> {
  const res = await fetch(`${baseUrl}${path}`, {
    method: options.method ?? 'GET',
    headers: {
      ...(options.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...(options.token ? { Authorization: `Bearer ${options.token}` } : {}),
    },
    ...(options.body !== undefined ? { body: JSON.stringify(options.body) } : {}),
  });
  const data = (await res.json()) as T;
  return { status: res.status, data };
}

describe('End-to-end: management API + Postgres + real-time SDK', () => {
  it('creates project, environment, API key and flag, evaluates via SDK, toggles flag, and receives live update', async () => {
    const reg = await apiJson<{ accessToken: string }>('/api/v1/auth/register', {
      method: 'POST',
      body: {
        email: 'e2e@example.com',
        name: 'E2E Admin',
        password: 'StrongPassword123!',
      },
    });
    expect(reg.status).toBe(201);
    const token = reg.data.accessToken;

    const projectRes = await apiJson<{ project: { id: string } }>('/api/v1/projects', {
      method: 'POST',
      token,
      body: { name: 'E2E Storefront', description: 'Integration test project' },
    });
    expect(projectRes.status).toBe(201);
    const projectId = projectRes.data.project.id;

    const envRes = await apiJson<{ environment: { id: string } }>(
      `/api/v1/projects/${projectId}/environments`,
      {
        method: 'POST',
        token,
        body: { key: 'production', name: 'Production' },
      },
    );
    expect(envRes.status).toBe(201);
    const envId = envRes.data.environment.id;

    const keyRes = await apiJson<{ rawKey: string }>(
      `/api/v1/projects/${projectId}/environments/${envId}/api-keys`,
      {
        method: 'POST',
        token,
        body: { name: 'e2e-sdk-client', type: 'client' },
      },
    );
    expect(keyRes.status).toBe(201);
    const sdkApiKey = keyRes.data.rawKey;

    const flagRes = await apiJson<{ flag: { id: string } }>(`/api/v1/projects/${projectId}/flags`, {
      method: 'POST',
      token,
      body: {
        key: 'e2e-new-checkout',
        name: 'E2E New Checkout',
        type: 'boolean',
        defaultValue: false,
      },
    });
    expect(flagRes.status).toBe(201);
    const flagId = flagRes.data.flag.id;

    // Set 100% rollout while initially disabled so toggling ON immediately turns it true.
    const configRes = await apiJson(`/api/v1/flags/${flagId}/environments/${envId}`, {
      method: 'PUT',
      token,
      body: {
        enabled: false,
        rolloutPercentage: 100,
        rules: [],
      },
    });
    expect(configRes.status).toBe(200);

    sdkClient = createClient({
      baseUrl,
      apiKey: sdkApiKey,
      user: { key: 'e2e-user-1', attributes: { country: 'IN' } },
      defaults: { 'e2e-new-checkout': false },
      pollIntervalMs: 60_000,
      storage: false,
    });

    await sdkClient.ready();
    expect(sdkClient.isEnabled('e2e-new-checkout', true)).toBe(false);

    const changeReceived = new Promise<boolean>((resolve, reject) => {
      const timer = setTimeout(
        () => reject(new Error('Timed out waiting for SDK change event')),
        2000,
      );
      const unsubscribe = sdkClient!.onChange((event) => {
        if (event.flagKey === 'e2e-new-checkout' && event.value === true) {
          clearTimeout(timer);
          unsubscribe();
          resolve(true);
        }
      });
    });

    const toggleRes = await apiJson(`/api/v1/flags/${flagId}/environments/${envId}/toggle`, {
      method: 'POST',
      token,
    });
    expect(toggleRes.status).toBe(200);

    await expect(changeReceived).resolves.toBe(true);
    expect(sdkClient.isEnabled('e2e-new-checkout', false)).toBe(true);
  });
});
