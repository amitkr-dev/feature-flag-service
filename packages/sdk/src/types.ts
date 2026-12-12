export interface EvaluationUser {
  key?: string;
  attributes?: Record<string, unknown>;
}

export interface EvaluatedFlag {
  value: unknown;
  variant: string | null;
  reason: string;
  version: number;
}

export interface FlagDetail<T = unknown> {
  value: T;
  variant: string | null;
  reason: string;
  version: number | null;
}

export type ConnectionStatus = 'connecting' | 'live' | 'polling' | 'offline';

export type StatusListener = (status: ConnectionStatus) => void;

export interface FlagChangeEvent {
  flagKey: string;
  value: unknown;
  previousValue: unknown;
  variant: string | null;
}

export type ChangeListener = (event: FlagChangeEvent) => void;

export interface StorageAdapter {
  load(): Promise<Record<string, EvaluatedFlag> | null>;
  save(flags: Record<string, EvaluatedFlag>): Promise<void>;
}

export interface EventSourceLike {
  addEventListener(type: string, listener: (event: { data: string }) => void): void;
  onerror: ((event: unknown) => void) | null;
  close(): void;
}

export type EventSourceConstructor = new (url: string) => EventSourceLike;

export interface ClientOptions {
  baseUrl: string;
  apiKey: string;
  user?: EvaluationUser;
  defaults?: Record<string, unknown>;
  pollIntervalMs?: number;
  timeoutMs?: number;
  reconnectBaseMs?: number;
  reconnectMaxMs?: number;
  maxStreamFailuresBeforePoll?: number;
  storage?: StorageAdapter | false;
  cacheKey?: string;
  cacheFilePath?: string;
  fetch?: typeof globalThis.fetch;
  EventSource?: EventSourceConstructor;
}

export interface FeatureFlagClient {
  ready(): Promise<void>;
  isEnabled(flagKey: string, defaultValue?: boolean): boolean;
  getVariant<T = unknown>(flagKey: string, defaultValue?: T): T;
  getFlagDetail<T = unknown>(flagKey: string, defaultValue?: T): FlagDetail<T>;
  getStatus(): ConnectionStatus;
  onStatusChange(listener: StatusListener): () => void;
  onChange(listener: ChangeListener): () => void;
  setUser(user: EvaluationUser): Promise<void>;
  close(): void;
}
