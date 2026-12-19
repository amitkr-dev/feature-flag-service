# Architecture: Real-Time Updates & Caching

This document explains how `apps/api` serves low-latency SDK evaluations without querying PostgreSQL on the hot path, how updates propagate over Server-Sent Events (SSE), and how to scale beyond a single API instance.

## Single-Instance Architecture

```mermaid
sequenceDiagram
  autonumber
  participant Dashboard as Dashboard / Management API
  participant FlagSvc as flag.service ($transaction)
  participant DB as PostgreSQL (Prisma)
  participant Bus as TypedEventBus (EventEmitter)
  participant Cache as ConfigCache (Map<envId, EnvConfig>)
  participant SSE as SseRegistry (Map<envId, Set<Client>>)
  participant SDK as @ffs/sdk Client

  Note over Cache,DB: Cold read on first /v1 request
  SDK->>Cache: POST /v1/evaluate or /v1/evaluate/all
  Cache->>DB: Single query load (flags + states + variants + rules)
  Cache-->>SDK: Evaluated response (0 DB flag queries on subsequent reads)

  Note over Dashboard,SDK: Real-time toggle / rule change flow
  Dashboard->>FlagSvc: POST /api/v1/flags/:id/environments/:envId/toggle
  FlagSvc->>DB: UPDATE flag_states SET version = version + 1 + INSERT audit_logs
  FlagSvc->>Bus: emit("flag.changed", { environmentId, flagKey, version })
  par Cache Invalidation
    Bus->>Cache: refreshEnvironment(environmentId)
    Cache->>DB: Reload environment flags snapshot
  and SSE Push
    Bus->>SSE: broadcast(environmentId, "flag-updated", { flagKey, version })
    SSE-->>SDK: event: flag-updated {"flagKey": "...", "version": N}
  end
  SDK->>Cache: POST /v1/evaluate/all (refresh local cache)
```

## Key Components

1. **ConfigCache (`apps/api/src/cache/config-cache.ts`):**
   - Stores an in-memory `Map<environmentId, EnvironmentCacheEntry>`.
   - Cold loads fetch active flags, environment `flagState`, `variants`, and `rules` in one batched database query set. Concurrent cold requests for the same `environmentId` share the same in-flight promise (`inFlightLoads` map) to avoid duplicate queries.
   - `/v1/evaluate`, `/v1/evaluate/all`, and `/v1/flags` read exclusively from `ConfigCache`; `AnalyticsEventBuffer` asynchronously batches evaluation writes without blocking responses.
   - Subscribes to `TypedEventBus` events (`flag.changed`, `flag.created`, `flag.archived`, `environment.created`, `environment.deleted`) to refresh or evict affected environment entries immediately after committed database transactions.

2. **TypedEventBus & SseRegistry (`apps/api/src/realtime/`):**
   - `TypedEventBus` wraps Node's `EventEmitter` with strongly typed lifecycle events.
   - `SseRegistry` tracks connected clients per `environmentId` (`Map<string, Set<SseClient>>`), prunes empty sets on disconnect, limits connections per key (`MAX_SSE_CONNECTIONS_PER_KEY`), and emits `: ping` heartbeat comments every `SSE_HEARTBEAT_MS`.
   - Hijacked responses in `GET /v1/stream` apply CORS headers manually, guard against writing to destroyed sockets, and close gracefully during Fastify `preClose` / `onClose`.

3. **SDK Resilience (`packages/sdk`):**
   - Keeps evaluated flags in memory for synchronous reads (`isEnabled`, `getVariant`).
   - Ignores SSE updates carrying an older `version` than the cached entry.
   - Uses exponential backoff + jitter when `/v1/stream` drops, automatically falls back to `/v1/evaluate/all` polling every `pollIntervalMs`, and restores SSE when healthy.

---

## Multi-Instance Limitation

In a single API process, `TypedEventBus` delivers `'flag.changed'` and `'environment.deleted'` synchronously to the **same** process's `ConfigCache` and `SseRegistry`.

When scaling horizontally to multiple API instances behind a load balancer:

- A dashboard mutation sent to **Instance A** commits to PostgreSQL and emits `flag.changed` only inside **Instance A**.
- **Instance B** never sees that event:
  - Instance B's `ConfigCache` continues serving stale flag configurations indefinitely.
  - SDK clients whose SSE `/v1/stream` TCP connection is pinned to **Instance B** never receive `flag-updated` push events until polling or reconnects occur.

```mermaid
flowchart LR
  Dash["Dashboard Toggle"] -->|"HTTP POST"| A["API Instance A"]
  A -->|"Commits v2"| DB[("PostgreSQL")]
  A -->|"Updates local cache & SSE A"| SDK_A["SDK Client A (sees v2)"]
  SDK_B["SDK Client B (pinned via LB)"] -.->|"Still receives stale v1"| B["API Instance B (stale cache)"]
```

## Fixing Multi-Instance Fan-Out

No SDK changes are needed because `@ffs/sdk` already handles `/v1/stream` and version-checked refetches. Only the internal transport behind `TypedEventBus` changes:

### Option 1: Redis Pub/Sub (Recommended for High Fan-Out)

- Replace in-memory `EventEmitter` emission in services with a small pub/sub adapter publishing `{ type, environmentId, flagKey, version }` to Redis channel `ffs:events`.
- Every API instance subscribes to `ffs:events` on startup:
  - On receipt, each instance calls `configCache.refreshEnvironment(environmentId)` (or evicts on `environment.deleted`) and `sseRegistry.broadcast(environmentId, 'flag-updated', { flagKey, version })`.
- Optionally move `ApiKeyRateLimiter` counters to Redis (`INCR` + `PEXPIRE`) for global per-key rate limits across replicas.

### Option 2: PostgreSQL `LISTEN` / `NOTIFY` (Zero Extra Infrastructure)

- When adding Redis is undesirable, emit notifications directly through PostgreSQL inside or right after the mutation transaction:
  ```sql
  SELECT pg_notify('ffs_events', '{"type":"flag.changed","environmentId":"...","flagKey":"...","version":42}');
  ```
- Each API replica holds one dedicated `pg` client connection running `LISTEN ffs_events` (reconnecting on socket drop) and forwards parsed payloads into its local `TypedEventBus`.
- Every instance refreshes its own `ConfigCache` and pushes `flag-updated` to its own connected SSE clients while keeping PostgreSQL as the single stateful dependency.
- Note: PostgreSQL `NOTIFY` payloads have an 8 KB limit, which easily fits compact `{ environmentId, flagKey, version }` invalidation messages because full configs are reloaded from Postgres when stale.
