import fastifyJwt from '@fastify/jwt';
import fp from 'fastify-plugin';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { Config } from '../config/env.js';
import type { Db } from '../db.js';
import { unauthorized } from '../utils/errors.js';

export interface JwtPayload {
  sub: string;
  email: string;
  jti: string;
  iat?: number;
  exp?: number;
}

declare module '@fastify/jwt' {
  interface FastifyJWT {
    payload: JwtPayload;
    user: JwtPayload;
  }
}

declare module 'fastify' {
  interface FastifyInstance {
    authenticate: (request: FastifyRequest) => Promise<void>;
  }
}

export const authPlugin = fp(async function authPlugin(
  app: FastifyInstance,
  opts: { config: Config; db: Db },
) {
  await app.register(fastifyJwt, {
    secret: opts.config.JWT_SECRET,
    sign: { expiresIn: opts.config.JWT_EXPIRES_IN },
  });

  app.decorate('authenticate', async function authenticate(request: FastifyRequest) {
    try {
      await request.jwtVerify();
    } catch {
      throw unauthorized('Invalid or expired access token');
    }

    const { jti, sub } = request.user;
    if (!jti || !sub) {
      throw unauthorized('Invalid access token payload');
    }

    const revoked = await opts.db.revokedToken.findUnique({
      where: { jti },
      select: { id: true },
    });
    if (revoked) {
      throw unauthorized('Access token has been revoked');
    }

    const user = await opts.db.user.findUnique({
      where: { id: sub },
      select: { id: true },
    });
    if (!user) {
      throw unauthorized('Account no longer exists');
    }
  });
});
