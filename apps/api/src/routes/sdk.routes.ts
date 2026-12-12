import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { AnalyticsEventBuffer } from '../analytics/event-buffer.js';
import { toEvaluationFlagConfig, type ConfigCache } from '../cache/config-cache.js';
import type { Db } from '../db.js';
import { evaluate } from '../evaluation/index.js';
import type { ApiKeyRateLimiter } from '../plugins/rate-limit.js';
import { evaluateAllRequestSchema, evaluateRequestSchema } from '../schemas/sdk.schema.js';
import { verifySdkApiKey, type VerifiedApiKeyContext } from '../services/api-key.service.js';
import { unauthorized } from '../utils/errors.js';

declare module 'fastify' {
  interface FastifyRequest {
    sdkAuth?: VerifiedApiKeyContext;
  }
}

function readXApiKeyHeader(req: FastifyRequest): string {
  const raw = req.headers['x-api-key'];
  if (typeof raw !== 'string' || !raw.trim()) {
    throw unauthorized('X-API-Key header is required');
  }
  return raw.trim();
}

export async function sdkRoutes(
  app: FastifyInstance,
  opts: {
    db: Db;
    configCache: ConfigCache;
    rateLimiter: ApiKeyRateLimiter;
    eventBuffer: AnalyticsEventBuffer;
  },
) {
  app.addHook('preHandler', async (req, reply) => {
    const rawKey = readXApiKeyHeader(req);
    const verified = await verifySdkApiKey(opts.db, rawKey);
    req.sdkAuth = verified;
    opts.rateLimiter.consume(`sdk:${verified.apiKeyId}`, reply);
  });

  app.post('/evaluate', async (req, reply) => {
    const body = evaluateRequestSchema.parse(req.body);
    const environmentId = req.sdkAuth!.environmentId;
    const envConfig = await opts.configCache.getEnvironmentConfig(environmentId);
    const entry = envConfig.flagsByKey.get(body.flagKey);
    const fallback = body.defaultValue !== undefined ? body.defaultValue : null;

    if (!entry) {
      return reply.status(200).send(evaluate(null, body.user, fallback));
    }

    const result = evaluate(toEvaluationFlagConfig(entry), body.user, fallback);
    opts.eventBuffer.enqueue({
      flagId: entry.flagId,
      environmentId,
      rawUserKey: body.user?.key,
      result: result.value,
      variant: result.variant,
      reason: result.reason,
    });
    return reply.status(200).send(result);
  });

  app.post('/evaluate/all', async (req, reply) => {
    const body = evaluateAllRequestSchema.parse(req.body ?? {});
    const environmentId = req.sdkAuth!.environmentId;
    const envConfig = await opts.configCache.getEnvironmentConfig(environmentId);

    const flags: Record<
      string,
      { value: unknown; variant: string | null; reason: string; version: number }
    > = {};

    for (const entry of envConfig.flagsList) {
      const result = evaluate(toEvaluationFlagConfig(entry), body.user, entry.defaultValue);
      flags[entry.key] = {
        value: result.value,
        variant: result.variant,
        reason: result.reason,
        version: entry.state.version,
      };
      opts.eventBuffer.enqueue({
        flagId: entry.flagId,
        environmentId,
        rawUserKey: body.user?.key,
        result: result.value,
        variant: result.variant,
        reason: result.reason,
      });
    }

    return reply.status(200).send({ flags });
  });

  app.get('/flags', async (req, reply) => {
    const envConfig = await opts.configCache.getEnvironmentConfig(req.sdkAuth!.environmentId);
    return reply.status(200).send({
      environmentId: envConfig.environmentId,
      flags: envConfig.flagsList,
    });
  });
}
