import type { Db } from '../db.js';
import { cleanupExpiredRevokedTokens } from '../services/auth.service.js';

export interface RetentionResult {
  deletedEvents: number;
  deletedRevokedTokens: number;
}

export async function runRetentionCleanup(
  db: Db,
  options: { retentionDays?: number; now?: Date } = {},
): Promise<RetentionResult> {
  const retentionDays = options.retentionDays ?? 30;
  const now = options.now ?? new Date();
  const cutoff = new Date(now.getTime() - retentionDays * 24 * 60 * 60 * 1000);

  const [eventsResult, tokensResult] = await Promise.all([
    db.evaluationEvent.deleteMany({
      where: {
        createdAt: { lt: cutoff },
      },
    }),
    cleanupExpiredRevokedTokens(db, now),
  ]);

  return {
    deletedEvents: eventsResult.count,
    deletedRevokedTokens: tokensResult.deletedCount,
  };
}

export class RetentionJob {
  private timer: ReturnType<typeof setInterval> | null = null;

  constructor(
    private readonly db: Db,
    private readonly options: {
      intervalMs: number;
      retentionDays?: number;
      onError?: (error: unknown) => void;
    },
  ) {}

  hasActiveTimer(): boolean {
    return this.timer !== null;
  }

  start(): void {
    if (this.timer !== null) return;
    this.timer = setInterval(() => {
      void this.runOnce().catch((err) => {
        this.options.onError?.(err);
      });
    }, this.options.intervalMs);
  }

  stop(): void {
    if (this.timer !== null) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  runOnce(now?: Date): Promise<RetentionResult> {
    return runRetentionCleanup(this.db, {
      retentionDays: this.options.retentionDays ?? 30,
      now,
    });
  }
}
