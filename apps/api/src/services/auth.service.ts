import crypto from 'node:crypto';
import type { Db } from '../db.js';
import type { JwtPayload } from '../plugins/auth.js';
import type { LoginInput, RegisterInput } from '../schemas/auth.schema.js';
import { hashPassword, verifyPassword } from '../utils/crypto.js';
import { conflict, notFound, unauthorized } from '../utils/errors.js';
import { recordAuditLog } from './audit.service.js';

export interface SafeUser {
  id: string;
  email: string;
  name: string;
  createdAt: Date;
  updatedAt: Date;
}

export type SignJwtFn = (payload: JwtPayload) => string;

const USER_SAFE_SELECT = {
  id: true,
  email: true,
  name: true,
  createdAt: true,
  updatedAt: true,
} as const;

export async function registerUser(
  db: Db,
  signJwt: SignJwtFn,
  input: RegisterInput,
): Promise<{ user: SafeUser; accessToken: string }> {
  const existing = await db.user.findUnique({
    where: { email: input.email },
    select: { id: true },
  });
  if (existing) {
    throw conflict('An account with this email already exists');
  }

  const passwordHash = await hashPassword(input.password);

  const user = await db.$transaction(async (tx) => {
    const created = await tx.user.create({
      data: {
        email: input.email,
        name: input.name,
        passwordHash,
      },
      select: USER_SAFE_SELECT,
    });

    await recordAuditLog(tx, {
      actor: created.id,
      action: 'user.registered',
      entityType: 'user',
      entityId: created.id,
      after: { id: created.id, email: created.email, name: created.name },
    });

    return created;
  });

  const accessToken = signJwt({
    sub: user.id,
    email: user.email,
    jti: crypto.randomUUID(),
  });

  return { user, accessToken };
}

export async function loginUser(
  db: Db,
  signJwt: SignJwtFn,
  input: LoginInput,
): Promise<{ user: SafeUser; accessToken: string }> {
  const userWithHash = await db.user.findUnique({
    where: { email: input.email },
    select: {
      ...USER_SAFE_SELECT,
      passwordHash: true,
    },
  });

  // Always return the same error message to prevent account enumeration.
  if (!userWithHash) {
    throw unauthorized('Invalid email or password');
  }

  const valid = await verifyPassword(userWithHash.passwordHash, input.password);
  if (!valid) {
    throw unauthorized('Invalid email or password');
  }

  const user: SafeUser = {
    id: userWithHash.id,
    email: userWithHash.email,
    name: userWithHash.name,
    createdAt: userWithHash.createdAt,
    updatedAt: userWithHash.updatedAt,
  };

  const accessToken = signJwt({
    sub: user.id,
    email: user.email,
    jti: crypto.randomUUID(),
  });

  return { user, accessToken };
}

export async function logoutUser(
  db: Db,
  token: { sub: string; jti: string; exp?: number },
): Promise<void> {
  const expiresAt = token.exp ? new Date(token.exp * 1000) : new Date(Date.now() + 3600 * 1000);

  await db.$transaction(async (tx) => {
    await tx.revokedToken.upsert({
      where: { jti: token.jti },
      update: {},
      create: {
        jti: token.jti,
        userId: token.sub,
        expiresAt,
      },
    });

    await recordAuditLog(tx, {
      actor: token.sub,
      action: 'user.logged_out',
      entityType: 'user',
      entityId: token.sub,
      after: { jti: token.jti },
    });
  });
}

export async function getUserProfile(db: Db, userId: string): Promise<SafeUser> {
  const user = await db.user.findUnique({
    where: { id: userId },
    select: USER_SAFE_SELECT,
  });
  if (!user) {
    throw notFound('User not found');
  }
  return user;
}

export async function cleanupExpiredRevokedTokens(
  db: Db,
  now: Date = new Date(),
): Promise<{ deletedCount: number }> {
  const result = await db.revokedToken.deleteMany({
    where: {
      expiresAt: { lt: now },
    },
  });
  return { deletedCount: result.count };
}
