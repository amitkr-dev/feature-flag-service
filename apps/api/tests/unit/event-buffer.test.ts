import { describe, expect, it, vi } from 'vitest';
import { AnalyticsEventBuffer, hashAnalyticsUserKey } from '../../src/analytics/event-buffer.js';
import type { Db } from '../../src/db.js';

function createMockDb(
  impl?: (args: { data: Array<{ userKey: string }> }) => Promise<{ count: number }>,
) {
  const createMany = vi.fn(impl ?? (async () => ({ count: 0 })));
  return {
    db: {
      evaluationEvent: { createMany },
    } as unknown as Db,
    createMany,
  };
}

describe('AnalyticsEventBuffer', () => {
  it('batches at batchSize and hashes userKey with SHA-256', async () => {
    const { db, createMany } = createMockDb();
    const buffer = new AnalyticsEventBuffer(db, {
      sampleRate: 1,
      flushIntervalMs: 60_000,
      batchSize: 3,
      maxBufferSize: 100,
    });

    buffer.enqueue({
      flagId: 'f1',
      environmentId: 'e1',
      rawUserKey: 'user-secret-42',
      result: true,
      variant: null,
      reason: 'ROLLOUT',
    });
    buffer.enqueue({
      flagId: 'f1',
      environmentId: 'e1',
      rawUserKey: 'user-2',
      result: false,
      variant: null,
      reason: 'DEFAULT',
    });
    expect(createMany).not.toHaveBeenCalled();

    // 3rd event hits batchSize and triggers single createMany flush.
    buffer.enqueue({
      flagId: 'f1',
      environmentId: 'e1',
      rawUserKey: 'user-3',
      result: true,
      variant: null,
      reason: 'RULE_MATCH',
    });

    await buffer.stop();
    expect(createMany).toHaveBeenCalledTimes(1);
    const firstArg = createMany.mock.calls[0]?.[0] as { data: Array<{ userKey: string }> };
    expect(firstArg.data).toHaveLength(3);
    expect(firstArg.data[0]?.userKey).toBe(hashAnalyticsUserKey('user-secret-42'));
    expect(firstArg.data[0]?.userKey).not.toBe('user-secret-42');
  });

  it('flushes buffered events on interval and clears timer on stop()', async () => {
    const { db, createMany } = createMockDb();
    const buffer = new AnalyticsEventBuffer(db, {
      sampleRate: 1,
      flushIntervalMs: 30,
      batchSize: 500,
    });

    buffer.start();
    expect(buffer.hasActiveTimer()).toBe(true);

    buffer.enqueue({
      flagId: 'f1',
      environmentId: 'e1',
      rawUserKey: 'u1',
      result: true,
      variant: null,
      reason: 'ROLLOUT',
    });

    await new Promise((r) => setTimeout(r, 90));
    expect(createMany).toHaveBeenCalledTimes(1);

    await buffer.stop();
    expect(buffer.hasActiveTimer()).toBe(false);
  });

  it('respects ANALYTICS_SAMPLE_RATE', async () => {
    const { db, createMany } = createMockDb();
    const disabled = new AnalyticsEventBuffer(db, {
      sampleRate: 0,
      flushIntervalMs: 60_000,
    });
    expect(
      disabled.enqueue({
        flagId: 'f1',
        environmentId: 'e1',
        rawUserKey: 'u1',
        result: true,
        variant: null,
        reason: 'ROLLOUT',
      }),
    ).toBe(false);
    expect(disabled.size()).toBe(0);

    const draws = [0.1, 0.9, 0.2, 0.8];
    let idx = 0;
    const sampled = new AnalyticsEventBuffer(db, {
      sampleRate: 0.5,
      flushIntervalMs: 60_000,
      randomFn: () => draws[idx++] ?? 0.9,
    });

    for (let i = 0; i < 4; i++) {
      sampled.enqueue({
        flagId: 'f1',
        environmentId: 'e1',
        rawUserKey: `u-${i}`,
        result: true,
        variant: null,
        reason: 'ROLLOUT',
      });
    }

    await sampled.stop();
    expect(createMany).toHaveBeenCalledTimes(1);
    const call = createMany.mock.calls[0]?.[0] as { data: unknown[] };
    expect(call.data).toHaveLength(2);
  });

  it('isolates DB write failures (retries once, logs, never throws) and caps buffer size', async () => {
    const errors: unknown[] = [];
    const { db, createMany } = createMockDb(async () => {
      throw new Error('db write failed');
    });

    const buffer = new AnalyticsEventBuffer(db, {
      sampleRate: 1,
      flushIntervalMs: 60_000,
      batchSize: 500,
      maxBufferSize: 3,
      onError: (err) => errors.push(err),
    });

    for (let i = 0; i < 5; i++) {
      buffer.enqueue({
        flagId: 'f1',
        environmentId: 'e1',
        rawUserKey: `u-${i}`,
        result: true,
        variant: null,
        reason: 'ROLLOUT',
      });
    }

    expect(buffer.size()).toBe(3);
    await expect(buffer.flush()).resolves.toBeUndefined();
    // 1 initial attempt + 1 retry = 2 calls, then dropped cleanly.
    expect(createMany).toHaveBeenCalledTimes(2);
    expect(buffer.size()).toBe(0);
    expect(errors.length).toBeGreaterThanOrEqual(1);
  });
});
