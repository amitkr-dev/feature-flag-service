import type { Db } from '../db.js';
import type {
  EvaluationCondition,
  EvaluationRule,
  EvaluationVariant,
  FlagConfig,
} from '../evaluation/index.js';
import type { TypedEventBus } from '../realtime/event-bus.js';

export interface CachedFlagEntry {
  flagId: string;
  key: string;
  type: 'boolean' | 'variant';
  archived: boolean;
  defaultValue: unknown;
  offVariantKey: string | null;
  state: {
    enabled: boolean;
    rolloutPercentage: number;
    version: number;
  };
  variants: EvaluationVariant[];
  rules: EvaluationRule[];
}

export interface CachedEnvironmentConfig {
  environmentId: string;
  flagsByKey: Map<string, CachedFlagEntry>;
  flagsList: CachedFlagEntry[];
}

export function toEvaluationFlagConfig(entry: CachedFlagEntry): FlagConfig {
  return {
    key: entry.key,
    type: entry.type,
    archived: entry.archived,
    defaultValue: entry.defaultValue,
    offVariantKey: entry.offVariantKey,
    enabled: entry.state.enabled,
    rolloutPercentage: entry.state.rolloutPercentage,
    variants: entry.variants,
    rules: entry.rules,
  };
}

export class ConfigCache {
  private readonly entries = new Map<string, CachedEnvironmentConfig>();
  private readonly inFlightLoads = new Map<string, Promise<CachedEnvironmentConfig>>();
  private readonly generations = new Map<string, number>();

  private readonly onFlagChanged = ({ environmentId }: { environmentId: string }) => {
    this.invalidateAndRefresh(environmentId);
  };

  private readonly onEnvironmentCreated = ({ environmentId }: { environmentId: string }) => {
    this.invalidateAndRefresh(environmentId);
  };

  private readonly onEnvironmentDeleted = ({ environmentId }: { environmentId: string }) => {
    this.drop(environmentId);
  };

  constructor(
    private readonly db: Db,
    private readonly bus: TypedEventBus,
  ) {
    this.bus.on('flag.changed', this.onFlagChanged);
    this.bus.on('environment.created', this.onEnvironmentCreated);
    this.bus.on('environment.deleted', this.onEnvironmentDeleted);
  }

  dispose(): void {
    this.bus.off('flag.changed', this.onFlagChanged);
    this.bus.off('environment.created', this.onEnvironmentCreated);
    this.bus.off('environment.deleted', this.onEnvironmentDeleted);
    this.entries.clear();
    this.inFlightLoads.clear();
  }

  has(environmentId: string): boolean {
    return this.entries.has(environmentId);
  }

  drop(environmentId: string): void {
    this.bumpGeneration(environmentId);
    this.entries.delete(environmentId);
    this.inFlightLoads.delete(environmentId);
  }

  invalidateAndRefresh(environmentId: string): void {
    this.bumpGeneration(environmentId);
    this.entries.delete(environmentId);
    this.inFlightLoads.delete(environmentId);
    void this.loadEnvironment(environmentId).catch(() => undefined);
  }

  async getEnvironmentConfig(environmentId: string): Promise<CachedEnvironmentConfig> {
    const cached = this.entries.get(environmentId);
    if (cached) {
      return cached;
    }
    return this.loadEnvironment(environmentId);
  }

  private bumpGeneration(environmentId: string): number {
    const next = (this.generations.get(environmentId) ?? 0) + 1;
    this.generations.set(environmentId, next);
    return next;
  }

  private loadEnvironment(environmentId: string): Promise<CachedEnvironmentConfig> {
    const existingLoad = this.inFlightLoads.get(environmentId);
    if (existingLoad) {
      return existingLoad;
    }

    const generationAtStart = this.generations.get(environmentId) ?? 0;

    const loadPromise = this.fetchEnvironmentFromDb(environmentId)
      .then((config) => {
        if ((this.generations.get(environmentId) ?? 0) === generationAtStart) {
          this.entries.set(environmentId, config);
        }
        return config;
      })
      .finally(() => {
        if (this.inFlightLoads.get(environmentId) === loadPromise) {
          this.inFlightLoads.delete(environmentId);
        }
      });

    this.inFlightLoads.set(environmentId, loadPromise);
    return loadPromise;
  }

  private async fetchEnvironmentFromDb(environmentId: string): Promise<CachedEnvironmentConfig> {
    const states = await this.db.flagState.findMany({
      where: {
        environmentId,
        flag: { archived: false },
      },
      include: {
        flag: {
          include: {
            variants: { orderBy: { key: 'asc' } },
          },
        },
        rules: { orderBy: { priority: 'asc' } },
      },
      orderBy: { flag: { key: 'asc' } },
    });

    const flagsByKey = new Map<string, CachedFlagEntry>();
    const flagsList: CachedFlagEntry[] = [];

    for (const row of states) {
      const entry: CachedFlagEntry = {
        flagId: row.flag.id,
        key: row.flag.key,
        type: row.flag.type,
        archived: row.flag.archived,
        defaultValue: row.flag.defaultValue,
        offVariantKey: row.flag.offVariantKey,
        state: {
          enabled: row.enabled,
          rolloutPercentage: row.rolloutPercentage,
          version: row.version,
        },
        variants: row.flag.variants.map((v) => ({
          key: v.key,
          value: v.value,
          weight: v.weight,
        })),
        rules: row.rules.map((r) => ({
          priority: r.priority,
          conditions: Array.isArray(r.conditions) ? (r.conditions as EvaluationCondition[]) : [],
          serveValue: r.serveValue,
          serveVariant: r.serveVariant,
          rolloutPercentage: r.rolloutPercentage,
        })),
      };

      flagsByKey.set(entry.key, entry);
      flagsList.push(entry);
    }

    return {
      environmentId,
      flagsByKey,
      flagsList,
    };
  }
}
