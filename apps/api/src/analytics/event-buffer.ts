import crypto from 'node:crypto';
import { Prisma } from '@prisma/client';
import type { Db } from '../db.js';

export interface BufferedEvaluationEvent {
  flagId: string;
  environmentId: string;
  userKey: string;
  result: unknown;
  variant: string | null;
  reason: string;
  createdAt: Date;
}

export interface EventBufferOptions {
  sampleRate: number;
  flushIntervalMs: number;
  batchSize?: number;
  maxBufferSize?: number;
  randomFn?: () => number;
  onError?: (error: unknown) => void;
}

export function hashAnalyticsUserKey(userKey?: string): string {
  return crypto
    .createHash('sha256')
    .update(userKey ?? '')
    .digest('hex');
}

function toInputJson(value: unknown): Prisma.InputJsonValue {
  if (value === null || value === undefined) {
    return Prisma.JsonNull as unknown as Prisma.InputJsonValue;
  }
  return value as Prisma.InputJsonValue;
}

export class AnalyticsEventBuffer {
  private readonly buffer: BufferedEvaluationEvent[] = [];
  private readonly batchSize: number;
  private readonly maxBufferSize: number;
  private readonly randomFn: () => number;
  private flushTimer: ReturnType<typeof setInterval> | null = null;
  private activeFlush: Promise<void> | null = null;

  constructor(
    private readonly db: Db,
    private readonly options: EventBufferOptions,
  ) {
    this.batchSize = options.batchSize ?? 500;
    this.maxBufferSize = options.maxBufferSize ?? 5000;
    this.randomFn = options.randomFn ?? Math.random;
  }

  size(): number {
    return this.buffer.length;
  }

  hasActiveTimer(): boolean {
    return this.flushTimer !== null;
  }

  start(): void {
    if (this.flushTimer !== null) return;
    this.flushTimer = setInterval(() => {
      void this.flush();
    }, this.options.flushIntervalMs);
  }

  async stop(): Promise<void> {
    if (this.flushTimer !== null) {
      clearInterval(this.flushTimer);
      this.flushTimer = null;
    }
    await this.flush();
  }

  enqueue(input: {
    flagId: string;
    environmentId: string;
    rawUserKey?: string;
    result: unknown;
    variant: string | null;
    reason: string;
    timestamp?: Date;
  }): boolean {
    if (this.options.sampleRate <= 0) {
      return false;
    }
    if (this.options.sampleRate < 1 && this.randomFn() >= this.options.sampleRate) {
      return false;
    }

    if (this.buffer.length >= this.maxBufferSize) {
      this.buffer.shift();
      this.options.onError?.(
        new Error(`Analytics buffer reached cap (${this.maxBufferSize}); dropping oldest event`),
      );
    }

    this.buffer.push({
      flagId: input.flagId,
      environmentId: input.environmentId,
      userKey: hashAnalyticsUserKey(input.rawUserKey),
      result: input.result,
      variant: input.variant,
      reason: input.reason,
      createdAt: input.timestamp ?? new Date(),
    });

    if (this.buffer.length >= this.batchSize) {
      void this.flush();
    }

    return true;
  }

  async flush(): Promise<void> {
    if (this.activeFlush) {
      await this.activeFlush;
      if (this.buffer.length === 0) return;
    }

    const run = this.drainBuffer();
    this.activeFlush = run;
    try {
      await run;
    } finally {
      if (this.activeFlush === run) {
        this.activeFlush = null;
      }
    }
  }

  private async drainBuffer(): Promise<void> {
    while (this.buffer.length > 0) {
      const batch = this.buffer.splice(0, this.batchSize);
      await this.writeBatchWithRetry(batch);
    }
  }

  private async writeBatchWithRetry(batch: BufferedEvaluationEvent[]): Promise<void> {
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        await this.db.evaluationEvent.createMany({
          data: batch.map((event) => ({
            flagId: event.flagId,
            environmentId: event.environmentId,
            userKey: event.userKey,
            result: toInputJson(event.result),
            variant: event.variant,
            reason: event.reason,
            createdAt: event.createdAt,
          })),
        });
        return;
      } catch (err) {
        if (attempt === 1) {
          this.options.onError?.(err);
        }
      }
    }
  }
}
