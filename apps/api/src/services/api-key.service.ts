import type { ApiKeyType } from '@prisma/client';
import { apiKeyCache } from '../cache/api-key-cache.js';
import type { Db } from '../db.js';
import type { CreateApiKeyInput } from '../schemas/api-key.schema.js';
import { generateApiKeyMaterial, hashApiKey } from '../utils/crypto.js';
import { conflict, forbidden, notFound, unauthorized } from '../utils/errors.js';
import { recordAuditLog } from './audit.service.js';
import { assertEnvironmentAccess } from './environment.service.js';

export interface SafeApiKeyDto {
  id: string;
  environmentId: string;
  name: string;
  keyPrefix: string;
  type: ApiKeyType;
  createdAt: Date;
  revokedAt: Date | null;
  lastUsedAt: Date | null;
}

export interface VerifiedApiKeyContext {
  apiKeyId: string;
  environmentId: string;
  environmentKey: string;
  projectId: string;
  type: ApiKeyType;
}

// Explicit projection guarantees keyHash is never selected or returned.
const API_KEY_SAFE_SELECT = {
  id: true,
  environmentId: true,
  name: true,
  keyPrefix: true,
  type: true,
  createdAt: true,
  revokedAt: true,
  lastUsedAt: true,
} as const;

export async function createApiKey(
  db: Db,
  userId: string,
  projectId: string,
  environmentId: string,
  input: CreateApiKeyInput,
): Promise<{ apiKey: SafeApiKeyDto; rawKey: string }> {
  const { rawKey, keyPrefix, keyHash } = generateApiKeyMaterial(input.type);

  const apiKey = await db.$transaction(async (tx) => {
    await assertEnvironmentAccess(tx, userId, projectId, environmentId);

    const created = await tx.apiKey.create({
      data: {
        environmentId,
        name: input.name,
        keyPrefix,
        keyHash,
        type: input.type,
      },
      select: API_KEY_SAFE_SELECT,
    });

    await recordAuditLog(tx, {
      actor: userId,
      action: 'api_key.created',
      entityType: 'api_key',
      entityId: created.id,
      projectId,
      after: {
        id: created.id,
        environmentId: created.environmentId,
        name: created.name,
        keyPrefix: created.keyPrefix,
        type: created.type,
      },
    });

    return created;
  });

  return { apiKey, rawKey };
}

export async function listApiKeys(
  db: Db,
  userId: string,
  projectId: string,
  environmentId: string,
): Promise<SafeApiKeyDto[]> {
  await assertEnvironmentAccess(db, userId, projectId, environmentId);

  return db.apiKey.findMany({
    where: { environmentId },
    select: API_KEY_SAFE_SELECT,
    orderBy: { createdAt: 'desc' },
  });
}

export async function revokeApiKey(
  db: Db,
  userId: string,
  projectId: string,
  environmentId: string,
  keyId: string,
): Promise<SafeApiKeyDto> {
  const result = await db.$transaction(async (tx) => {
    await assertEnvironmentAccess(tx, userId, projectId, environmentId);

    const existing = await tx.apiKey.findUnique({
      where: { id: keyId },
      select: API_KEY_SAFE_SELECT,
    });

    if (!existing || existing.environmentId !== environmentId) {
      throw notFound('API key not found');
    }

    if (existing.revokedAt) {
      throw conflict('API key is already revoked');
    }

    const revoked = await tx.apiKey.update({
      where: { id: keyId },
      data: { revokedAt: new Date() },
      select: API_KEY_SAFE_SELECT,
    });

    await recordAuditLog(tx, {
      actor: userId,
      action: 'api_key.revoked',
      entityType: 'api_key',
      entityId: revoked.id,
      projectId,
      before: { revokedAt: null },
      after: { revokedAt: revoked.revokedAt },
    });

    return revoked;
  });

  // Make revocation take effect immediately instead of waiting for the cache TTL.
  apiKeyCache.invalidateKey(keyId);
  return result;
}

async function resolveActiveApiKey(db: Db, rawKey: string) {
  if (!rawKey.trim()) {
    throw unauthorized('API key is required');
  }

  const keyHash = hashApiKey(rawKey.trim());
  const record = await db.apiKey.findUnique({
    where: { keyHash },
    select: {
      id: true,
      environmentId: true,
      type: true,
      revokedAt: true,
      environment: {
        select: {
          key: true,
          projectId: true,
        },
      },
    },
  });

  if (!record || record.revokedAt !== null) {
    throw unauthorized('Invalid or revoked API key');
  }

  return record;
}

function touchApiKeyLastUsed(db: Db, apiKeyId: string): void {
  if (!apiKeyCache.shouldTouch(apiKeyId)) return;
  void db.apiKey
    .update({
      where: { id: apiKeyId },
      data: { lastUsedAt: new Date() },
    })
    .catch(() => undefined);
}

function buildVerifiedContext(
  record: Awaited<ReturnType<typeof resolveActiveApiKey>>,
): VerifiedApiKeyContext {
  return {
    apiKeyId: record.id,
    environmentId: record.environmentId,
    environmentKey: record.environment.key,
    projectId: record.environment.projectId,
    type: record.type,
  };
}

export async function verifyApiKey(
  db: Db,
  rawKey: string,
  requiredScope?: ApiKeyType,
): Promise<VerifiedApiKeyContext> {
  const record = await resolveActiveApiKey(db, rawKey);

  if (requiredScope && record.type !== requiredScope) {
    throw forbidden(`API key scope "${requiredScope}" is required`);
  }

  touchApiKeyLastUsed(db, record.id);
  return buildVerifiedContext(record);
}

/**
 * Verify an API key for SDK endpoints, rejecting revoked keys (401) and admin-scoped keys (403).
 * Successful lookups are served from an in-memory cache (see ApiKeyCache) so the hot path
 * does not hit the database on every request.
 */
export async function verifySdkApiKey(db: Db, rawKey: string): Promise<VerifiedApiKeyContext> {
  const trimmed = rawKey.trim();
  const keyHash = trimmed ? hashApiKey(trimmed) : null;

  let context = keyHash ? apiKeyCache.get(keyHash) : undefined;
  if (!context) {
    const epoch = apiKeyCache.epoch;
    const record = await resolveActiveApiKey(db, rawKey);
    context = buildVerifiedContext(record);
    if (keyHash) apiKeyCache.set(keyHash, context, epoch);
  }

  if (context.type === 'admin') {
    throw forbidden('Admin API keys cannot be used for SDK requests');
  }

  touchApiKeyLastUsed(db, context.apiKeyId);
  return context;
}
