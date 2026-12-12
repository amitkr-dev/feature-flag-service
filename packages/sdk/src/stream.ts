import type { EventSourceConstructor, EventSourceLike } from './types.js';

export interface FlagUpdatedPayload {
  flagKey: string;
  version: number;
}

export interface StreamHandlers {
  baseUrl: string;
  apiKey: string;
  fetchFn: typeof globalThis.fetch;
  EventSourceCtor?: EventSourceConstructor;
  onConnected: () => void;
  onFlagUpdated: (payload: FlagUpdatedPayload) => void;
  onDisconnect: (error?: unknown) => void;
}

export interface SseConnection {
  close(): void;
}

function parseSseFrame(
  frame: string,
  onConnected: () => void,
  onFlagUpdated: (payload: FlagUpdatedPayload) => void,
): void {
  if (!frame.trim()) return;

  let eventName = 'message';
  const dataLines: string[] = [];

  for (const line of frame.split(/\r?\n/)) {
    if (line.startsWith(':') || !line) continue;
    if (line.startsWith('event:')) {
      eventName = line.slice('event:'.length).trim();
    } else if (line.startsWith('data:')) {
      dataLines.push(line.slice('data:'.length).trim());
    }
  }

  if (eventName === 'connected') {
    onConnected();
    return;
  }

  if (eventName === 'flag-updated' && dataLines.length > 0) {
    try {
      const parsed = JSON.parse(dataLines.join('\n')) as Partial<FlagUpdatedPayload>;
      if (typeof parsed.flagKey === 'string' && typeof parsed.version === 'number') {
        onFlagUpdated({ flagKey: parsed.flagKey, version: parsed.version });
      }
    } catch {
      // Ignore malformed SSE JSON payloads.
    }
  }
}

export function openFlagStream(handlers: StreamHandlers): SseConnection {
  const streamUrl = `${handlers.baseUrl}/v1/stream?apiKey=${encodeURIComponent(handlers.apiKey)}`;
  const ES =
    handlers.EventSourceCtor ??
    (typeof globalThis.EventSource === 'function'
      ? (globalThis.EventSource as unknown as EventSourceConstructor)
      : undefined);

  if (ES) {
    return openBrowserEventSource(ES, streamUrl, handlers);
  }

  return openFetchSseStream(streamUrl, handlers);
}

function openBrowserEventSource(
  ES: EventSourceConstructor,
  streamUrl: string,
  handlers: StreamHandlers,
): SseConnection {
  let closed = false;
  let source: EventSourceLike | null = null;

  const notifyDisconnect = (err?: unknown) => {
    if (closed) return;
    closed = true;
    source?.close();
    handlers.onDisconnect(err);
  };

  source = new ES(streamUrl);
  source.addEventListener('connected', () => {
    if (!closed) handlers.onConnected();
  });
  source.addEventListener('flag-updated', (event) => {
    if (closed) return;
    try {
      const parsed = JSON.parse(event.data) as Partial<FlagUpdatedPayload>;
      if (typeof parsed.flagKey === 'string' && typeof parsed.version === 'number') {
        handlers.onFlagUpdated({ flagKey: parsed.flagKey, version: parsed.version });
      }
    } catch {
      // Ignore malformed SSE JSON payloads.
    }
  });
  source.onerror = (err) => {
    notifyDisconnect(err);
  };

  return {
    close() {
      if (closed) return;
      closed = true;
      source?.close();
    },
  };
}

function openFetchSseStream(streamUrl: string, handlers: StreamHandlers): SseConnection {
  const controller = new AbortController();
  let closed = false;
  let activeReader: ReadableStreamDefaultReader<Uint8Array> | null = null;

  const finishWithDisconnect = (err?: unknown) => {
    if (closed) return;
    closed = true;
    handlers.onDisconnect(err);
  };

  void (async () => {
    try {
      const response = await handlers.fetchFn(streamUrl, {
        method: 'GET',
        headers: {
          'X-API-Key': handlers.apiKey,
          Accept: 'text/event-stream',
        },
        signal: controller.signal,
      });

      if (!response.ok || !response.body) {
        finishWithDisconnect(new Error(`SSE connection failed with HTTP ${response.status}`));
        return;
      }

      const reader = response.body.getReader();
      activeReader = reader;
      const decoder = new TextDecoder();
      let buffer = '';

      while (!closed) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });

        const frames = buffer.split(/\r?\n\r?\n/);
        buffer = frames.pop() ?? '';
        for (const frame of frames) {
          if (closed) break;
          parseSseFrame(frame, handlers.onConnected, handlers.onFlagUpdated);
        }
      }

      finishWithDisconnect();
    } catch (err) {
      finishWithDisconnect(err);
    }
  })();

  return {
    close() {
      if (closed) return;
      closed = true;
      controller.abort();
      void activeReader?.cancel().catch(() => undefined);
    },
  };
}
