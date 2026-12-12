import helmet from '@fastify/helmet';
import fp from 'fastify-plugin';
import type { FastifyInstance } from 'fastify';

export const registerHelmet = fp(async function registerHelmet(app: FastifyInstance) {
  await app.register(helmet, {
    // Allow SDK and dashboard origins governed by CORS to read API responses cross-origin.
    crossOriginResourcePolicy: { policy: 'cross-origin' },
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'none'"],
        frameAncestors: ["'none'"],
      },
    },
  });
});
