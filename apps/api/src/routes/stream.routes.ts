import crypto from 'node:crypto';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { Config } from '../config/env.js';
import type { Db } from '../db.js';
import { applyCorsHeaders } from '../plugins/cors.js';
import type { ApiKeyRateLimiter } from '../plugins/rate-limit.js';
import { formatSseEvent, type SseClient, type SseRegistry } from '../realtime/sse-registry.js';
import { verifySdkApiKey } from '../services/api-key.service.js';
import { tooManyRequests, unauthorized } from '../utils/errors.js';

const streamQuerySchema = z.object({
  apiKey: z.string().optional(),
});

function extractStreamApiKey(req: FastifyRequest, queryApiKey?: string): string {
  const headerKey = req.headers['x-api-key'];
  if (typeof headerKey === 'string' && headerKey.trim()) {
    return headerKey.trim();
  }
  if (queryApiKey && queryApiKey.trim()) {
    return queryApiKey.trim();
  }
  throw unauthorized('X-API-Key header or apiKey query parameter is required');
}

export async function streamRoutes(
  app: FastifyInstance,
  opts: {
    config: Config;
    db: Db;
    rateLimiter: ApiKeyRateLimiter;
    sseRegistry: SseRegistry;
  },
) {
  app.get('/stream', async (req, reply) => {
    const query = streamQuerySchema.parse(req.query);
    const rawKey = extractStreamApiKey(req, query.apiKey);
    const verified = await verifySdkApiKey(opts.db, rawKey);

    // Rate limit applies only to the initial connect request.
    opts.rateLimiter.consume(`sdk:${verified.apiKeyId}`, reply);

    if (!opts.sseRegistry.canAccept(verified.apiKeyId)) {
      throw tooManyRequests('Maximum SSE connections exceeded for API key', {
        limit: opts.config.MAX_SSE_CONNECTIONS_PER_KEY,
      });
    }

    reply.hijack();
    const res = reply.raw;
    applyCorsHeaders(req, res, opts.config);
    res.statusCode = 200;
    res.setHeader('X-Request-Id', req.id);
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders?.();

    let closed = false;

    const cleanup = () => {
      if (closed) return;
      closed = true;
      req.raw.off('close', cleanup);
      req.raw.off('error', cleanup);
      res.off('close', cleanup);
      res.off('error', cleanup);
      opts.sseRegistry.remove(client);
    };

    const isWritable = () => !closed && !res.destroyed && !res.writableEnded && res.writable;

    const client: SseClient = {
      id: crypto.randomUUID(),
      environmentId: verified.environmentId,
      apiKeyId: verified.apiKeyId,
      isWritable,
      send: (chunk: string) => {
        if (!isWritable()) {
          cleanup();
          return;
        }
        try {
          res.write(chunk);
        } catch {
          cleanup();
        }
      },
      close: () => {
        cleanup();
        if (!res.destroyed && !res.writableEnded) {
          res.end();
        }
      },
    };

    req.raw.on('close', cleanup);
    req.raw.on('error', cleanup);
    res.on('close', cleanup);
    res.on('error', cleanup);

    opts.sseRegistry.add(client);
    client.send(
      `retry: 3000\n${formatSseEvent('connected', { environmentId: verified.environmentId })}`,
    );
  });
}
