import crypto from 'node:crypto';
import { Prisma, type ApiKeyType } from '@prisma/client';
import type { Db } from '../../src/db.js';

interface UserRow {
  id: string;
  email: string;
  name: string;
  passwordHash: string;
  createdAt: Date;
  updatedAt: Date;
}

interface RevokedTokenRow {
  id: string;
  jti: string;
  userId: string;
  expiresAt: Date;
  revokedAt: Date;
}

interface ProjectRow {
  id: string;
  ownerId: string;
  name: string;
  description: string;
  createdAt: Date;
  updatedAt: Date;
}

interface EnvironmentRow {
  id: string;
  projectId: string;
  key: string;
  name: string;
  createdAt: Date;
  updatedAt: Date;
}

interface ApiKeyRow {
  id: string;
  environmentId: string;
  name: string;
  keyPrefix: string;
  keyHash: string;
  type: ApiKeyType;
  createdAt: Date;
  revokedAt: Date | null;
  lastUsedAt: Date | null;
}

export interface AuditLogRow {
  id: string;
  actor: string;
  action: string;
  entityType: string;
  entityId: string;
  before: unknown;
  after: unknown;
  createdAt: Date;
}

function projectFields<T extends Record<string, unknown>>(
  row: T,
  select?: Record<string, unknown>,
): Record<string, unknown> {
  if (!select) return { ...row };
  const out: Record<string, unknown> = {};
  for (const [key, enabled] of Object.entries(select)) {
    if (enabled === true && key in row) {
      out[key] = row[key];
    }
  }
  return out;
}

function uniqueConstraintError(): Prisma.PrismaClientKnownRequestError {
  return new Prisma.PrismaClientKnownRequestError('Unique constraint failed', {
    code: 'P2002',
    clientVersion: '5.22.0',
  });
}

export interface InMemoryStore {
  users: UserRow[];
  revokedTokens: RevokedTokenRow[];
  projects: ProjectRow[];
  environments: EnvironmentRow[];
  apiKeys: ApiKeyRow[];
  auditLogs: AuditLogRow[];
}

