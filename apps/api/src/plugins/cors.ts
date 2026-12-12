import type { ServerResponse } from 'node:http';
import cors from '@fastify/cors';
import fp from 'fastify-plugin';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { Config } from '../config/env.js';

function parseAllowedOrigins(corsOrigin: string): true | string[] {
  if (corsOrigin === '*') {
    return true;
  }
  return corsOrigin
    .split(',')
    .map((value) => value.trim())
    .filter(Boolean);
}

export const registerCors = fp(async function registerCors(app: FastifyInstance, config: Config) {
  await app.register(cors, {
    origin: parseAllowedOrigins(config.CORS_ORIGIN),
    credentials: true,
  });
});

export function applyCorsHeaders(req: FastifyRequest, res: ServerResponse, config: Config): void {
  const allowed = parseAllowedOrigins(config.CORS_ORIGIN);
  const requestOrigin = req.headers.origin;

  if (allowed === true) {
    res.setHeader('Access-Control-Allow-Origin', requestOrigin ?? '*');
    if (requestOrigin) {
      res.setHeader('Access-Control-Allow-Credentials', 'true');
      res.setHeader('Vary', 'Origin');
    }
    return;
  }

  if (requestOrigin && allowed.includes(requestOrigin)) {
    res.setHeader('Access-Control-Allow-Origin', requestOrigin);
    res.setHeader('Access-Control-Allow-Credentials', 'true');
    res.setHeader('Vary', 'Origin');
  }
}
