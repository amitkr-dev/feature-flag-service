import { PrismaClient } from '@prisma/client';
import { createPrisma, type Db } from '../../src/db.js';

const DEFAULT_TEST_DATABASE_URL = 'postgresql://ffs:ffs_password@localhost:5433/ffs_test';

export function getTestDatabaseUrl(): string {
  return process.env.TEST_DATABASE_URL ?? DEFAULT_TEST_DATABASE_URL;
}

export function createTestPrisma(): Db {
  return createPrisma(getTestDatabaseUrl());
}

export function createSpiedTestPrisma() {
  const queries: string[] = [];
  const client = new PrismaClient({
    datasources: { db: { url: getTestDatabaseUrl() } },
    log: [{ emit: 'event', level: 'query' }],
  });
  client.$on('query', (event) => {
    queries.push(event.query);
  });
  return { db: client as Db, queries };
}

export async function truncateAllTables(db: Db): Promise<void> {
  await db.$executeRawUnsafe(
    'TRUNCATE TABLE "audit_logs", "evaluation_events", "rules", "variants", "flag_states", "flags", "api_keys", "environments", "projects", "revoked_tokens", "users" RESTART IDENTITY CASCADE',
  );
}
