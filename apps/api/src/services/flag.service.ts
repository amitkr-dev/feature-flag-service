import { Prisma } from '@prisma/client';
import type { Db, DbClient } from '../db.js';
import type { FlagConfigChangedEvent, TypedEventBus } from '../realtime/event-bus.js';
import type {
  CreateFlagInput,
  ListFlagsQuery,
  ToggleFlagStateInput,
  UpdateFlagInput,
  UpdateFlagStateInput,
} from '../schemas/flag.schema.js';
import { badRequest, conflict, forbidden, notFound } from '../utils/errors.js';
import { recordAuditLog } from './audit.service.js';
import { assertProjectOwnership } from './project.service.js';

function toInputJson(value: unknown): Prisma.InputJsonValue {
  if (value === null) {
    return Prisma.JsonNull as unknown as Prisma.InputJsonValue;
  }
  return value as Prisma.InputJsonValue;
}

function toNullableInputJson(
  value: unknown,
): Prisma.InputJsonValue | Prisma.NullableJsonNullValueInput | undefined {
  if (value === undefined) return undefined;
  if (value === null) return Prisma.JsonNull;
  return value as Prisma.InputJsonValue;
}

function emitChangedEvents(bus: TypedEventBus, events: FlagConfigChangedEvent[]) {
  for (const event of events) {
    bus.emit('flag.changed', event);
  }
}

async function assertFlagOwnership(db: DbClient, userId: string, flagId: string) {
  const flag = await db.flag.findUnique({
    where: { id: flagId },
    include: {
      project: { select: { ownerId: true } },
      variants: { orderBy: { key: 'asc' } },
    },
  });

  if (!flag) {
    throw notFound('Flag not found');
  }

  if (flag.project.ownerId !== userId) {
    throw forbidden('You do not have access to this flag');
  }

  return flag;
}

async function assertFlagEnvironment(db: DbClient, userId: string, flagId: string, envId: string) {
  const flag = await assertFlagOwnership(db, userId, flagId);

  const environment = await db.environment.findUnique({
    where: { id: envId },
    select: { id: true, projectId: true, key: true, name: true },
  });

  if (!environment || environment.projectId !== flag.projectId) {
    throw notFound('Environment not found');
  }

  const state = await db.flagState.findUnique({
    where: { flagId_environmentId: { flagId, environmentId: envId } },
    include: {
      rules: { orderBy: { priority: 'asc' } },
    },
  });

  if (!state) {
    throw notFound('Flag state not found for this environment');
  }

  return { flag, environment, state };
}

export async function listFlags(db: Db, userId: string, projectId: string, query: ListFlagsQuery) {
  await assertProjectOwnership(db, userId, projectId);

  const where: Prisma.FlagWhereInput = {
    projectId,
    ...(query.archived === 'all' ? {} : { archived: query.archived === 'true' }),
    ...(query.search
      ? {
          OR: [
            { key: { contains: query.search, mode: 'insensitive' } },
            { name: { contains: query.search, mode: 'insensitive' } },
          ],
        }
      : {}),
  };

  const skip = (query.page - 1) * query.pageSize;

  const [flags, total] = await Promise.all([
    db.flag.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      skip,
      take: query.pageSize,
      include: {
        variants: { orderBy: { key: 'asc' } },
        states: {
          include: {
            environment: { select: { id: true, key: true, name: true } },
          },
          orderBy: { environment: { createdAt: 'asc' } },
        },
      },
    }),
    db.flag.count({ where }),
  ]);

  return {
    flags,
    pagination: {
      page: query.page,
      pageSize: query.pageSize,
      total,
      totalPages: Math.ceil(total / query.pageSize),
    },
  };
}

