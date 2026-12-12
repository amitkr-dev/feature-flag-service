import { FlagCache } from './cache.js';
import { Poller } from './poller.js';
import { resolveStorage } from './storage.js';
import { openFlagStream, type FlagUpdatedPayload, type SseConnection } from './stream.js';
import type {
  ChangeListener,
  ClientOptions,
  ConnectionStatus,
  EvaluatedFlag,
  EvaluationUser,
  FeatureFlagClient,
  FlagChangeEvent,
  FlagDetail,
  StatusListener,
} from './types.js';

interface EvaluateAllResponse {
  flags: Record<string, EvaluatedFlag>;
}

interface EvaluateSingleResponse {
  value: unknown;
  variant: string | null;
  reason: string;
}

export function createClient(options: ClientOptions): FeatureFlagClient {
  const baseUrl = options.baseUrl.replace(/\/+$/, '');
  const apiKey = options.apiKey;
  const defaults = options.defaults ?? {};
  const pollIntervalMs = options.pollIntervalMs ?? 30_000;
  const timeoutMs = options.timeoutMs ?? 5_000;
  const reconnectBaseMs = options.reconnectBaseMs ?? 500;
  const reconnectMaxMs = options.reconnectMaxMs ?? 30_000;
  const maxStreamFailuresBeforePoll = options.maxStreamFailuresBeforePoll ?? 3;
  const fetchFn = options.fetch ?? globalThis.fetch.bind(globalThis);

  const cache = new FlagCache();
  const storage = resolveStorage(options);
  const listeners = new Set<ChangeListener>();
  const statusListeners = new Set<StatusListener>();

  let currentUser: EvaluationUser = options.user ? { ...options.user } : {};
  let closed = false;
  let status: ConnectionStatus = 'connecting';
  let streamConn: SseConnection | null = null;
  let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  let consecutiveStreamFailures = 0;

  function setStatus(next: ConnectionStatus): void {
    if (status === next) return;
    status = next;
    for (const listener of [...statusListeners]) {
      try {
        listener(next);
      } catch {
        // Never let user status listeners break SDK behavior.
      }
    }
  }

  const poller = new Poller(pollIntervalMs, async () => {
    if (closed) return;
    const ok = await refreshAll({ emitChanges: true });
    if (closed) return;
    if (ok) {
      if (status !== 'live') {
        setStatus('polling');
      }
      if (!streamConn && !reconnectTimer) {
        connectStream();
      }
    } else if (status !== 'live') {
      setStatus('offline');
    }
  });

  function notifyListeners(events: FlagChangeEvent[]): void {
    for (const event of events) {
      for (const listener of [...listeners]) {
        try {
          listener(event);
        } catch {
          // Never let a user listener break SDK state updates.
        }
      }
    }
  }

  async function fetchWithTimeout(url: string, init: RequestInit): Promise<Response> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      return await fetchFn(url, { ...init, signal: controller.signal });
    } finally {
      clearTimeout(timer);
    }
  }

  async function persistCache(): Promise<void> {
    if (!storage) return;
    await storage.save(cache.snapshot());
  }

  async function refreshAll(opts: {
    allowSameVersionUpdate?: boolean;
    emitChanges?: boolean;
  }): Promise<boolean> {
    try {
      const response = await fetchWithTimeout(`${baseUrl}/v1/evaluate/all`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-API-Key': apiKey,
        },
        body: JSON.stringify({ user: currentUser }),
      });

      if (!response.ok) {
        return false;
      }

      const payload = (await response.json()) as Partial<EvaluateAllResponse>;
      if (!payload || typeof payload.flags !== 'object' || payload.flags === null) {
        return false;
      }

      const changes = cache.applyAll(payload.flags, opts);
      await persistCache();
      if (opts.emitChanges && changes.length > 0) {
        notifyListeners(changes);
      }
      return true;
    } catch {
      return false;
    }
  }

  async function handleFlagUpdated(payload: FlagUpdatedPayload): Promise<void> {
    if (closed) return;

    const existing = cache.get(payload.flagKey);
    if (existing && payload.version < existing.version) {
      return;
    }

    try {
      const response = await fetchWithTimeout(`${baseUrl}/v1/evaluate`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-API-Key': apiKey,
        },
        body: JSON.stringify({
          flagKey: payload.flagKey,
          user: currentUser,
          defaultValue: defaults[payload.flagKey],
        }),
      });

      if (response.status === 404) {
        await refreshAll({ emitChanges: true });
        return;
      }
      if (!response.ok || closed) {
        return;
      }

      const result = (await response.json()) as EvaluateSingleResponse;
      const change = cache.applyOne(payload.flagKey, {
        value: result.value,
        variant: result.variant,
        reason: result.reason,
        version: payload.version,
      });

      await persistCache();
      if (change) {
        notifyListeners([change]);
      }
    } catch {
      // Retain last known cache if refresh fails.
    }
  }

  function scheduleReconnect(): void {
    if (closed || reconnectTimer !== null) return;

    consecutiveStreamFailures += 1;
    if (consecutiveStreamFailures >= maxStreamFailuresBeforePoll) {
      setStatus(cache.size() > 0 ? 'polling' : 'offline');
      poller.start();
      return;
    }
    setStatus('connecting');

    const expDelay = Math.min(
      reconnectMaxMs,
      reconnectBaseMs * Math.pow(2, consecutiveStreamFailures - 1),
    );
    const jitterMultiplier = 0.8 + Math.random() * 0.4;
    const delayMs = Math.max(1, Math.round(expDelay * jitterMultiplier));

    reconnectTimer = setTimeout(() => {
      reconnectTimer = null;
      if (!closed) {
        connectStream();
      }
    }, delayMs);
  }

  function connectStream(): void {
    if (closed || streamConn !== null) return;

    streamConn = openFlagStream({
      baseUrl,
      apiKey,
      fetchFn,
      EventSourceCtor: options.EventSource,
      onConnected: () => {
        if (closed) return;
        consecutiveStreamFailures = 0;
        poller.stop();
        setStatus('live');
      },
      onFlagUpdated: (payload) => {
        void handleFlagUpdated(payload);
      },
      onDisconnect: () => {
        streamConn = null;
        if (!closed) {
          scheduleReconnect();
        }
      },
    });
  }

  const readyPromise = (async () => {
    if (storage) {
      const persisted = await storage.load();
      if (persisted && !closed) {
        cache.hydrateFromStorage(persisted);
      }
    }

    if (closed) return;
    const initialOk = await refreshAll({ emitChanges: false });
    if (!initialOk && !closed) {
      setStatus('offline');
    }

    if (!closed) {
      connectStream();
    }
  })();

  return {
    ready(): Promise<void> {
      return readyPromise;
    },

    isEnabled(flagKey: string, defaultValue = false): boolean {
      try {
        const cached = cache.get(flagKey);
        if (cached && typeof cached.value === 'boolean') {
          return cached.value;
        }
        const configuredDefault = defaults[flagKey];
        if (typeof configuredDefault === 'boolean') {
          return configuredDefault;
        }
        return Boolean(defaultValue);
      } catch {
        return Boolean(defaultValue);
      }
    },

    getVariant<T = unknown>(flagKey: string, defaultValue?: T): T {
      try {
        const cached = cache.get(flagKey);
        if (cached && cached.value !== undefined) {
          return cached.value as T;
        }
        const configuredDefault = defaults[flagKey];
        if (configuredDefault !== undefined) {
          return configuredDefault as T;
        }
        return defaultValue as T;
      } catch {
        return defaultValue as T;
      }
    },

    getFlagDetail<T = unknown>(flagKey: string, defaultValue?: T): FlagDetail<T> {
      try {
        const cached = cache.get(flagKey);
        if (cached && cached.value !== undefined) {
          return {
            value: cached.value as T,
            variant: cached.variant,
            reason: cached.reason,
            version: cached.version,
          };
        }
        const configuredDefault = defaults[flagKey];
        if (configuredDefault !== undefined) {
          return {
            value: configuredDefault as T,
            variant: null,
            reason: 'DEFAULT',
            version: null,
          };
        }
        return {
          value: defaultValue as T,
          variant: null,
          reason: 'DEFAULT',
          version: null,
        };
      } catch {
        return {
          value: defaultValue as T,
          variant: null,
          reason: 'DEFAULT',
          version: null,
        };
      }
    },

    getStatus(): ConnectionStatus {
      return status;
    },

    onStatusChange(listener: StatusListener): () => void {
      statusListeners.add(listener);
      return () => {
        statusListeners.delete(listener);
      };
    },

    onChange(listener: ChangeListener): () => void {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },

    async setUser(user: EvaluationUser): Promise<void> {
      if (closed) return;
      currentUser = { ...user };
      await refreshAll({ allowSameVersionUpdate: true, emitChanges: true });
    },

    close(): void {
      if (closed) return;
      closed = true;
      setStatus('offline');
      if (reconnectTimer !== null) {
        clearTimeout(reconnectTimer);
        reconnectTimer = null;
      }
      poller.stop();
      streamConn?.close();
      streamConn = null;
      listeners.clear();
      statusListeners.clear();
    },
  };
}
