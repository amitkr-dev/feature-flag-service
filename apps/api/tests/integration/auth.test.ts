import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../../src/app.js';
import { loadConfig } from '../../src/config/env.js';
import { cleanupExpiredRevokedTokens } from '../../src/services/auth.service.js';
import { createInMemoryDb, type InMemoryStore } from '../helpers/in-memory-db.js';

const testConfig = loadConfig({
  NODE_ENV: 'test',
  DATABASE_URL: 'postgresql://test:test@localhost:5432/test',
  JWT_SECRET: 'test_jwt_secret_that_is_at_least_32_characters_long',
  ALLOW_REGISTRATION: 'true',
});

let app: FastifyInstance;
let store: InMemoryStore;

beforeEach(() => {
  const mem = createInMemoryDb();
  store = mem.store;
  app = buildApp({ config: testConfig, db: mem.db });
});

afterEach(async () => {
  await app.close();
});

describe('Authentication flow', () => {
  it('registers a user, hashes password with argon2, and returns a JWT', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/register',
      payload: { email: 'Alice@Example.com', name: 'Alice', password: 'StrongPassword123!' },
    });

    expect(res.statusCode).toBe(201);
    const body = res.json();
    expect(body.accessToken).toBeTypeOf('string');
    expect(body.user).toMatchObject({ email: 'alice@example.com', name: 'Alice' });
    expect(body.user.passwordHash).toBeUndefined();

    expect(store.users[0]?.passwordHash).toMatch(/^\$argon2/);
    expect(store.auditLogs.some((l) => l.action === 'user.registered')).toBe(true);
  });

  it('rejects duplicate email registration with 409', async () => {
    await app.inject({
      method: 'POST',
      url: '/api/v1/auth/register',
      payload: { email: 'dup@example.com', name: 'First', password: 'StrongPassword123!' },
    });

    const dup = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/register',
      payload: { email: 'dup@example.com', name: 'Second', password: 'StrongPassword123!' },
    });

    expect(dup.statusCode).toBe(409);
    expect(dup.json().error.code).toBe('CONFLICT');
  });

  it('logs in with valid credentials and rejects invalid credentials uniformly', async () => {
    await app.inject({
      method: 'POST',
      url: '/api/v1/auth/register',
      payload: { email: 'bob@example.com', name: 'Bob', password: 'CorrectPassword123!' },
    });

    const okRes = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { email: 'bob@example.com', password: 'CorrectPassword123!' },
    });
    expect(okRes.statusCode).toBe(200);
    expect(okRes.json().accessToken).toBeTypeOf('string');
    expect(okRes.json().user.passwordHash).toBeUndefined();

    const wrongPw = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { email: 'bob@example.com', password: 'WrongPassword!' },
    });
    const unknownUser = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { email: 'nobody@example.com', password: 'WrongPassword!' },
    });

    expect(wrongPw.statusCode).toBe(401);
    expect(unknownUser.statusCode).toBe(401);
    expect(wrongPw.json().error.message).toBe(unknownUser.json().error.message);
  });

  it('protects routes without a valid JWT and invalidates token on logout', async () => {
    const unauth = await app.inject({ method: 'GET', url: '/api/v1/auth/me' });
    expect(unauth.statusCode).toBe(401);

    const reg = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/register',
      payload: { email: 'carol@example.com', name: 'Carol', password: 'StrongPassword123!' },
    });
    const token = reg.json().accessToken as string;

    const me = await app.inject({
      method: 'GET',
      url: '/api/v1/auth/me',
      headers: { authorization: `Bearer ${token}` },
    });
    expect(me.statusCode).toBe(200);
    expect(me.json().user.email).toBe('carol@example.com');

    const logout = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/logout',
      headers: { authorization: `Bearer ${token}` },
    });
    expect(logout.statusCode).toBe(200);
    expect(store.revokedTokens).toHaveLength(1);
    expect(store.auditLogs.some((l) => l.action === 'user.logged_out')).toBe(true);

    const afterLogout = await app.inject({
      method: 'GET',
      url: '/api/v1/auth/me',
      headers: { authorization: `Bearer ${token}` },
    });
    expect(afterLogout.statusCode).toBe(401);
  });

  it('rejects registration with 403 FORBIDDEN when ALLOW_REGISTRATION is false (default)', async () => {
    await app.close();
    const lockedConfig = loadConfig({
      NODE_ENV: 'test',
      DATABASE_URL: 'postgresql://test:test@localhost:5432/test',
      JWT_SECRET: 'test_jwt_secret_that_is_at_least_32_characters_long',
    });
    expect(lockedConfig.ALLOW_REGISTRATION).toBe(false);

    const mem = createInMemoryDb();
    app = buildApp({ config: lockedConfig, db: mem.db });

    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/register',
      payload: { email: 'blocked@example.com', name: 'Blocked', password: 'StrongPassword123!' },
    });

    expect(res.statusCode).toBe(403);
    expect(res.json().error.code).toBe('FORBIDDEN');
    expect(mem.store.users).toHaveLength(0);
  });

  it('deletes only expired revoked_tokens rows during cleanup', async () => {
    const mem = createInMemoryDb();
    const now = new Date('2026-12-12T12:00:00.000Z');

    await mem.db.revokedToken.upsert({
      where: { jti: 'expired-jti' },
      update: {},
      create: {
        jti: 'expired-jti',
        userId: 'user-1',
        expiresAt: new Date('2026-12-12T11:59:59.000Z'),
      },
    });
    await mem.db.revokedToken.upsert({
      where: { jti: 'active-jti' },
      update: {},
      create: {
        jti: 'active-jti',
        userId: 'user-1',
        expiresAt: new Date('2026-12-12T12:30:00.000Z'),
      },
    });

    const result = await cleanupExpiredRevokedTokens(mem.db, now);
    expect(result).toEqual({ deletedCount: 1 });
    expect(mem.store.revokedTokens.map((t) => t.jti)).toEqual(['active-jti']);
  });
});