export async function createFlag(
  db: Db,
  bus: TypedEventBus,
  userId: string,
  projectId: string,
  input: CreateFlagInput,
) {
  const { flag, events } = await db.$transaction(async (tx) => {
    await assertProjectOwnership(tx, userId, projectId);

    const duplicate = await tx.flag.findUnique({
      where: { projectId_key: { projectId, key: input.key } },
      select: { id: true },
    });
    if (duplicate) {
      throw conflict(`Flag "${input.key}" already exists in this project`);
    }

    const environments = await tx.environment.findMany({
      where: { projectId },
      select: { id: true },
      orderBy: { createdAt: 'asc' },
    });

    const created = await tx.flag.create({
      data: {
        projectId,
        key: input.key,
        name: input.name,
        description: input.description,
        type: input.type,
        defaultValue: toInputJson(input.defaultValue),
        offVariantKey: input.offVariantKey ?? null,
        ...(input.variants
          ? {
              variants: {
                create: input.variants.map((v) => ({
                  key: v.key,
                  value: toInputJson(v.value),
                  weight: v.weight,
                })),
              },
            }
          : {}),
        ...(environments.length > 0
          ? {
              states: {
                create: environments.map((env) => ({
                  environmentId: env.id,
                  enabled: false,
                  rolloutPercentage: 0,
                  version: 1,
                })),
              },
            }
          : {}),
      },
      include: {
        variants: { orderBy: { key: 'asc' } },
        states: {
          include: {
            environment: { select: { id: true, key: true, name: true } },
          },
          orderBy: { environment: { createdAt: 'asc' } },
        },
      },
    });

    await recordAuditLog(tx, {
      actor: userId,
      action: 'flag.created',
      entityType: 'flag',
      entityId: created.id,
      projectId,
      flagId: created.id,
      after: {
        id: created.id,
        key: created.key,
        name: created.name,
        description: created.description,
        type: created.type,
        defaultValue: created.defaultValue,
        offVariantKey: created.offVariantKey,
        variants: created.variants,
      },
    });

    const emitted: FlagConfigChangedEvent[] = created.states.map((state) => ({
      environmentId: state.environmentId,
      flagKey: created.key,
      version: state.version,
    }));

    return { flag: created, events: emitted };
  });

  emitChangedEvents(bus, events);
  return flag;
}

export async function getFlag(db: Db, userId: string, flagId: string) {
  await assertFlagOwnership(db, userId, flagId);

  const flag = await db.flag.findUnique({
    where: { id: flagId },
    include: {
      variants: { orderBy: { key: 'asc' } },
      states: {
        include: {
          environment: { select: { id: true, key: true, name: true } },
          rules: { orderBy: { priority: 'asc' } },
        },
        orderBy: { environment: { createdAt: 'asc' } },
      },
    },
  });

  if (!flag) {
    throw notFound('Flag not found');
  }

  return flag;
}

export async function updateFlag(
  db: Db,
  bus: TypedEventBus,
  userId: string,
  flagId: string,
  input: UpdateFlagInput,
) {
  const { flag, events } = await db.$transaction(async (tx) => {
    const existing = await assertFlagOwnership(tx, userId, flagId);

    if (existing.type === 'boolean') {
      if (input.defaultValue !== undefined && typeof input.defaultValue !== 'boolean') {
        throw badRequest('Boolean flags require a boolean defaultValue');
      }
      if (input.offVariantKey !== undefined && input.offVariantKey !== null) {
        throw badRequest('Boolean flags cannot set offVariantKey');
      }
    }

    if (
      existing.type === 'variant' &&
      input.offVariantKey &&
      existing.variants.length > 0 &&
      !existing.variants.some((v) => v.key === input.offVariantKey)
    ) {
      throw badRequest(
        `offVariantKey "${input.offVariantKey}" must match one of the flag's variants`,
      );
    }

    await tx.flagState.updateMany({
      where: { flagId },
      data: { version: { increment: 1 } },
    });

    const updated = await tx.flag.update({
      where: { id: flagId },
      data: {
        ...(input.name !== undefined ? { name: input.name } : {}),
        ...(input.description !== undefined ? { description: input.description } : {}),
        ...(input.defaultValue !== undefined
          ? { defaultValue: toInputJson(input.defaultValue) }
          : {}),
        ...(input.offVariantKey !== undefined ? { offVariantKey: input.offVariantKey } : {}),
      },
      include: {
        variants: { orderBy: { key: 'asc' } },
        states: {
          include: {
            environment: { select: { id: true, key: true, name: true } },
          },
          orderBy: { environment: { createdAt: 'asc' } },
        },
      },
    });

    await recordAuditLog(tx, {
      actor: userId,
      action: 'flag.updated',
      entityType: 'flag',
      entityId: flagId,
      projectId: existing.projectId,
      flagId,
      before: {
        name: existing.name,
        description: existing.description,
        defaultValue: existing.defaultValue,
        offVariantKey: existing.offVariantKey,
      },
      after: {
        name: updated.name,
        description: updated.description,
        defaultValue: updated.defaultValue,
        offVariantKey: updated.offVariantKey,
      },
    });

    const emitted: FlagConfigChangedEvent[] = updated.states.map((state) => ({
      environmentId: state.environmentId,
      flagKey: updated.key,
      version: state.version,
    }));

    return { flag: updated, events: emitted };
  });

  emitChangedEvents(bus, events);
  return flag;
}

