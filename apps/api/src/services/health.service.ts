import type { Db } from '../db.js';

export interface HealthStatus {
  status: 'ok' | 'degraded';
  database: 'up' | 'down';
  uptimeSeconds: number;
}

export async function checkHealth(db: Pick<Db, '$queryRaw'>): Promise<HealthStatus> {
  let database: 'up' | 'down' = 'up';
  try {
    await db.$queryRaw`SELECT 1`;
  } catch {
    database = 'down';
  }
  return {
    status: database === 'up' ? 'ok' : 'degraded',
    database,
    uptimeSeconds: Math.round(process.uptime()),
  };
}
