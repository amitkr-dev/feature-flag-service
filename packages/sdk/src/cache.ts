import type { EvaluatedFlag, FlagChangeEvent } from './types.js';

function valuesEqual(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== typeof b || a === null || b === null) return false;
  if (typeof a === 'object') {
    try {
      return JSON.stringify(a) === JSON.stringify(b);
    } catch {
      return false;
    }
  }
  return false;
}

export class FlagCache {
  private readonly flags = new Map<string, EvaluatedFlag>();

  get(flagKey: string): EvaluatedFlag | undefined {
    return this.flags.get(flagKey);
  }

  size(): number {
    return this.flags.size;
  }

  snapshot(): Record<string, EvaluatedFlag> {
    const out: Record<string, EvaluatedFlag> = {};
    for (const [key, entry] of this.flags) {
      out[key] = entry;
    }
    return out;
  }

  hydrateFromStorage(stored: Record<string, EvaluatedFlag>): void {
    for (const [key, entry] of Object.entries(stored)) {
      if (!entry || typeof entry !== 'object') continue;
      const existing = this.flags.get(key);
      if (!existing || entry.version > existing.version) {
        this.flags.set(key, entry);
      }
    }
  }

  applyOne(flagKey: string, incoming: EvaluatedFlag): FlagChangeEvent | null {
    const existing = this.flags.get(flagKey);
    if (existing && incoming.version < existing.version) {
      return null;
    }

    this.flags.set(flagKey, incoming);

    if (
      !existing ||
      !valuesEqual(existing.value, incoming.value) ||
      existing.variant !== incoming.variant
    ) {
      return {
        flagKey,
        value: incoming.value,
        previousValue: existing?.value,
        variant: incoming.variant,
      };
    }

    return null;
  }

  applyAll(
    incomingFlags: Record<string, EvaluatedFlag>,
    options: { allowSameVersionUpdate?: boolean; emitChanges?: boolean } = {},
  ): FlagChangeEvent[] {
    const changes: FlagChangeEvent[] = [];

    for (const [flagKey, incoming] of Object.entries(incomingFlags)) {
      const existing = this.flags.get(flagKey);
      if (!options.allowSameVersionUpdate && existing && incoming.version < existing.version) {
        continue;
      }

      const changed =
        !existing ||
        !valuesEqual(existing.value, incoming.value) ||
        existing.variant !== incoming.variant;

      this.flags.set(flagKey, incoming);

      if (options.emitChanges && changed) {
        changes.push({
          flagKey,
          value: incoming.value,
          previousValue: existing?.value,
          variant: incoming.variant,
        });
      }
    }

    return changes;
  }
}
