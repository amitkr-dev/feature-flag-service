import type { FastifyError, FastifyReply, FastifyRequest } from 'fastify';
import { Prisma } from '@prisma/client';
import { ZodError } from 'zod';
import { AppError, errorBody } from '../utils/errors.js';
import { redactSensitiveUrl } from '../utils/redact.js';

const STATUS_ERROR_CODES: Record<number, string> = {
  400: 'BAD_REQUEST',
  401: 'UNAUTHORIZED',
  403: 'FORBIDDEN',
  404: 'NOT_FOUND',
  409: 'CONFLICT',
  413: 'PAYLOAD_TOO_LARGE',
  429: 'RATE_LIMITED',
};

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

  // Fastify and plugin errors carry a 4xx statusCode (e.g. 401 JWT, 413 bodyLimit).
  const fastifyError = error as FastifyError;
  const statusCode = fastifyError.statusCode;
  if (fastifyError.code === 'FST_ERR_CTP_BODY_TOO_LARGE' || statusCode === 413) {
    return reply
      .status(413)
      .send(errorBody('PAYLOAD_TOO_LARGE', error.message || 'Request body is too large'));
  }
  if (statusCode === 401) {
    return reply.status(401).send(errorBody('UNAUTHORIZED', error.message || 'Unauthorized'));
  }
  if (statusCode && statusCode >= 400 && statusCode < 500) {
    const code = STATUS_ERROR_CODES[statusCode] ?? 'BAD_REQUEST';
    return reply.status(statusCode).send(errorBody(code, error.message || 'Request failed'));
  }

  // Unknown errors: log in full, never leak internals to the client.
  req.log.error({ err: error }, 'unhandled error');
  return reply.status(500).send(errorBody('INTERNAL_ERROR', 'Internal server error'));
}

export function notFoundHandler(req: FastifyRequest, reply: FastifyReply) {
  return reply
    .status(404)
    .send(errorBody('NOT_FOUND', `Route ${req.method} ${redactSensitiveUrl(req.url)} not found`));
}