export function createInMemoryDb(): { db: Db; store: InMemoryStore } {
  const store: InMemoryStore = {
    users: [],
    revokedTokens: [],
    projects: [],
    environments: [],
    apiKeys: [],
    auditLogs: [],
  };

  const client = {
    $queryRaw: async () => [{ '?column?': 1 }],
    $disconnect: async () => undefined,
    $transaction: async <T>(fn: (tx: Db) => Promise<T>): Promise<T> => {
      return fn(client as unknown as Db);
    },

    user: {
      findUnique: async (args: {
        where: { id?: string; email?: string };
        select?: Record<string, unknown>;
      }) => {
        const found = store.users.find((u) =>
          args.where.id ? u.id === args.where.id : u.email === args.where.email,
        );
        return found ? projectFields({ ...found }, args.select) : null;
      },
      create: async (args: {
        data: { email: string; name: string; passwordHash: string };
        select?: Record<string, unknown>;
      }) => {
        if (store.users.some((u) => u.email === args.data.email)) {
          throw uniqueConstraintError();
        }
        const now = new Date();
        const row: UserRow = {
          id: crypto.randomUUID(),
          email: args.data.email,
          name: args.data.name,
          passwordHash: args.data.passwordHash,
          createdAt: now,
          updatedAt: now,
        };
        store.users.push(row);
        return projectFields({ ...row }, args.select);
      },
    },

    revokedToken: {
      findUnique: async (args: { where: { jti: string }; select?: Record<string, unknown> }) => {
        const found = store.revokedTokens.find((t) => t.jti === args.where.jti);
        return found ? projectFields({ ...found }, args.select) : null;
      },
      upsert: async (args: {
        where: { jti: string };
        create: { jti: string; userId: string; expiresAt: Date };
      }) => {
        const existing = store.revokedTokens.find((t) => t.jti === args.where.jti);
        if (existing) return existing;
        const row: RevokedTokenRow = {
          id: crypto.randomUUID(),
          jti: args.create.jti,
          userId: args.create.userId,
          expiresAt: args.create.expiresAt,
          revokedAt: new Date(),
        };
        store.revokedTokens.push(row);
        return row;
      },
      deleteMany: async (args: { where?: { expiresAt?: { lt?: Date } } }) => {
        const cutoff = args.where?.expiresAt?.lt;
        if (!cutoff) {
          const count = store.revokedTokens.length;
          store.revokedTokens = [];
          return { count };
        }
        const before = store.revokedTokens.length;
        store.revokedTokens = store.revokedTokens.filter((t) => !(t.expiresAt < cutoff));
        return { count: before - store.revokedTokens.length };
      },
    },

    project: {
      create: async (args: {
        data: { ownerId: string; name: string; description?: string };
        select?: Record<string, unknown>;
      }) => {
        const now = new Date();
        const row: ProjectRow = {
          id: crypto.randomUUID(),
          ownerId: args.data.ownerId,
          name: args.data.name,
          description: args.data.description ?? '',
          createdAt: now,
          updatedAt: now,
        };
        store.projects.push(row);
        return projectFields({ ...row }, args.select);
      },
      findMany: async (args: {
        where?: { ownerId?: string };
        select?: Record<string, unknown>;
      }) => {
        const rows = store.projects
          .filter((p) => (args.where?.ownerId ? p.ownerId === args.where.ownerId : true))
          .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
        return rows.map((r) => projectFields({ ...r }, args.select));
      },
      findUnique: async (args: { where: { id: string }; select?: Record<string, unknown> }) => {
        const found = store.projects.find((p) => p.id === args.where.id);
        if (!found) return null;
        const out = projectFields({ ...found }, args.select);
        if (args.select && 'environments' in args.select && args.select.environments) {
          const envSelect =
            typeof args.select.environments === 'object' &&
            args.select.environments !== null &&
            'select' in args.select.environments
              ? (args.select.environments.select as Record<string, unknown>)
              : undefined;
          out.environments = store.environments
            .filter((e) => e.projectId === found.id)
            .map((e) => projectFields({ ...e }, envSelect));
        }
        return out;
      },
      update: async (args: {
        where: { id: string };
        data: { name?: string; description?: string };
        select?: Record<string, unknown>;
      }) => {
        const found = store.projects.find((p) => p.id === args.where.id);
        if (!found) throw new Error('Project not found');
        if (args.data.name !== undefined) found.name = args.data.name;
        if (args.data.description !== undefined) found.description = args.data.description;
        found.updatedAt = new Date();
        return projectFields({ ...found }, args.select);
      },
      delete: async (args: { where: { id: string } }) => {
        const idx = store.projects.findIndex((p) => p.id === args.where.id);
        if (idx === -1) throw new Error('Project not found');
        store.projects.splice(idx, 1);
        const removedEnvIds = new Set(
          store.environments.filter((e) => e.projectId === args.where.id).map((e) => e.id),
        );
        store.environments = store.environments.filter((e) => e.projectId !== args.where.id);
        store.apiKeys = store.apiKeys.filter((k) => !removedEnvIds.has(k.environmentId));
      },
    },

    environment: {
      create: async (args: {
        data: { projectId: string; key: string; name?: string };
        select?: Record<string, unknown>;
      }) => {
        if (
          store.environments.some(
            (e) => e.projectId === args.data.projectId && e.key === args.data.key,
          )
        ) {
          throw uniqueConstraintError();
        }
        const now = new Date();
        const row: EnvironmentRow = {
          id: crypto.randomUUID(),
          projectId: args.data.projectId,
          key: args.data.key,
          name: args.data.name ?? '',
          createdAt: now,
          updatedAt: now,
        };
        store.environments.push(row);
        return projectFields({ ...row }, args.select);
      },
      findMany: async (args: {
        where: { projectId: string };
        select?: Record<string, unknown>;
      }) => {
        return store.environments
          .filter((e) => e.projectId === args.where.projectId)
          .map((e) => projectFields({ ...e }, args.select));
      },
      findUnique: async (args: {
        where: { id?: string; projectId_key?: { projectId: string; key: string } };
        select?: Record<string, unknown>;
      }) => {
        const found = args.where.id
          ? store.environments.find((e) => e.id === args.where.id)
          : store.environments.find(
              (e) =>
                e.projectId === args.where.projectId_key?.projectId &&
                e.key === args.where.projectId_key?.key,
            );
        return found ? projectFields({ ...found }, args.select) : null;
      },
      update: async (args: {
        where: { id: string };
        data: { key?: string; name?: string };
        select?: Record<string, unknown>;
      }) => {
        const found = store.environments.find((e) => e.id === args.where.id);
        if (!found) throw new Error('Environment not found');
        if (args.data.key !== undefined) found.key = args.data.key;
        if (args.data.name !== undefined) found.name = args.data.name;
        found.updatedAt = new Date();
        return projectFields({ ...found }, args.select);
      },
      delete: async (args: { where: { id: string } }) => {
        const idx = store.environments.findIndex((e) => e.id === args.where.id);
        if (idx === -1) throw new Error('Environment not found');
        store.environments.splice(idx, 1);
        store.apiKeys = store.apiKeys.filter((k) => k.environmentId !== args.where.id);
      },
    },

    apiKey: {
      create: async (args: {
        data: {
          environmentId: string;
          name: string;
          keyPrefix: string;
          keyHash: string;
          type: ApiKeyType;
        };
        select?: Record<string, unknown>;
      }) => {
        const row: ApiKeyRow = {
          id: crypto.randomUUID(),
          environmentId: args.data.environmentId,
          name: args.data.name,
          keyPrefix: args.data.keyPrefix,
          keyHash: args.data.keyHash,
          type: args.data.type,
          createdAt: new Date(),
          revokedAt: null,
          lastUsedAt: null,
        };
        store.apiKeys.push(row);
        return projectFields({ ...row }, args.select);
      },
      findMany: async (args: {
        where: { environmentId: string };
        select?: Record<string, unknown>;
      }) => {
        return store.apiKeys
          .filter((k) => k.environmentId === args.where.environmentId)
          .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
          .map((k) => projectFields({ ...k }, args.select));
      },
      findUnique: async (args: {
        where: { id?: string; keyHash?: string };
        select?: Record<string, unknown>;
      }) => {
        const found = args.where.id
          ? store.apiKeys.find((k) => k.id === args.where.id)
          : store.apiKeys.find((k) => k.keyHash === args.where.keyHash);
        if (!found) return null;
        const out = projectFields({ ...found }, args.select);
        if (args.select && 'environment' in args.select && args.select.environment) {
          const env = store.environments.find((e) => e.id === found.environmentId);
          if (env) {
            const envSelect =
              typeof args.select.environment === 'object' &&
              args.select.environment !== null &&
              'select' in args.select.environment
                ? (args.select.environment.select as Record<string, unknown>)
                : undefined;
            out.environment = projectFields({ ...env }, envSelect);
          }
        }
        return out;
      },
      update: async (args: {
        where: { id: string };
        data: { revokedAt?: Date; lastUsedAt?: Date };
        select?: Record<string, unknown>;
      }) => {
        const found = store.apiKeys.find((k) => k.id === args.where.id);
        if (!found) throw new Error('API key not found');
        if (args.data.revokedAt !== undefined) found.revokedAt = args.data.revokedAt;
        if (args.data.lastUsedAt !== undefined) found.lastUsedAt = args.data.lastUsedAt;
        return projectFields({ ...found }, args.select);
      },
    },

    auditLog: {
      create: async (args: {
        data: {
          actor: string;
          action: string;
          entityType: string;
          entityId: string;
          projectId?: string | null;
          flagId?: string | null;
          before?: unknown;
          after?: unknown;
        };
      }) => {
        const row: AuditLogRow = {
          id: crypto.randomUUID(),
          actor: args.data.actor,
          action: args.data.action,
          entityType: args.data.entityType,
          entityId: args.data.entityId,
          before: args.data.before ?? null,
          after: args.data.after ?? null,
          createdAt: new Date(),
        };
        store.auditLogs.push(row);
        return row;
      },
    },

    flag: {
      findMany: async () => [],
    },

    flagState: {
      createMany: async () => ({ count: 0 }),
    },
  };

  return { db: client as unknown as Db, store };
}
