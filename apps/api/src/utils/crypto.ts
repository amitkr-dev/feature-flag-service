import crypto from 'node:crypto';
import argon2 from 'argon2';
import type { ApiKeyType } from '@prisma/client';

const API_KEY_PREFIX_MAP: Record<ApiKeyType, string> = {
  admin: 'ffs_adm_',
  server: 'ffs_srv_',
  client: 'ffs_cli_',
};

export async function hashPassword(password: string): Promise<string> {
  return argon2.hash(password);
}

export async function verifyPassword(hash: string, password: string): Promise<boolean> {
  return argon2.verify(hash, password);
}

export function hashApiKey(rawKey: string): string {
  return crypto.createHash('sha256').update(rawKey).digest('hex');
}

export function generateApiKeyMaterial(type: ApiKeyType): {
  rawKey: string;
  keyPrefix: string;
  keyHash: string;
} {
  const token = crypto.randomBytes(24).toString('base64url');
  const rawKey = `${API_KEY_PREFIX_MAP[type]}${token}`;
  return {
    rawKey,
    keyPrefix: rawKey.slice(0, 12),
    keyHash: hashApiKey(rawKey),
  };
}
