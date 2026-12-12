import cors from '@fastify/cors';
import type { FastifyInstance } from 'fastify';
import type { Config } from '../config/env.js';

export async function registerCors(app: FastifyInstance, config: Config) {
  const origin =
    config.CORS_ORIGIN === '*'
      ? true
      : config.CORS_ORIGIN.split(',')
          .map((value) => value.trim())
          .filter(Boolean);

  await app.register(cors, {
    origin,
    credentials: true,
  });
}
