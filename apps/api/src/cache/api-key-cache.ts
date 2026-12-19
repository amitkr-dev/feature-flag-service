import type { VerifiedApiKeyContext } from '../services/api-key.service.js';

interface CacheEntry {
  context: VerifiedApiKeyContext;
  expiresAt: number;
}

export interface ApiKeyCacheOptions {
  /** How long a verified key stays cached. 0 disables caching. */
  ttlMs: number;
  /** Upper bound on cached keys; the oldest entry is evicted first. */
  maxEntries?: number;
  /** Minimum time between `lastUsedAt` writes for the same key. */
  touchIntervalMs?: number;
  /** Injectable clock for tests. */
  now?: () => number;
}

/**
 * In-process cache of verified SDK API keys, keyed by the key's SHA-256 hash.
 *
 * It removes the per-request database lookup on the SDK hot path. Correctness rules:
 *  - Only successful lookups are cached (failures always go to the database).
 *  - Revoking a key, or deleting a project/environment, invalidates entries immediately.
 *  - `epoch` guards against a slow in-flight lookup re-inserting a key that was
 *    invalidated while the lookup was running (same idea as ConfigCache's generation).
 *  - Entries also expire after `ttlMs`, which bounds staleness if anything is missed.
 *
 * Like ConfigCache, this is per-process. With several API instances, a revoke only
 * invalidates the local instance; other instances honour it within `ttlMs`.
 */
export class ApiKeyCache {
  private readonly entries = new Map<string, CacheEntry>();
  private readonly lastTouched = new Map<string, number>();
  private readonly ttlMs: number;
  private readonly maxEntries: number;
  private readonly touchIntervalMs: number;
  private readonly now: () => number;
  private currentEpoch = 0;

  constructor(options: ApiKeyCacheOptions) {
    this.ttlMs = Math.max(0, options.ttlMs);
    this.maxEntries = options.maxEntries ?? 10_000;
    this.touchIntervalMs = options.touchIntervalMs ?? 60_000;
    this.now = options.now ?? Date.now;
  }

  /** Read this before a database lookup and pass it to `set` afterwards. */
  get epoch(): number {
    return this.currentEpoch;
  }

  get size(): number {
    return this.entries.size;
  }

  get(keyHash: string): VerifiedApiKeyContext | undefined {
    const entry = this.entries.get(keyHash);
    if (!entry) return undefined;
    if (entry.expiresAt <= this.now()) {
      this.entries.delete(keyHash);
      return undefined;
    }
    return entry.context;
  }

  set(keyHash: string, context: VerifiedApiKeyContext, epochAtLookup: number): void {
    if (this.ttlMs === 0 || epochAtLookup !== this.currentEpoch) return;

    if (!this.entries.has(keyHash) && this.entries.size >= this.maxEntries) {
      const oldest = this.entries.keys().next();
      if (!oldest.done) this.entries.delete(oldest.value);
    }
    this.entries.set(keyHash, {
      context: Object.freeze({ ...context }),
      expiresAt: this.now() + this.ttlMs,
    });
  }

  /** Drop every cached entry for one API key (used on revoke). */
  invalidateKey(apiKeyId: string): void {
    this.currentEpoch += 1;
    for (const [hash, entry] of this.entries) {
      if (entry.context.apiKeyId === apiKeyId) this.entries.delete(hash);
    }
    this.lastTouched.delete(apiKeyId);
  }

  /** Drop everything (used when a project or environment is deleted). */
  clear(): void {
    this.currentEpoch += 1;
    this.entries.clear();
    this.lastTouched.clear();
  }

  /**
   * True at most once per `touchIntervalMs` for a given key, so `lastUsedAt`
   * is updated roughly once a minute instead of on every request.
   */
  shouldTouch(apiKeyId: string): boolean {
    const now = this.now();
    const last = this.lastTouched.get(apiKeyId);
    if (last !== undefined && now - last < this.touchIntervalMs) return false;

    if (this.lastTouched.size >= this.maxEntries) this.lastTouched.clear();
    this.lastTouched.set(apiKeyId, now);
    return true;
  }
}

function readTtlMs(): number {
  const raw = process.env.API_KEY_CACHE_TTL_MS;
  if (raw === undefined || raw.trim() === '') return 30_000;
  const parsed = Number(raw);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : 30_000;
}

/** Shared instance used by the API key service. Set API_KEY_CACHE_TTL_MS=0 to disable. */
export const apiKeyCache = new ApiKeyCache({ ttlMs: readTtlMs() });
