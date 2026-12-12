import type { FastifyInstance } from 'fastify';
import type { Db } from '../db.js';
import type { TypedEventBus } from '../realtime/event-bus.js';
import {
  createFlagSchema,
  flagEnvironmentParamsSchema,
  flagIdParamsSchema,
  listFlagsQuerySchema,
  toggleFlagStateSchema,
  updateFlagSchema,
  updateFlagStateSchema,
} from '../schemas/flag.schema.js';
import { projectIdParamsSchema } from '../schemas/project.schema.js';
import {
  archiveFlag,
  createFlag,
  getFlag,
  listFlags,
  toggleFlagEnvironmentState,
  updateFlag,
  updateFlagEnvironmentState,
} from '../services/flag.service.js';

export async function flagRoutes(app: FastifyInstance, opts: { db: Db; eventBus: TypedEventBus }) {
  app.addHook('preHandler', app.authenticate);

  app.get('/projects/:projectId/flags', async (req, reply) => {
    const { projectId } = projectIdParamsSchema.parse(req.params);
    const query = listFlagsQuerySchema.parse(req.query);
    const result = await listFlags(opts.db, req.user.sub, projectId, query);
    return reply.status(200).send(result);
  });

  app.post('/projects/:projectId/flags', async (req, reply) => {
    const { projectId } = projectIdParamsSchema.parse(req.params);
    const input = createFlagSchema.parse(req.body);
    const flag = await createFlag(opts.db, opts.eventBus, req.user.sub, projectId, input);
    return reply.status(201).send({ flag });
  });

  app.get('/flags/:flagId', async (req, reply) => {
    const { flagId } = flagIdParamsSchema.parse(req.params);
    const flag = await getFlag(opts.db, req.user.sub, flagId);
    return reply.status(200).send({ flag });
  });

  app.patch('/flags/:flagId', async (req, reply) => {
    const { flagId } = flagIdParamsSchema.parse(req.params);
    const input = updateFlagSchema.parse(req.body);
    const flag = await updateFlag(opts.db, opts.eventBus, req.user.sub, flagId, input);
    return reply.status(200).send({ flag });
  });

  app.delete('/flags/:flagId', async (req, reply) => {
    const { flagId } = flagIdParamsSchema.parse(req.params);
    const flag = await archiveFlag(opts.db, opts.eventBus, req.user.sub, flagId);
    return reply.status(200).send({ flag });
  });

  app.put('/flags/:flagId/environments/:envId', async (req, reply) => {
    const { flagId, envId } = flagEnvironmentParamsSchema.parse(req.params);
    const input = updateFlagStateSchema.parse(req.body);
    const result = await updateFlagEnvironmentState(
      opts.db,
      opts.eventBus,
      req.user.sub,
      flagId,
      envId,
      input,
    );
    return reply.status(200).send(result);
  });

  app.post('/flags/:flagId/environments/:envId/toggle', async (req, reply) => {
    const { flagId, envId } = flagEnvironmentParamsSchema.parse(req.params);
    const input = toggleFlagStateSchema.parse(req.body ?? {});
    const state = await toggleFlagEnvironmentState(
      opts.db,
      opts.eventBus,
      req.user.sub,
      flagId,
      envId,
      input,
    );
    return reply.status(200).send({ state });
  });
}
