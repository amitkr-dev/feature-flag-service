# `@ffs/sdk` — Universal Feature Flag SDK

Lightweight TypeScript SDK for Node.js and browsers with zero external runtime dependencies.

## Features

- Synchronous in-memory flag reads (`isEnabled`, `getVariant`)
- Automatic real-time updates via Server-Sent Events (`EventSource` in browsers, streaming `fetch` in Node.js)
- Exponential backoff + jitter on reconnect, with automatic polling fallback and SSE recovery
- Layered offline resilience: live in-memory cache -> persisted cache (`localStorage` in browsers, optional JSON file in Node.js) -> code `defaults`
- Safe by design: `isEnabled` and `getVariant` never throw

## Usage

### Node.js

```ts
import { createClient } from '@ffs/sdk';

const client = createClient({
  baseUrl: 'http://localhost:3000',
  apiKey: process.env.FFS_SDK_KEY!,
  user: {
    key: 'user-123',
    attributes: { plan: 'pro', country: 'US' },
  },
  defaults: {
    'new-checkout': false,
    'hero-copy': 'control',
  },
  cacheFilePath: '.cache/feature-flags.json', // optional Node persistence
  pollIntervalMs: 30_000,
  timeoutMs: 5_000,
});

await client.ready();

if (client.isEnabled('new-checkout', false)) {
  const headline = client.getVariant('hero-copy', 'control');
  console.log('Serving variant:', headline);
}

const unsubscribe = client.onChange((event) => {
  console.log(`Flag ${event.flagKey} changed:`, event.previousValue, '->', event.value);
});

// Switch active user context (refetches evaluated flags)
await client.setUser({ key: 'user-456', attributes: { plan: 'enterprise' } });

// Clean up timers and SSE stream on shutdown
unsubscribe();
client.close();
```

### Browser (React / Vite)

```ts
import { createClient } from '@ffs/sdk';

const client = createClient({
  baseUrl: 'http://localhost:3000',
  apiKey: import.meta.env.VITE_FFS_CLIENT_KEY,
  user: { key: 'user-123' },
  defaults: { 'dark-mode': false },
});

await client.ready();
const darkMode = client.isEnabled('dark-mode', false);
```
