import { tooManyRequests } from '../utils/errors.js';

export interface SseClient {
  id: string;
  environmentId: string;
  apiKeyId: string;
  send: (chunk: string) => void;
  close: () => void;
  isWritable: () => boolean;
}

export interface SseRegistryOptions {
  heartbeatMs: number;
  maxConnectionsPerKey: number;
}

export function formatSseEvent(eventName: string, data: unknown): string {
  return `event: ${eventName}\ndata: ${JSON.stringify(data)}\n\n`;
}

export class SseRegistry {
  private readonly clientsByEnv = new Map<string, Set<SseClient>>();
  private readonly countByApiKey = new Map<string, number>();
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null;

  constructor(private readonly options: SseRegistryOptions) {}

  canAccept(apiKeyId: string): boolean {
    return (this.countByApiKey.get(apiKeyId) ?? 0) < this.options.maxConnectionsPerKey;
  }

  add(client: SseClient): void {
    const currentKeyCount = this.countByApiKey.get(client.apiKeyId) ?? 0;
    if (currentKeyCount >= this.options.maxConnectionsPerKey) {
      throw tooManyRequests('Maximum SSE connections exceeded for API key', {
        limit: this.options.maxConnectionsPerKey,
      });
    }

    let envSet = this.clientsByEnv.get(client.environmentId);
    if (!envSet) {
      envSet = new Set<SseClient>();
      this.clientsByEnv.set(client.environmentId, envSet);
    }
    envSet.add(client);
    this.countByApiKey.set(client.apiKeyId, currentKeyCount + 1);
    this.ensureHeartbeatStarted();
  }

  remove(client: SseClient): void {
    const envSet = this.clientsByEnv.get(client.environmentId);
    if (envSet && envSet.delete(client)) {
      if (envSet.size === 0) {
        this.clientsByEnv.delete(client.environmentId);
      }

      const keyCount = this.countByApiKey.get(client.apiKeyId) ?? 0;
      if (keyCount <= 1) {
        this.countByApiKey.delete(client.apiKeyId);
      } else {
        this.countByApiKey.set(client.apiKeyId, keyCount - 1);
      }
    }

    if (this.count() === 0) {
      this.stopHeartbeat();
    }
  }

  broadcast(environmentId: string, eventName: string, data: unknown): void {
    const envSet = this.clientsByEnv.get(environmentId);
    if (!envSet || envSet.size === 0) {
      return;
    }

    const payload = formatSseEvent(eventName, data);
    for (const client of [...envSet]) {
      this.safeSend(client, payload);
    }
  }

  closeEnvironment(environmentId: string, eventName?: string, data?: unknown): void {
    const envSet = this.clientsByEnv.get(environmentId);
    if (!envSet || envSet.size === 0) {
      return;
    }

    if (eventName) {
      this.broadcast(environmentId, eventName, data);
    }

    for (const client of [...envSet]) {
      this.remove(client);
      try {
        client.close();
      } catch {
        // Ignore errors closing disconnected sockets.
      }
    }
  }

  closeAll(): void {
    this.stopHeartbeat();
    for (const envSet of [...this.clientsByEnv.values()]) {
      for (const client of [...envSet]) {
        try {
          client.close();
        } catch {
          // Ignore errors closing disconnected sockets.
        }
      }
    }
    this.clientsByEnv.clear();
    this.countByApiKey.clear();
  }

  count(environmentId?: string): number {
    if (environmentId !== undefined) {
      return this.clientsByEnv.get(environmentId)?.size ?? 0;
    }
    let total = 0;
    for (const envSet of this.clientsByEnv.values()) {
      total += envSet.size;
    }
    return total;
  }

  hasActiveHeartbeat(): boolean {
    return this.heartbeatTimer !== null;
  }

  private safeSend(client: SseClient, chunk: string): void {
    if (!client.isWritable()) {
      this.remove(client);
      return;
    }
    try {
      client.send(chunk);
    } catch {
      this.remove(client);
    }
  }

  private ensureHeartbeatStarted(): void {
    if (this.heartbeatTimer !== null) {
      return;
    }
    this.heartbeatTimer = setInterval(() => {
      for (const envSet of [...this.clientsByEnv.values()]) {
        for (const client of [...envSet]) {
          this.safeSend(client, ': ping\n\n');
        }
      }
    }, this.options.heartbeatMs);
  }

  private stopHeartbeat(): void {
    if (this.heartbeatTimer !== null) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
  }
}
