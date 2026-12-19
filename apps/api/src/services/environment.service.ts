import { apiKeyCache } from '../cache/api-key-cache.js';
import type { Db, DbClient } from '../db.js';
import { eventBus as defaultEventBus, type TypedEventBus } from '../realtime/event-bus.js';
import type {
  CreateEnvironmentInput,
  UpdateEnvironmentInput,
} from '../schemas/environment.schema.js';
import { conflict, notFound } from '../utils/errors.js';
import { recordAuditLog } from './audit.service.js';
import { assertProjectOwnership } from './project.service.js';

export interface EnvironmentDto {
  id: string;
  projectId: string;
  key: string;
  name: string;
  createdAt: Date;
  updatedAt: Date;
}

const DEFAULT_ENVIRONMENT_NAMES: Record<string, string> = {
  development: 'Development',
  staging: 'Staging',
  production: 'Production',
};

const ENVIRONMENT_SELECT = {
  id: true,
  projectId: true,
  key: true,
  name: true,
  createdAt: true,
  updatedAt: true,
} as const;

function resolveEnvironmentName(key: string, explicitName?: string): string {
  if (explicitName) return explicitName;
  return DEFAULT_ENVIRONMENT_NAMES[key] ?? key;
}

export async function assertEnvironmentAccess(
  db: DbClient,
  userId: string,
  projectId: string,
  environmentId: string,
): Promise<EnvironmentDto> {
  await assertProjectOwnership(db, userId, projectId);

  const environment = await db.environment.findUnique({
    where: { id: environmentId },
    select: ENVIRONMENT_SELECT,
  });

  // Return 404 even if the UUID belongs to another project to prevent IDOR enumeration.
  if (!environment || environment.projectId !== projectId) {
    throw notFound('Environment not found');
  }

  return environment;
}

export async function createEnvironment(
  db: Db,
  userId: string,
  projectId: string,
  input: CreateEnvironmentInput,
  bus: TypedEventBus = defaultEventBus,
): Promise<EnvironmentDto> {
  const created = await db.$transaction(async (tx) => {
    await assertProjectOwnership(tx, userId, projectId);

    const existing = await tx.environment.findUnique({
      where: { projectId_key: { projectId, key: input.key } },
      select: { id: true },
    });
    if (existing) {
      throw conflict(`Environment "${input.key}" already exists in this project`);
    }

    const env = await tx.environment.create({
      data: {
        projectId,
        key: input.key,
        name: resolveEnvironmentName(input.key, input.name),
      },
      select: ENVIRONMENT_SELECT,
    });

    const activeFlags = await tx.flag.findMany({
      where: { projectId, archived: false },
      select: { id: true },
    });

    if (activeFlags.length > 0) {
      await tx.flagState.createMany({
        data: activeFlags.map((flag) => ({
          flagId: flag.id,
          environmentId: env.id,
          enabled: false,
          rolloutPercentage: 0,
          version: 1,
        })),
      });
    }

    await recordAuditLog(tx, {
      actor: userId,
      action: 'environment.created',
      entityType: 'environment',
      entityId: env.id,
      projectId,
      after: { id: env.id, projectId: env.projectId, key: env.key, name: env.name },
    });

    return env;
  });

  bus.emit('environment.created', { environmentId: created.id, projectId });
  return created;
}

export async function listEnvironments(
  db: Db,
  userId: string,
  projectId: string,
): Promise<EnvironmentDto[]> {
  await assertProjectOwnership(db, userId, projectId);

  return db.environment.findMany({
    where: { projectId },
    select: ENVIRONMENT_SELECT,
    orderBy: { createdAt: 'asc' },
  });
}

export async function updateEnvironment(
  db: Db,
  userId: string,
  projectId: string,
  environmentId: string,
  input: UpdateEnvironmentInput,
): Promise<EnvironmentDto> {
  return db.$transaction(async (tx) => {
    const existing = await assertEnvironmentAccess(tx, userId, projectId, environmentId);

    if (input.key && input.key !== existing.key) {
      const duplicate = await tx.environment.findUnique({
        where: { projectId_key: { projectId, key: input.key } },
        select: { id: true },
      });
      if (duplicate) {
        throw conflict(`Environment "${input.key}" already exists in this project`);
      }
    }

    const updated = await tx.environment.update({
      where: { id: environmentId },
      data: {
        ...(input.key !== undefined ? { key: input.key } : {}),
        ...(input.name !== undefined ? { name: input.name } : {}),
      },
      select: ENVIRONMENT_SELECT,
    });

    await recordAuditLog(tx, {
      actor: userId,
      action: 'environment.updated',
      entityType: 'environment',
      entityId: environmentId,
      projectId,
      before: { key: existing.key, name: existing.name },
      after: { key: updated.key, name: updated.name },
    });

    return updated;
  });
}

export async function deleteEnvironment(
  db: Db,
  userId: string,
  projectId: string,
  environmentId: string,
  bus: TypedEventBus = defaultEventBus,
): Promise<void> {
  await db.$transaction(async (tx) => {
    const existing = await assertEnvironmentAccess(tx, userId, projectId, environmentId);

    await tx.environment.delete({ where: { id: environmentId } });

    await recordAuditLog(tx, {
      actor: userId,
      action: 'environment.deleted',
      entityType: 'environment',
      entityId: environmentId,
      projectId,
      before: {
        id: existing.id,
        projectId: existing.projectId,
        key: existing.key,
        name: existing.name,
      },
      after: null,
    });
  });

  apiKeyCache.clear(); // deleted environments take their API keys with them
  bus.emit('environment.deleted', { environmentId, projectId });
}