export async function archiveFlag(db: Db, bus: TypedEventBus, userId: string, flagId: string) {
  const { flag, events } = await db.$transaction(async (tx) => {
    const existing = await assertFlagOwnership(tx, userId, flagId);

    if (existing.archived) {
      const current = await tx.flag.findUnique({
        where: { id: flagId },
        include: {
          variants: { orderBy: { key: 'asc' } },
          states: {
            include: {
              environment: { select: { id: true, key: true, name: true } },
            },
            orderBy: { environment: { createdAt: 'asc' } },
          },
        },
      });
      if (!current) throw notFound('Flag not found');
      return { flag: current, events: [] as FlagConfigChangedEvent[] };
    }

    await tx.flagState.updateMany({
      where: { flagId },
      data: { version: { increment: 1 } },
    });

    const archived = await tx.flag.update({
      where: { id: flagId },
      data: { archived: true },
      include: {
        variants: { orderBy: { key: 'asc' } },
        states: {
          include: {
            environment: { select: { id: true, key: true, name: true } },
          },
          orderBy: { environment: { createdAt: 'asc' } },
        },
      },
    });

    await recordAuditLog(tx, {
      actor: userId,
      action: 'flag.archived',
      entityType: 'flag',
      entityId: flagId,
      projectId: existing.projectId,
      flagId,
      before: { archived: false },
      after: { archived: true },
    });

    const emitted: FlagConfigChangedEvent[] = archived.states.map((state) => ({
      environmentId: state.environmentId,
      flagKey: archived.key,
      version: state.version,
    }));

    return { flag: archived, events: emitted };
  });

  emitChangedEvents(bus, events);
  return flag;
}

