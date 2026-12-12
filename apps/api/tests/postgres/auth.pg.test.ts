import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../../src/app.js';
import { loadConfig } from '../../src/config/env.js';
import type { Db } from '../../src/db.js';
import { cleanupExpiredRevokedTokens } from '../../src/services/auth.service.js';
import { createTestPrisma, getTestDatabaseUrl, truncateAllTables } from '../helpers/pg-db.js';

const baseEnv = {
  NODE_ENV: 'test',
  DATABASE_URL: getTestDatabaseUrl(),
  JWT_SECRET: 'test_jwt_secret_that_is_at_least_32_characters_long',
};

const registrationEnabledConfig = loadConfig({ ...baseEnv, ALLOW_REGISTRATION: 'true' });
const registrationDisabledConfig = loadConfig({ ...baseEnv });

let db: Db;
let app: FastifyInstance;

beforeEach(async () => {
  db = createTestPrisma();
  await truncateAllTables(db);
  app = buildApp({ config: registrationEnabledConfig, db });
});

afterEach(async () => {
  await app?.close();
});

describe('PostgreSQL integration: Authentication flow', () => {
  it('blocks registration with 403 FORBIDDEN when ALLOW_REGISTRATION is false', async () => {
    await app.close();
    db = createTestPrisma();
    app = buildApp({ config: registrationDisabledConfig, db });

    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/register',
      payload: { email: 'locked@example.com', name: 'Locked', password: 'StrongPassword123!' },
    });

    expect(res.statusCode).toBe(403);
    expect(res.json().error.code).toBe('FORBIDDEN');
    expect(await db.user.count()).toBe(0);
  });

  it('registers, hashes password, enforces unique email, logs in, and handles invalid credentials', async () => {
    const regRes = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/register',
      payload: { email: 'Alice@Example.com', name: 'Alice', password: 'StrongPassword123!' },
    });
    expect(regRes.statusCode).toBe(201);
    expect(regRes.json().user.passwordHash).toBeUndefined();

    const storedUser = await db.user.findUnique({ where: { email: 'alice@example.com' } });
    expect(storedUser?.passwordHash).toMatch(/^\$argon2/);

    const auditCount = await db.auditLog.count({ where: { action: 'user.registered' } });
    expect(auditCount).toBe(1);

    const dupRes = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/register',
      payload: { email: 'alice@example.com', name: 'Dup', password: 'StrongPassword123!' },
    });
    expect(dupRes.statusCode).toBe(409);

    const loginOk = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { email: 'alice@example.com', password: 'StrongPassword123!' },
    });
    expect(loginOk.statusCode).toBe(200);
    expect(loginOk.json().accessToken).toBeTypeOf('string');

    const badPass = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { email: 'alice@example.com', password: 'WrongPassword!' },
    });
    const unknownEmail = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { email: 'missing@example.com', password: 'WrongPassword!' },
    });
    expect(badPass.statusCode).toBe(401);
    expect(unknownEmail.statusCode).toBe(401);
    expect(badPass.json().error.message).toBe(unknownEmail.json().error.message);
  });

  it('protects routes, invalidates JWT on logout, and cleans up expired revoked_tokens', async () => {
    const unauth = await app.inject({ method: 'GET', url: '/api/v1/auth/me' });
    expect(unauth.statusCode).toBe(401);

    const regRes = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/register',
      payload: { email: 'carol@example.com', name: 'Carol', password: 'StrongPassword123!' },
    });
    const token = regRes.json().accessToken as string;
    const userId = regRes.json().user.id as string;

    const meRes = await app.inject({
      method: 'GET',
      url: '/api/v1/auth/me',
      headers: { authorization: `Bearer ${token}` },
    });
    expect(meRes.statusCode).toBe(200);
    expect(meRes.json().user.email).toBe('carol@example.com');

    const logoutRes = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/logout',
      headers: { authorization: `Bearer ${token}` },
    });
    expect(logoutRes.statusCode).toBe(200);
    expect(await db.revokedToken.count()).toBe(1);

    const afterLogout = await app.inject({
      method: 'GET',
      url: '/api/v1/auth/me',
      headers: { authorization: `Bearer ${token}` },
    });
    expect(afterLogout.statusCode).toBe(401);

    const now = new Date();
    await db.revokedToken.create({
      data: {
        jti: 'expired-postgres-jti',
        userId,
        expiresAt: new Date(now.getTime() - 60_000),
      },
    });

    const cleanup = await cleanupExpiredRevokedTokens(db, now);
    expect(cleanup.deletedCount).toBe(1);
    expect(await db.revokedToken.count()).toBe(1);
  });
});
