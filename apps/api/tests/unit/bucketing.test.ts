import { describe, expect, it } from 'vitest';
import { getBucket, murmurHash3_x86_32 } from '../../src/evaluation/bucketing.js';

describe('murmurHash3_x86_32', () => {
  it('matches known MurmurHash3 x86 32-bit test vectors', () => {
    expect(murmurHash3_x86_32('', 0)).toBe(0x00000000);
    expect(murmurHash3_x86_32('', 1)).toBe(0x514e28b7);
    expect(murmurHash3_x86_32('', 0xffffffff)).toBe(0x81f16f39);
    expect(murmurHash3_x86_32('hello', 0)).toBe(0x248bfa47);
    expect(murmurHash3_x86_32('hello', 1)).toBe(0xbb4abcad);
    expect(murmurHash3_x86_32('hello world', 0)).toBe(0x5e928f0f);
    expect(murmurHash3_x86_32('The quick brown fox jumps over the lazy dog', 0)).toBe(0x2e4ff723);
  });

  it('handles multibyte UTF-8 strings deterministically', () => {
    const a = murmurHash3_x86_32('flag:user-🚀', 0);
    const b = murmurHash3_x86_32('flag:user-🚀', 0);
    expect(a).toBe(b);
    expect(a).toBeGreaterThanOrEqual(0);
    expect(a).toBeLessThanOrEqual(0xffffffff);
  });
});

describe('getBucket', () => {
  it('always returns an integer in 0..99 and is deterministic for the same flag and user', () => {
    for (let i = 0; i < 200; i++) {
      const userKey = `user-${i}`;
      const bucket1 = getBucket('checkout-v2', userKey);
      const bucket2 = getBucket('checkout-v2', userKey);
      expect(bucket1).toBe(bucket2);
      expect(Number.isInteger(bucket1)).toBe(true);
      expect(bucket1).toBeGreaterThanOrEqual(0);
      expect(bucket1).toBeLessThan(100);
    }
  });

  it('produces independent buckets across different flag keys for the same user', () => {
    const buckets = new Set<number>();
    for (let i = 0; i < 30; i++) {
      buckets.add(getBucket(`flag-${i}`, 'constant-user'));
    }
    expect(buckets.size).toBeGreaterThan(10);
  });

  it('keeps every original 10% user when rollout rises from 10% to 20%', () => {
    const in10: string[] = [];
    const in20 = new Set<string>();

    for (let i = 0; i < 2000; i++) {
      const userKey = `user-${i}`;
      const bucket = getBucket('monotonic-rollout', userKey);
      if (bucket < 10) in10.push(userKey);
      if (bucket < 20) in20.add(userKey);
    }

    expect(in10.length).toBeGreaterThan(100);
    for (const userKey of in10) {
      expect(in20.has(userKey)).toBe(true);
    }
  });

  it('distributes 50% rollout over 10,000 generated users between 48% and 52%', () => {
    let enabledCount = 0;
    for (let i = 0; i < 10_000; i++) {
      if (getBucket('uniformity-test', `user-${i}`) < 50) {
        enabledCount++;
      }
    }
    const percentage = (enabledCount / 10_000) * 100;
    expect(percentage).toBeGreaterThanOrEqual(48);
    expect(percentage).toBeLessThanOrEqual(52);
  });
});
