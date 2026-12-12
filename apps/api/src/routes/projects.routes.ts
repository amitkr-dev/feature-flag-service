import type { FastifyInstance } from 'fastify';
import type { Db } from '../db.js';
import {
  createProjectSchema,
  projectIdParamsSchema,
  updateProjectSchema,
} from '../schemas/project.schema.js';
import {
  createProject,
  deleteProject,
  getProject,
  listProjects,
  updateProject,
} from '../services/project.service.js';

export async function projectRoutes(app: FastifyInstance, opts: { db: Db }) {
  app.addHook('preHandler', app.authenticate);

  app.post('/', async (req, reply) => {
    const input = createProjectSchema.parse(req.body);
    const project = await createProject(opts.db, req.user.sub, input);
    return reply.status(201).send({ project });
  });

  app.get('/', async (req, reply) => {
    const projects = await listProjects(opts.db, req.user.sub);
    return reply.status(200).send({ projects });
  });

  app.get('/:projectId', async (req, reply) => {
    const { projectId } = projectIdParamsSchema.parse(req.params);
    const project = await getProject(opts.db, req.user.sub, projectId);
    return reply.status(200).send({ project });
  });

  app.patch('/:projectId', async (req, reply) => {
    const { projectId } = projectIdParamsSchema.parse(req.params);
    const input = updateProjectSchema.parse(req.body);
    const project = await updateProject(opts.db, req.user.sub, projectId, input);
    return reply.status(200).send({ project });
  });

  app.delete('/:projectId', async (req, reply) => {
    const { projectId } = projectIdParamsSchema.parse(req.params);
    await deleteProject(opts.db, req.user.sub, projectId);
    return reply.status(204).send();
  });
}
