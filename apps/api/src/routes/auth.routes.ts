import type { FastifyInstance } from 'fastify';
import type { Db } from '../db.js';
import { loginSchema, registerSchema } from '../schemas/auth.schema.js';
import { getUserProfile, loginUser, logoutUser, registerUser } from '../services/auth.service.js';
import { forbidden } from '../utils/errors.js';

export async function authRoutes(
  app: FastifyInstance,
  opts: { db: Db; allowRegistration: boolean },
) {
  app.post('/register', async (req, reply) => {
    if (!opts.allowRegistration) {
      throw forbidden('User registration is disabled');
    }
    const input = registerSchema.parse(req.body);
    const result = await registerUser(opts.db, (payload) => app.jwt.sign(payload), input);
    return reply.status(201).send(result);
  });

  app.post('/login', async (req, reply) => {
    const input = loginSchema.parse(req.body);
    const result = await loginUser(opts.db, (payload) => app.jwt.sign(payload), input);
    return reply.status(200).send(result);
  });

  app.post('/logout', { preHandler: [app.authenticate] }, async (req, reply) => {
    await logoutUser(opts.db, req.user);
    return reply.status(200).send({ message: 'Logged out successfully' });
  });

  app.get('/me', { preHandler: [app.authenticate] }, async (req, reply) => {
    const user = await getUserProfile(opts.db, req.user.sub);
    return reply.status(200).send({ user });
  });
}
