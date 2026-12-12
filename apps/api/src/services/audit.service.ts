import { Prisma } from '@prisma/client';
import type { Db, DbClient } from '../db.js';
import type { ListAuditLogsQuery } from '../schemas/audit.schema.js';

export interface RecordAuditLogInput {
  actor: string;
  action: string;
  entityType: string;
  entityId: string;
  projectId?: string | null;
  flagId?: string | null;
  before?: Record<string, unknown> | null;
  after?: Record<string, unknown> | null;
}

function toJsonField(
  value: Record<string, unknown> | null | undefined,
): Prisma.InputJsonValue | Prisma.NullableJsonNullValueInput | undefined {
  if (value === undefined) return undefined;
  if (value === null) return Prisma.JsonNull;
  return value as Prisma.InputJsonValue;
}

export async function recordAuditLog(db: DbClient, input: RecordAuditLogInput) {
  return db.auditLog.create({
    data: {
      actor: input.actor,
      action: input.action,
      entityType: input.entityType,
      entityId: input.entityId,
      projectId: input.projectId ?? null,
      flagId: input.flagId ?? null,
      before: toJsonField(input.before),
      after: toJsonField(input.after),
    },
  });
}

function parseBoundaryDate(raw: string, bound: 'from' | 'to'): Date {
  // Treat date-only YYYY-MM-DD `to` filters as inclusive end-of-day UTC.
  if (bound === 'to' && /^\d{4}-\d{2}-\d{2}$/.test(raw)) {
    return new Date(`${raw}T23:59:59.999Z`);
  }
  return new Date(raw);
}

export async function listAuditLogs(db: Db, userId: string, query: ListAuditLogsQuery) {
  const ownedProjects = await db.project.findMany({
    where: { ownerId: userId },
    select: { id: true },
  });
  const ownedProjectIds = ownedProjects.map((p) => p.id);

  if (ownedProjectIds.length === 0) {
    return {
      auditLogs: [],
      pagination: { page: query.page, pageSize: query.pageSize, total: 0, totalPages: 0 },
    };
  }

  const createdAtFilter: Prisma.DateTimeFilter = {};
  if (query.from) {
    createdAtFilter.gte = parseBoundaryDate(query.from, 'from');
  }
  if (query.to) {
    createdAtFilter.lte = parseBoundaryDate(query.to, 'to');
  }

  const where: Prisma.AuditLogWhereInput = {
    projectId: { in: ownedProjectIds },
    ...(query.flagId ? { flagId: query.flagId } : {}),
    ...(query.actor ? { actor: query.actor } : {}),
    ...(query.from || query.to ? { createdAt: createdAtFilter } : {}),
  };

  const skip = (query.page - 1) * query.pageSize;

  const [auditLogs, total] = await Promise.all([
    db.auditLog.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      skip,
      take: query.pageSize,
    }),
    db.auditLog.count({ where }),
  ]);

  return {
    auditLogs,
    pagination: {
      page: query.page,
      pageSize: query.pageSize,
      total,
      totalPages: Math.ceil(total / query.pageSize),
    },
  };
}
