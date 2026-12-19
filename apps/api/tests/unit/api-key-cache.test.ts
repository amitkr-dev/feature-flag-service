import { describe, expect, it } from 'vitest';
import { ApiKeyCache } from '../../src/cache/api-key-cache.js';
import type { VerifiedApiKeyContext } from '../../src/services/api-key.service.js';

function ctx(id: string, type: VerifiedApiKeyContext['type'] = 'server'): VerifiedApiKeyContext {
  return {
    apiKeyId: id,
    environmentId: 'env-1',
    environmentKey: 'production',
    projectId: 'proj-1',
    type,
  };
}

function makeCache(overrides: { ttlMs?: number; maxEntries?: number; touchIntervalMs?: number }) {
  let time = 1_000;
  const cache = new ApiKeyCache({ ttlMs: 30_000, ...overrides, now: () => time });
  return {
    cache,
    advance: (ms: number) => {
      time += ms;
    },
  };
}

describe('ApiKeyCache', () => {
  it('returns cached contexts until the TTL expires', () => {
    const { cache, advance } = makeCache({ ttlMs: 1000 });
    cache.set('hash-a', ctx('a'), cache.epoch);

    expect(cache.get('hash-a')?.apiKeyId).toBe('a');
    advance(999);
    expect(cache.get('hash-a')).toBeDefined();
    advance(1);
    expect(cache.get('hash-a')).toBeUndefined();
    expect(cache.size).toBe(0);
  });

  it('does nothing when ttlMs is 0 (caching disabled)', () => {
    const { cache } = makeCache({ ttlMs: 0 });
    cache.set('hash-a', ctx('a'), cache.epoch);
    expect(cache.get('hash-a')).toBeUndefined();
    expect(cache.size).toBe(0);
  });

  it('invalidateKey removes every entry for that key id and keeps others', () => {
    const { cache } = makeCache({});
    cache.set('hash-a', ctx('a'), cache.epoch);
    cache.set('hash-b', ctx('b'), cache.epoch);

    cache.invalidateKey('a');

    expect(cache.get('hash-a')).toBeUndefined();
    expect(cache.get('hash-b')?.apiKeyId).toBe('b');
  });

  it('ignores a set() from a lookup that started before an invalidation', () => {
    const { cache } = makeCache({});
    const epochAtLookup = cache.epoch; // slow lookup begins and reads the old (active) record
    cache.invalidateKey('a'); // key is revoked while the lookup is in flight
    cache.set('hash-a', ctx('a'), epochAtLookup); // lookup finishes and tries to cache it

    expect(cache.get('hash-a')).toBeUndefined();
  });

  it('clear() empties the cache and also blocks stale in-flight inserts', () => {
    const { cache } = makeCache({});
    cache.set('hash-a', ctx('a'), cache.epoch);
    const staleEpoch = cache.epoch;

    cache.clear();
    cache.set('hash-b', ctx('b'), staleEpoch);

    expect(cache.size).toBe(0);
  });

  it('evicts the oldest entry when maxEntries is reached', () => {
    const { cache } = makeCache({ maxEntries: 2 });
    cache.set('hash-a', ctx('a'), cache.epoch);
    cache.set('hash-b', ctx('b'), cache.epoch);
    cache.set('hash-c', ctx('c'), cache.epoch);

    expect(cache.size).toBe(2);
    expect(cache.get('hash-a')).toBeUndefined();
    expect(cache.get('hash-b')).toBeDefined();
    expect(cache.get('hash-c')).toBeDefined();
  });

  it('shouldTouch allows one lastUsedAt write per interval per key', () => {
    const { cache, advance } = makeCache({ touchIntervalMs: 60_000 });

    expect(cache.shouldTouch('a')).toBe(true);
    expect(cache.shouldTouch('a')).toBe(false);
    expect(cache.shouldTouch('b')).toBe(true); // other keys are independent
    advance(59_999);
    expect(cache.shouldTouch('a')).toBe(false);
    advance(1);
    expect(cache.shouldTouch('a')).toBe(true);
  });

  it('stores a frozen copy so callers cannot mutate cached state', () => {
    const { cache } = makeCache({});
    const original = ctx('a');
    cache.set('hash-a', original, cache.epoch);
    original.environmentKey = 'tampered';

    const cached = cache.get('hash-a');
    expect(cached?.environmentKey).toBe('production');
    expect(Object.isFrozen(cached)).toBe(true);
  });
});
