import type { FastifyReply } from 'fastify';
import { tooManyRequests } from '../utils/errors.js';

export interface RateLimitConfig {
  max: number;
  windowMs: number;
}

interface BucketWindow {
  count: number;
  resetAt: number;
}

export class ApiKeyRateLimiter {
  private readonly buckets = new Map<string, BucketWindow>();

  constructor(private readonly config: RateLimitConfig) {}

  consume(apiKeyBucket: string, reply?: FastifyReply): void {
    const now = Date.now();

    if (this.buckets.size > 1000) {
      for (const [key, entry] of this.buckets) {
        if (entry.resetAt <= now) {
          this.buckets.delete(key);
        }
      }
    }

    let bucket = this.buckets.get(apiKeyBucket);
    if (!bucket || bucket.resetAt <= now) {
      bucket = { count: 0, resetAt: now + this.config.windowMs };
      this.buckets.set(apiKeyBucket, bucket);
    }

    bucket.count += 1;

    const remaining = Math.max(0, this.config.max - bucket.count);
    const retryAfterSeconds = Math.max(1, Math.ceil((bucket.resetAt - now) / 1000));

    if (reply) {
      reply.header('X-RateLimit-Limit', this.config.max);
      reply.header('X-RateLimit-Remaining', remaining);
      reply.header('X-RateLimit-Reset', Math.ceil(bucket.resetAt / 1000));
    }

    if (bucket.count > this.config.max) {
      if (reply) {
        reply.header('Retry-After', retryAfterSeconds);
      }
      throw tooManyRequests('Rate limit exceeded for API key', {
        limit: this.config.max,
        windowMs: this.config.windowMs,
        retryAfterSeconds,
      });
    }
  }
}
