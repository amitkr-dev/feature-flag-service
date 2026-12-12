import { Prisma } from '@prisma/client';
import type { Db } from '../db.js';
import type { StatsQuery } from '../schemas/stats.schema.js';
import { forbidden, notFound } from '../utils/errors.js';

export interface FlagStatsResult {
  flagId: string;
  environmentId: string | null;
  totalEvaluations: number;
  byReason: Array<{ reason: string; count: number }>;
  byVariant: Array<{ variant: string; count: number }>;
  byDay: Array<{ date: string; count: number }>;
}

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function parseBoundaryDate(raw: string, bound: 'from' | 'to'): Date {
  if (bound === 'to' && /^\d{4}-\d{2}-\d{2}$/.test(raw)) {
    return new Date(`${raw}T23:59:59.999Z`);
  }
  return new Date(raw);
}

export async function getFlagStats(
  db: Db,
  userId: string,
  flagId: string,
  query: StatsQuery,
): Promise<FlagStatsResult> {
  const flag = await db.flag.findUnique({
    where: { id: flagId },
    select: {
      id: true,
      projectId: true,
      project: { select: { ownerId: true } },
    },
  });

  if (!flag) {
    throw notFound('Flag not found');
  }
  if (flag.project.ownerId !== userId) {
    throw forbidden('You do not have access to this flag');
  }

  let environmentId: string | null = null;
  if (query.env) {
    const env = await db.environment.findFirst({
      where: UUID_REGEX.test(query.env)
        ? { projectId: flag.projectId, id: query.env }
        : { projectId: flag.projectId, key: query.env },
      select: { id: true },
    });
    if (!env) {
      throw notFound('Environment not found');
    }
    environmentId = env.id;
  }

  const fromDate = query.from ? parseBoundaryDate(query.from, 'from') : undefined;
  const toDate = query.to ? parseBoundaryDate(query.to, 'to') : undefined;

  const createdAtFilter: Prisma.DateTimeFilter = {
    ...(fromDate ? { gte: fromDate } : {}),
    ...(toDate ? { lte: toDate } : {}),
  };

  const where: Prisma.EvaluationEventWhereInput = {
    flagId,
    ...(environmentId ? { environmentId } : {}),
    ...(fromDate || toDate ? { createdAt: createdAtFilter } : {}),
  };

  const [totalEvaluations, reasonGroups, variantGroups, dayRows] = await Promise.all([
    db.evaluationEvent.count({ where }),
    db.evaluationEvent.groupBy({
      by: ['reason'],
      where,
      _count: { _all: true },
    }),
    db.evaluationEvent.groupBy({
      by: ['variant'],
      where,
      _count: { _all: true },
    }),
    db.$queryRaw<Array<{ day: Date; count: bigint }>>`
      SELECT DATE_TRUNC('day', "created_at" AT TIME ZONE 'UTC') AS day, COUNT(*)::bigint AS count
      FROM "evaluation_events"
      WHERE "flag_id" = ${flagId}
        ${environmentId ? Prisma.sql`AND "environment_id" = ${environmentId}` : Prisma.empty}
        ${fromDate ? Prisma.sql`AND "created_at" >= ${fromDate}` : Prisma.empty}
        ${toDate ? Prisma.sql`AND "created_at" <= ${toDate}` : Prisma.empty}
      GROUP BY day
      ORDER BY day ASC
    `,
  ]);

  const byReason = reasonGroups
    .map((group) => ({ reason: group.reason, count: group._count._all }))
    .sort((a, b) => b.count - a.count || a.reason.localeCompare(b.reason));

  const byVariant = variantGroups
    .map((group) => ({ variant: group.variant ?? 'default', count: group._count._all }))
    .sort((a, b) => b.count - a.count || a.variant.localeCompare(b.variant));

  const byDay = dayRows.map((row) => ({
    date: row.day.toISOString().slice(0, 10),
    count: Number(row.count),
  }));

  return {
    flagId,
    environmentId,
    totalEvaluations,
    byReason,
    byVariant,
    byDay,
  };
}
