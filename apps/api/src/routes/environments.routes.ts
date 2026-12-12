import type { FastifyInstance } from 'fastify';
import type { Db } from '../db.js';
import {
  createEnvironmentSchema,
  environmentParamsSchema,
  updateEnvironmentSchema,
} from '../schemas/environment.schema.js';
import { projectIdParamsSchema } from '../schemas/project.schema.js';
import {
  createEnvironment,
  deleteEnvironment,
  listEnvironments,
  updateEnvironment,
} from '../services/environment.service.js';

export async function environmentRoutes(app: FastifyInstance, opts: { db: Db }) {
  app.addHook('preHandler', app.authenticate);

  app.post('/', async (req, reply) => {
    const { projectId } = projectIdParamsSchema.parse(req.params);
    const input = createEnvironmentSchema.parse(req.body);
    const environment = await createEnvironment(opts.db, req.user.sub, projectId, input);
    return reply.status(201).send({ environment });
  });

  app.get('/', async (req, reply) => {
    const { projectId } = projectIdParamsSchema.parse(req.params);
    const environments = await listEnvironments(opts.db, req.user.sub, projectId);
    return reply.status(200).send({ environments });
  });

  app.patch('/:environmentId', async (req, reply) => {
    const { projectId, environmentId } = environmentParamsSchema.parse(req.params);
    const input = updateEnvironmentSchema.parse(req.body);
    const environment = await updateEnvironment(
      opts.db,
      req.user.sub,
      projectId,
      environmentId,
      input,
    );
    return reply.status(200).send({ environment });
  });

  app.delete('/:environmentId', async (req, reply) => {
    const { projectId, environmentId } = environmentParamsSchema.parse(req.params);
    await deleteEnvironment(opts.db, req.user.sub, projectId, environmentId);
    return reply.status(204).send();
  });
}
