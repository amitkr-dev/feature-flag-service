import Fastify, { type FastifyInstance } from 'fastify';
import { ConfigCache } from './cache/config-cache.js';
import type { Config } from './config/env.js';
import type { Db } from './db.js';
import { authPlugin } from './plugins/auth.js';
import { registerCors } from './plugins/cors.js';
import { errorHandler, notFoundHandler } from './plugins/error-handler.js';
import { ApiKeyRateLimiter } from './plugins/rate-limit.js';
import { eventBus as defaultEventBus, type TypedEventBus } from './realtime/event-bus.js';
import { apiKeyRoutes } from './routes/api-keys.routes.js';
import { auditLogRoutes } from './routes/audit-logs.routes.js';
import { authRoutes } from './routes/auth.routes.js';
import { environmentRoutes } from './routes/environments.routes.js';
import { flagRoutes } from './routes/flags.routes.js';
import { healthRoutes } from './routes/health.routes.js';
import { projectRoutes } from './routes/projects.routes.js';
import { sdkRoutes } from './routes/sdk.routes.js';

export interface AppDeps {
  config: Config;
  db: Db;
  eventBus?: TypedEventBus;
}

export function buildApp({ config, db, eventBus = defaultEventBus }: AppDeps): FastifyInstance {
  const app = Fastify({
    logger: config.NODE_ENV === 'test' ? false : { level: config.LOG_LEVEL },
  });

  const configCache = new ConfigCache(db, eventBus);
  const rateLimiter = new ApiKeyRateLimiter({
    max: config.RATE_LIMIT_MAX,
    windowMs: config.RATE_LIMIT_WINDOW_MS,
  });

  app.setErrorHandler(errorHandler);
  app.setNotFoundHandler(notFoundHandler);

  app.register(registerCors, config);
  app.register(authPlugin, { config, db });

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
  app.register(auditLogRoutes, { prefix: '/api/v1/audit-logs', db });
  app.register(sdkRoutes, { prefix: '/v1', db, configCache, rateLimiter });

  app.addHook('onClose', async () => {
    configCache.dispose();
    await db.$disconnect();
  });

  return app;
}
