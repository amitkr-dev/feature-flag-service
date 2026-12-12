import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { Db } from '../db.js';
import type { ApiKeyRateLimiter } from '../plugins/rate-limit.js';
import { hashApiKey } from '../utils/crypto.js';
import {
  apiKeyParamsSchema,
  createApiKeySchema,
  verifyApiKeySchema,
} from '../schemas/api-key.schema.js';
import { environmentParamsSchema } from '../schemas/environment.schema.js';
import {
  createApiKey,
  listApiKeys,
  revokeApiKey,
  verifyApiKey,
} from '../services/api-key.service.js';

function extractApiKeyFromRequest(req: FastifyRequest, bodyKey?: string): string {
  const headerKey = req.headers['x-api-key'];
  if (typeof headerKey === 'string' && headerKey.trim()) {
    return headerKey.trim();
  }

  const authHeader = req.headers.authorization;
  if (typeof authHeader === 'string' && authHeader.startsWith('Bearer ')) {
    return authHeader.slice('Bearer '.length).trim();
  }

  return bodyKey?.trim() ?? '';
}

export async function apiKeyRoutes(
  app: FastifyInstance,
  opts: { db: Db; rateLimiter: ApiKeyRateLimiter },
) {
  app.post(
    '/projects/:projectId/environments/:environmentId/api-keys',
    { preHandler: [app.authenticate] },
    async (req, reply) => {
      const { projectId, environmentId } = environmentParamsSchema.parse(req.params);
      const input = createApiKeySchema.parse(req.body);
      const result = await createApiKey(opts.db, req.user.sub, projectId, environmentId, input);
      return reply.status(201).send(result);
    },
  );

  app.get(
    '/projects/:projectId/environments/:environmentId/api-keys',
    { preHandler: [app.authenticate] },
    async (req, reply) => {
      const { projectId, environmentId } = environmentParamsSchema.parse(req.params);
      const apiKeys = await listApiKeys(opts.db, req.user.sub, projectId, environmentId);
      return reply.status(200).send({ apiKeys });
    },
  );

  app.post(
    '/projects/:projectId/environments/:environmentId/api-keys/:keyId/revoke',
    { preHandler: [app.authenticate] },
    async (req, reply) => {
      const { projectId, environmentId, keyId } = apiKeyParamsSchema.parse(req.params);
      const apiKey = await revokeApiKey(opts.db, req.user.sub, projectId, environmentId, keyId);
      return reply.status(200).send({ apiKey });
    },
  );

  app.post('/api-keys/verify', async (req, reply) => {
    const body = verifyApiKeySchema.parse(req.body ?? {});
    const rawKey = extractApiKeyFromRequest(req, body.key);
    const bucketKey = rawKey ? `verify:${hashApiKey(rawKey)}` : 'verify:missing';
    opts.rateLimiter.consume(bucketKey, reply);
    const verified = await verifyApiKey(opts.db, rawKey, body.requiredScope);
    return reply.status(200).send({ valid: true, ...verified });
  });
}