export async function updateFlagEnvironmentState(
  db: Db,
  bus: TypedEventBus,
  userId: string,
  flagId: string,
  envId: string,
  input: UpdateFlagStateInput,
) {
  const { state, variants, event } = await db.$transaction(async (tx) => {
    const { flag, state: existingState } = await assertFlagEnvironment(tx, userId, flagId, envId);

    if (flag.type === 'boolean' && input.variants !== undefined) {
      throw badRequest('Boolean flags cannot define variants');
    }

    const activeVariantKeys = new Set(
      (input.variants ?? flag.variants).map((variant) => variant.key),
    );

    if (
      flag.type === 'variant' &&
      flag.offVariantKey &&
      !activeVariantKeys.has(flag.offVariantKey)
    ) {
      throw badRequest(
        `Variants must include offVariantKey "${flag.offVariantKey}" configured on this flag`,
      );
    }

    for (const [index, rule] of input.rules.entries()) {
      if (rule.serveVariant && !activeVariantKeys.has(rule.serveVariant)) {
        throw badRequest(`Rule #${index + 1} references unknown variant "${rule.serveVariant}"`);
      }
    }

    if (input.variants !== undefined) {
      await tx.variant.deleteMany({ where: { flagId } });
      await tx.variant.createMany({
        data: input.variants.map((v) => ({
          flagId,
          key: v.key,
          value: toInputJson(v.value),
          weight: v.weight,
        })),
      });
    }

    await tx.rule.deleteMany({ where: { flagStateId: existingState.id } });
    if (input.rules.length > 0) {
      await tx.rule.createMany({
        data: input.rules.map((rule, index) => ({
          flagStateId: existingState.id,
          priority: rule.priority ?? index,
          conditions: toInputJson(rule.conditions),
          serveValue: toNullableInputJson(rule.serveValue),
          serveVariant: rule.serveVariant ?? null,
          rolloutPercentage: rule.rolloutPercentage ?? null,
        })),
      });
    }

    const updatedState = await tx.flagState.update({
      where: { id: existingState.id },
      data: {
        enabled: input.enabled,
        rolloutPercentage: input.rolloutPercentage,
        version: { increment: 1 },
      },
      include: {
        environment: { select: { id: true, key: true, name: true } },
        rules: { orderBy: { priority: 'asc' } },
      },
    });

    const updatedVariants = await tx.variant.findMany({
      where: { flagId },
      orderBy: { key: 'asc' },
    });

    await recordAuditLog(tx, {
      actor: userId,
      action: 'flag_state.updated',
      entityType: 'flag_state',
      entityId: updatedState.id,
      projectId: flag.projectId,
      flagId,
      before: {
        environmentId: envId,
        enabled: existingState.enabled,
        rolloutPercentage: existingState.rolloutPercentage,
        version: existingState.version,
        rules: existingState.rules.map((r) => ({
          priority: r.priority,
          conditions: r.conditions,
          serveValue: r.serveValue,
          serveVariant: r.serveVariant,
          rolloutPercentage: r.rolloutPercentage,
        })),
        variants: flag.variants.map((v) => ({ key: v.key, value: v.value, weight: v.weight })),
      },
      after: {
        environmentId: envId,
        enabled: updatedState.enabled,
        rolloutPercentage: updatedState.rolloutPercentage,
        version: updatedState.version,
        rules: updatedState.rules.map((r) => ({
          priority: r.priority,
          conditions: r.conditions,
          serveValue: r.serveValue,
          serveVariant: r.serveVariant,
          rolloutPercentage: r.rolloutPercentage,
        })),
        variants: updatedVariants.map((v) => ({ key: v.key, value: v.value, weight: v.weight })),
      },
    });

    return {
      state: updatedState,
      variants: updatedVariants,
      event: {
        environmentId: envId,
        flagKey: flag.key,
        version: updatedState.version,
      },
    };
  });

  bus.emit('flag.changed', event);
  return { state, variants };
}

export async function toggleFlagEnvironmentState(
  db: Db,
  bus: TypedEventBus,
  userId: string,
  flagId: string,
  envId: string,
  input: ToggleFlagStateInput,
) {
  const { state, event } = await db.$transaction(async (tx) => {
    const { flag, state: existingState } = await assertFlagEnvironment(tx, userId, flagId, envId);
    const nextEnabled = input.enabled ?? !existingState.enabled;

    const updatedState = await tx.flagState.update({
      where: { id: existingState.id },
      data: {
        enabled: nextEnabled,
        version: { increment: 1 },
      },
      include: {
        environment: { select: { id: true, key: true, name: true } },
        rules: { orderBy: { priority: 'asc' } },
      },
    });

    await recordAuditLog(tx, {
      actor: userId,
      action: 'flag_state.toggled',
      entityType: 'flag_state',
      entityId: updatedState.id,
      projectId: flag.projectId,
      flagId,
      before: {
        environmentId: envId,
        enabled: existingState.enabled,
        version: existingState.version,
      },
      after: {
        environmentId: envId,
        enabled: updatedState.enabled,
        version: updatedState.version,
      },
    });

    return {
      state: updatedState,
      event: {
        environmentId: envId,
        flagKey: flag.key,
        version: updatedState.version,
      },
    };
  });

  bus.emit('flag.changed', event);
  return state;
}
