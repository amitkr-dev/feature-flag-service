import type { FastifyInstance } from 'fastify';
import type { Db } from '../db.js';
import { checkHealth } from '../services/health.service.js';

export async function healthRoutes(app: FastifyInstance, opts: { db: Db }) {
  app.get('/health', async (_req, reply) => {
    const health = await checkHealth(opts.db);
    return reply.status(health.status === 'ok' ? 200 : 503).send(health);
  });
}
