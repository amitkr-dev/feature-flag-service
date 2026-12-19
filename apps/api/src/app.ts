import Fastify, {
  type FastifyInstance,
  type FastifyRequest,
  type FastifyServerOptions,
} from 'fastify';
import { AnalyticsEventBuffer } from './analytics/event-buffer.js';
import { RetentionJob } from './analytics/retention-job.js';
import { ConfigCache } from './cache/config-cache.js';
import type { Config } from './config/env.js';
import type { Db } from './db.js';
import { authPlugin } from './plugins/auth.js';
import { registerCors } from './plugins/cors.js';
import { errorHandler, notFoundHandler } from './plugins/error-handler.js';
import { registerHelmet } from './plugins/helmet.js';
import { ApiKeyRateLimiter } from './plugins/rate-limit.js';
import { registerSwagger } from './plugins/swagger.js';
import {
  eventBus as defaultEventBus,
  type EnvironmentLifecycleEvent,
  type FlagConfigChangedEvent,
  type TypedEventBus,
} from './realtime/event-bus.js';
import { SseRegistry } from './realtime/sse-registry.js';
import { apiKeyRoutes } from './routes/api-keys.routes.js';
import { auditLogRoutes } from './routes/audit-logs.routes.js';
import { authRoutes } from './routes/auth.routes.js';
import { environmentRoutes } from './routes/environments.routes.js';
import { flagRoutes } from './routes/flags.routes.js';
import { healthRoutes } from './routes/health.routes.js';
import { projectRoutes } from './routes/projects.routes.js';
import { sdkRoutes } from './routes/sdk.routes.js';
import { statsRoutes } from './routes/stats.routes.js';
import { streamRoutes } from './routes/stream.routes.js';
import { redactSensitiveUrl } from './utils/redact.js';

export { redactSensitiveUrl };

export interface AppDeps {
  config: Config;
  db: Db;
  eventBus?: TypedEventBus;
  sseRegistry?: SseRegistry;
  eventBuffer?: AnalyticsEventBuffer;
  retentionJob?: RetentionJob;
  logger?: FastifyServerOptions['logger'];
}

export function buildLoggerOptions(
  config: Pick<Config, 'LOG_LEVEL'>,
  stream?: NodeJS.WritableStream,
): NonNullable<FastifyServerOptions['logger']> {
  return {
    level: config.LOG_LEVEL,
    ...(stream ? { stream } : {}),
    redact: {
      paths: [
        'req.headers["x-api-key"]',
        'req.headers.authorization',
        'headers["x-api-key"]',
        'headers.authorization',
      ],
      censor: '[REDACTED]',
    },
    serializers: {
      req(req: FastifyRequest) {
        return {
          method: req.method,
          url: redactSensitiveUrl(req.url),
          hostname: req.hostname,
          remoteAddress: req.ip,
        };
      },
    },
  };
}

export function buildApp({
  config,
  db,
  eventBus = defaultEventBus,
  sseRegistry: providedSseRegistry,
  eventBuffer: providedEventBuffer,
  retentionJob: providedRetentionJob,
  logger,
}: AppDeps): FastifyInstance {
  const app = Fastify({
    bodyLimit: config.BODY_LIMIT_BYTES,
    requestIdHeader: 'x-request-id',
    requestIdLogLabel: 'reqId',
    logger:
      logger !== undefined
        ? logger
        : config.NODE_ENV === 'test'
          ? false
          : buildLoggerOptions(config),
  });

  app.addHook('onSend', async (req, reply) => {
    if (!reply.hasHeader('x-request-id')) {
      reply.header('x-request-id', req.id);
    }
  });

  const configCache = new ConfigCache(db, eventBus);
  const rateLimiter = new ApiKeyRateLimiter({
    max: config.RATE_LIMIT_MAX,
    windowMs: config.RATE_LIMIT_WINDOW_MS,
  });
  const sseRegistry =
    providedSseRegistry ??
    new SseRegistry({
      heartbeatMs: config.SSE_HEARTBEAT_MS,
      maxConnectionsPerKey: config.MAX_SSE_CONNECTIONS_PER_KEY,
    });
  const eventBuffer =
    providedEventBuffer ??
    new AnalyticsEventBuffer(db, {
      sampleRate: config.ANALYTICS_SAMPLE_RATE,
      flushIntervalMs: config.ANALYTICS_FLUSH_MS,
      onError: (err) => app.log.error({ err }, 'analytics flush failed'),
    });
  const retentionJob =
    providedRetentionJob ??
    new RetentionJob(db, {
      intervalMs: config.ANALYTICS_RETENTION_INTERVAL_MS,
      retentionDays: config.ANALYTICS_RETENTION_DAYS,
      onError: (err) => app.log.error({ err }, 'retention cleanup failed'),
    });

  eventBuffer.start();
  retentionJob.start();

  const onFlagChanged = ({ environmentId, flagKey, version }: FlagConfigChangedEvent) => {
    sseRegistry.broadcast(environmentId, 'flag-updated', { flagKey, version });
  };
  const onEnvironmentDeleted = ({ environmentId }: EnvironmentLifecycleEvent) => {
    sseRegistry.closeEnvironment(environmentId, 'environment-deleted', { environmentId });
  };

  eventBus.on('flag.changed', onFlagChanged);
  eventBus.on('environment.deleted', onEnvironmentDeleted);

  app.setErrorHandler(errorHandler);
  app.setNotFoundHandler(notFoundHandler);

  app.register(registerHelmet);
  app.register(registerCors, config);
  app.register(authPlugin, { config, db });
  app.register(registerSwagger);

  app.register(healthRoutes, { db });
  app.register(authRoutes, {
    prefix: '/api/v1/auth',
    db,
    allowRegistration: config.ALLOW_REGISTRATION,
  });
  app.register(projectRoutes, { prefix: '/api/v1/projects', db });
  app.register(environmentRoutes, {
    prefix: '/api/v1/projects/:projectId/environments',
    db,
    eventBus,
  });
  app.register(apiKeyRoutes, { prefix: '/api/v1', db, rateLimiter });
  app.register(flagRoutes, { prefix: '/api/v1', db, eventBus });
  app.register(statsRoutes, { prefix: '/api/v1', db });
  app.register(auditLogRoutes, { prefix: '/api/v1/audit-logs', db });
  app.register(sdkRoutes, { prefix: '/v1', db, configCache, rateLimiter, eventBuffer });
  app.register(streamRoutes, { prefix: '/v1', config, db, rateLimiter, sseRegistry });

  // Close SSE streams before Fastify waits for active HTTP connections to end.
  app.addHook('preClose', async () => {
    sseRegistry.closeAll();
  });

  app.addHook('onClose', async () => {
    eventBus.off('flag.changed', onFlagChanged);
    eventBus.off('environment.deleted', onEnvironmentDeleted);
    sseRegistry.closeAll();
    retentionJob.stop();
    await eventBuffer.stop();
    configCache.dispose();
    await db.$disconnect();
  });

  return app;
}
