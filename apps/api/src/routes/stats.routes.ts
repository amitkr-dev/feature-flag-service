import type { FastifyInstance } from 'fastify';
import type { Db } from '../db.js';
import { flagIdParamsSchema } from '../schemas/flag.schema.js';
import { statsQuerySchema } from '../schemas/stats.schema.js';
import { getFlagStats } from '../services/stats.service.js';

export async function statsRoutes(app: FastifyInstance, opts: { db: Db }) {
  app.addHook('preHandler', app.authenticate);

  app.get('/flags/:flagId/stats', async (req, reply) => {
    const { flagId } = flagIdParamsSchema.parse(req.params);
    const query = statsQuerySchema.parse(req.query);
    const stats = await getFlagStats(opts.db, req.user.sub, flagId, query);
    return reply.status(200).send(stats);
  });
}
