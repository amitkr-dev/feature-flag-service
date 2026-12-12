import type { FastifyError, FastifyReply, FastifyRequest } from 'fastify';
import { Prisma } from '@prisma/client';
import { ZodError } from 'zod';
import { AppError, errorBody } from '../utils/errors.js';

export function errorHandler(
  error: FastifyError | Error,
  req: FastifyRequest,
  reply: FastifyReply,
) {
  if (error instanceof AppError) {
    return reply.status(error.statusCode).send(errorBody(error.code, error.message, error.details));
  }

  if (error instanceof ZodError) {
    return reply.status(400).send(
      errorBody(
        'VALIDATION_ERROR',
        'Request validation failed',
        error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
      ),
    );
  }

  if (error instanceof Prisma.PrismaClientKnownRequestError) {
    if (error.code === 'P2002') {
      return reply.status(409).send(errorBody('CONFLICT', 'Resource already exists'));
    }
    if (error.code === 'P2025') {
      return reply.status(404).send(errorBody('NOT_FOUND', 'Resource not found'));
    }
  }

  // Fastify and @fastify/jwt errors carry a 4xx statusCode.
  const statusCode = (error as FastifyError).statusCode;
  if (statusCode === 401) {
    return reply.status(401).send(errorBody('UNAUTHORIZED', error.message || 'Unauthorized'));
  }
  if (statusCode && statusCode >= 400 && statusCode < 500) {
    return reply.status(statusCode).send(errorBody('BAD_REQUEST', error.message));
  }

  // Unknown errors: log in full, never leak internals to the client.
  req.log.error({ err: error }, 'unhandled error');
  return reply.status(500).send(errorBody('INTERNAL_ERROR', 'Internal server error'));
}

export function notFoundHandler(req: FastifyRequest, reply: FastifyReply) {
  return reply.status(404).send(errorBody('NOT_FOUND', `Route ${req.method} ${req.url} not found`));
}
