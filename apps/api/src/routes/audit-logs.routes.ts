import type { FastifyInstance } from 'fastify';
import type { Db } from '../db.js';
import { listAuditLogsQuerySchema } from '../schemas/audit.schema.js';
import { listAuditLogs } from '../services/audit.service.js';

export async function auditLogRoutes(app: FastifyInstance, opts: { db: Db }) {
  app.addHook('preHandler', app.authenticate);

  app.get('/', async (req, reply) => {
    const query = listAuditLogsQuerySchema.parse(req.query);
    const result = await listAuditLogs(opts.db, req.user.sub, query);
    return reply.status(200).send(result);
  });
}
