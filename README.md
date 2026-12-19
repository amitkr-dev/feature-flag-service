# Feature Flag Service

[![CI](https://github.com/amitkr-dev/feature-flag-service/actions/workflows/ci.yml/badge.svg)](https://github.com/amitkr-dev/feature-flag-service/actions/workflows/ci.yml)

![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)

A full-stack Feature Flag Service built as an npm workspaces monorepo with **TypeScript**, **Fastify**, **PostgreSQL**, **Prisma**, **React**, **Tailwind CSS**, **Server-Sent Events (SSE)**, and an isomorphic TypeScript **SDK** (`@ffs/sdk`).

<!-- TODO after deploying: uncomment and fill in
**Live demo:** [Dashboard](https://YOUR-DASHBOARD-URL) · [Demo app](https://YOUR-DEMO-URL) · [API docs](https://YOUR-API-URL/docs)
Demo login: `demo@featureflags.local` / `DemoPassword123!` (note: free-tier hosting can take ~30 s to wake up)

![Demo: toggling a flag in the dashboard updates the demo app live](docs/images/demo.gif)
-->

## Features

- **Project & Multi-Environment Management:** Organize flags per project across environments (`development`, `staging`, `production`, or custom environment keys) with strict ownership checks.
- **Boolean & Multi-Variant Flags:** Configure boolean flags (`defaultValue`) or weighted variant flags (`offVariantKey` fallback + percentage weights summing to 100).
- **Deterministic Targeting & Percentage Rollout Engine:** Pure TypeScript evaluator with priority-ordered rules (9 operators), rule-level rollouts, and MurmurHash3 x86 32-bit bucketing.
- **Scoped API Keys:** `admin`, `server`, and `client` scopes stored solely as SHA-256 hashes (raw key shown once on creation), with instant revocation and per-key rate limiting.
- **Low-DB Hot Path:** Flag configs are served from a lazy per-environment `ConfigCache` (deduplicated cold loads, event-driven refreshes), and verified SDK API keys from an in-memory `ApiKeyCache` (30 s TTL, invalidated immediately on revoke, `lastUsedAt` written at most once a minute). A warm evaluation request does not touch the database.
- **Real-Time SSE Updates:** `/v1/stream` broadcasts environment-scoped `flag-updated` events (`{ flagKey, version }`), heartbeats (`: ping`), and `environment-deleted` notices.
- **Isomorphic TypeScript SDK (`@ffs/sdk`):** Works in Node.js and browsers with synchronous reads (`isEnabled`, `getVariant`), SSE streaming, exponential backoff + jitter, polling fallback, and optional persistence (`localStorage` or JSON file).
- **Analytics & Retention:** Buffered batch writes (`createMany`) of hashed user keys + aggregated `/stats` endpoints visualized with Recharts, plus scheduled cleanup of aged events and expired `revoked_tokens`.
- **Immutable Audit Logs:** Every flag, rule, variant, environment, project, and API key change records before/after snapshots.
- **Interactive OpenAPI / Swagger UI:** Served at `/docs` (JSON spec at `/docs/json`) alongside Helmet security headers and structured JSON logging with secret redaction.

## Architecture

```mermaid
flowchart LR
  Dashboard["Dashboard (React + Vite)"] -->|"JWT Bearer (/api/v1/*)"| API["Fastify API"]
  Demo["Demo App (React + Vite)"] -->|uses| SDK["@ffs/sdk Client"]
  SDK -->|"X-API-Key (/v1/evaluate, /v1/evaluate/all)"| API
  SDK -->|"SSE (/v1/stream?apiKey=...)"| API

  subgraph APIServer["apps/api Runtime"]
    API --> Cache["ConfigCache (In-Memory Map)"]
    API --> KeyCache["ApiKeyCache (30 s TTL)"]
    API --> Eval["Evaluation Engine (MurmurHash3 + Rules)"]
    API --> Bus["TypedEventBus"]
    Bus --> Cache
    Bus --> SSE["SseRegistry"]
    SSE -->|"flag-updated / : ping"| SDK
    API --> Buffer["AnalyticsEventBuffer (Batched Flush)"]
  end

  Cache -->|"Cold load / refresh"| PG[("PostgreSQL 16 (Prisma)")]
  KeyCache -->|"Miss / expiry"| PG
  API -->|"Management mutations + AuditLog"| PG
  Buffer -->|"createMany"| PG
```

See [docs/architecture.md](docs/architecture.md) for the detailed caching, SSE event flow, and multi-instance scaling guide.

## Data Model

Defined in [`apps/api/prisma/schema.prisma`](apps/api/prisma/schema.prisma):

| Model             | Table               | Purpose                                                                                                        |
| ----------------- | ------------------- | -------------------------------------------------------------------------------------------------------------- |
| `User`            | `users`             | Account credentials (`argon2` password hash) and project ownership                                             |
| `RevokedToken`    | `revoked_tokens`    | Invalidated JWT `jti` entries for logout enforcement until token expiry                                        |
| `Project`         | `projects`          | Top-level workspace owned by a `User`                                                                          |
| `Environment`     | `environments`      | Per-project isolated stages (`unique(projectId, key)`)                                                         |
| `ApiKey`          | `api_keys`          | SHA-256 hashed scoped keys (`admin`, `server`, `client`), `revokedAt`, `lastUsedAt`                            |
| `Flag`            | `flags`             | Flag definition (`key`, `type: boolean \| variant`, `defaultValue`, `offVariantKey`, `archived`)               |
| `FlagState`       | `flag_states`       | Per-environment `enabled`, `rolloutPercentage`, optimistic `version` counter                                   |
| `Variant`         | `variants`          | Weighted variants (`key`, JSON `value`, `weight`) tied to a variant flag                                       |
| `Rule`            | `rules`             | Priority-ordered rule conditions (`AND`), optional `serveValue` / `serveVariant`, optional `rolloutPercentage` |
| `EvaluationEvent` | `evaluation_events` | Sampled evaluation analytics (`flagId`, `environmentId`, SHA-256 `userKey`, `result`, `variant`, `reason`)     |
| `AuditLog`        | `audit_logs`        | Append-only before/after history (no foreign keys so logs survive deletions)                                   |

## How Evaluation and Bucketing Work

The pure evaluation engine lives in [`apps/api/src/evaluation`](apps/api/src/evaluation) and never imports Fastify or Prisma.

### Evaluation Order

1. **Missing or Archived Flag:** Returns caller's `defaultValue` with reason `DEFAULT`.
2. **Disabled in Environment (`enabled = false`):** Returns flag off value (`Flag.defaultValue` or `offVariantKey` variant) with reason `DISABLED`.
3. **Targeting Rules (sorted by `priority` ascending):**
   - Conditions inside a rule use logical `AND` across 9 operators (`equals`, `notEquals`, `in`, `notIn`, `contains`, `startsWith`, `endsWith`, `gt`, `lt`).
   - Missing user attributes never match (even `notEquals` / `notIn`), `gt`/`lt` compare numerically, and unknown runtime operators evaluate as non-matching without throwing.
   - The **first matching rule** decides (`RULE_MATCH`). If that rule specifies `rolloutPercentage` and the user falls outside it, evaluation skips directly to step 4 (remaining rules are not evaluated).
4. **Flag Rollout (`bucket < rolloutPercentage`):**
   - For **boolean** flags: in rollout returns `true` (`ROLLOUT`); outside rollout returns off value (`DEFAULT`).
   - For **variant** flags: proceeds to step 5.
5. **Weighted Variant Allocation:** Using the same deterministic `bucket` (`0..99`), cumulative variant weights select the serving variant (`VARIANT`); outside rollout returns `offVariantKey` / `defaultValue` (`DEFAULT`).
6. **Fallback:** Returns off value (`DEFAULT`). Any unexpected internal error returns caller `defaultValue` with reason `ERROR` without throwing.

### Deterministic Bucketing

Implemented in [`apps/api/src/evaluation/bucketing.ts`](apps/api/src/evaluation/bucketing.ts) using **MurmurHash3 x86 32-bit** over `flagKey + ":" + userKey`:

- `bucket = murmurhash3_x86_32(flagKey + ":" + userKey) % 100` (`0..99`).
- Raising `rolloutPercentage` strictly adds users without reshuffling users already below the previous threshold.
- Requests without `user.key` are never bucketed (rules still run; rollout steps evaluate as outside rollout / `DEFAULT`).

## Quick Start (Docker Compose)

Starts PostgreSQL 16, applies Prisma migrations automatically (`npx prisma migrate deploy`), launches the API on `http://localhost:3000`, and serves the Dashboard on `http://localhost:5173`:

```bash
cp .env.example .env
# Set JWT_SECRET in .env (required, 32+ characters). Generate one with: openssl rand -hex 32
docker compose up --build
```

Registration is disabled by default. To create your first account, set `ALLOW_REGISTRATION=true` in `.env` and call `POST /api/v1/auth/register` (see Swagger UI at `/docs`), or run the seed script described below for a ready-made demo user.

Verify API health and interactive API docs:

- Health: `http://localhost:3000/health`
- Swagger UI: `http://localhost:3000/docs`
- Dashboard: `http://localhost:5173`

### Local Development (Without Containers for App Processes)

```bash
npm install
docker compose up -d db
npm run prisma:deploy -w @ffs/api
npm run seed -w @ffs/api
npm run seed:demo
```

Run services in separate terminals:

```bash
npm run dev:api
npm run dev:dashboard
npm run dev:demo
```

Copy the client API key printed by `npm run seed:demo` into `apps/demo-app/.env` (`cp apps/demo-app/.env.example apps/demo-app/.env`).

## Environment Variables

### API (`apps/api`)

| Variable                          | Required | Default                 | Description                                                     |
| --------------------------------- | -------- | ----------------------- | --------------------------------------------------------------- |
| `NODE_ENV`                        | No       | `development`           | `development`, `test`, or `production`                          |
| `PORT`                            | No       | `3000`                  | HTTP listen port                                                |
| `HOST`                            | No       | `0.0.0.0`               | HTTP bind host                                                  |
| `LOG_LEVEL`                       | No       | `info`                  | `fatal`, `error`, `warn`, `info`, `debug`, `trace`, or `silent` |
| `DATABASE_URL`                    | **Yes**  | —                       | PostgreSQL connection URI                                       |
| `JWT_SECRET`                      | **Yes**  | —                       | Signing secret (minimum 32 characters)                          |
| `JWT_EXPIRES_IN`                  | No       | `1h`                    | JWT lifetime string (e.g. `1h`, `15m`)                          |
| `ALLOW_REGISTRATION`              | No       | `false`                 | `true` to enable `POST /api/v1/auth/register`                   |
| `CORS_ORIGIN`                     | No       | `http://localhost:5173` | `*` or comma-separated allowed browser origins                  |
| `BODY_LIMIT_BYTES`                | No       | `1048576`               | Max request payload size in bytes (min `1024`)                  |
| `RATE_LIMIT_MAX`                  | No       | `100`                   | Max requests per window per API key                             |
| `RATE_LIMIT_WINDOW_MS`            | No       | `60000`                 | Rate limit window in milliseconds                               |
| `SSE_HEARTBEAT_MS`                | No       | `20000`                 | Interval between SSE `: ping` keep-alive comments               |
| `MAX_SSE_CONNECTIONS_PER_KEY`     | No       | `50`                    | Max concurrent `/v1/stream` connections per API key             |
| `API_KEY_CACHE_TTL_MS`            | No       | `30000`                 | How long verified SDK API keys stay cached (`0` disables)       |
| `ANALYTICS_SAMPLE_RATE`           | No       | `1`                     | Fraction of evaluations buffered (`0` to `1`)                   |
| `ANALYTICS_FLUSH_MS`              | No       | `5000`                  | Buffer flush interval in milliseconds                           |
| `ANALYTICS_RETENTION_DAYS`        | No       | `30`                    | Retention period for `evaluation_events`                        |
| `ANALYTICS_RETENTION_INTERVAL_MS` | No       | `3600000`               | Interval for cleanup of aged events & expired `revoked_tokens`  |

### Frontend Apps

| App              | Variable       | Default / Example       | Purpose                                                    |
| ---------------- | -------------- | ----------------------- | ---------------------------------------------------------- |
| `apps/dashboard` | `VITE_API_URL` | unset (uses `/api/v1`)  | Optional API origin when not using Vite/Nginx `/api` proxy |
| `apps/demo-app`  | `VITE_API_URL` | `http://localhost:3000` | Feature Flag Service API base URL                          |
| `apps/demo-app`  | `VITE_API_KEY` | `ffs_client_...`        | Environment client SDK key printed by `seed:demo`          |

## SDK Usage (`@ffs/sdk`)

```ts
import { createClient } from '@ffs/sdk';

const client = createClient({
  baseUrl: 'http://localhost:3000',
  apiKey: process.env.FFS_API_KEY!,
  user: {
    key: 'user-123',
    attributes: { country: 'IN', plan: 'pro' },
  },
  defaults: {
    'new-banner': false,
    'button-color': 'blue',
  },
  pollIntervalMs: 30_000,
  timeoutMs: 5_000,
});

await client.ready();

const showBanner = client.isEnabled('new-banner', false);
const buttonColor = client.getVariant<string>('button-color', 'blue');

const unsubscribe = client.onChange((event) => {
  console.log(event.flagKey, 'changed from', event.previousValue, 'to', event.value);
});

await client.setUser({ key: 'user-456', attributes: { country: 'US' } });

// On shutdown:
unsubscribe();
client.close();
```

Full SDK options (persistent storage adapters, connection status events, offline fallback) are documented in [`packages/sdk/README.md`](packages/sdk/README.md).

## API Overview

Interactive documentation is served at **`GET /docs`** (OpenAPI JSON at **`GET /docs/json`**).

- **Health:** `GET /health`
- **Auth (`/api/v1/auth`):** `POST /register` (when `ALLOW_REGISTRATION=true`), `POST /login`, `POST /logout`, `GET /me`
- **Projects (`/api/v1/projects`):** `POST /`, `GET /`, `GET /:projectId`, `PATCH /:projectId`, `DELETE /:projectId`
- **Environments (`/api/v1/projects/:projectId/environments`):** `POST /`, `GET /`, `PATCH /:environmentId`, `DELETE /:environmentId`
- **API Keys (`/api/v1`):** `POST|GET /projects/:projectId/environments/:environmentId/api-keys`, `POST .../api-keys/:keyId/revoke`, `POST /api-keys/verify`
- **Flags (`/api/v1`):** `GET|POST /projects/:projectId/flags`, `GET|PATCH|DELETE /flags/:flagId` (`DELETE` archives), `PUT /flags/:flagId/environments/:envId`, `POST /flags/:flagId/environments/:envId/toggle`
- **Analytics & Audit Logs (`/api/v1`):** `GET /flags/:flagId/stats?env=&from=&to=`, `GET /audit-logs?flagId=&actor=&from=&to=&page=&pageSize=`
- **SDK & Streaming (`/v1`, non-admin `X-API-Key`):** `POST /v1/evaluate`, `POST /v1/evaluate/all`, `GET /v1/flags`, `GET /v1/stream` (`X-API-Key` or `?apiKey=`)

## Performance

Measured with [`scripts/bench.mjs`](scripts/bench.mjs) on a laptop: API, PostgreSQL and the load generator on the same machine, a single API instance, 50 concurrent connections for 10 seconds, evaluating one real flag.

| `POST /v1/evaluate` | Before API-key cache | After API-key cache |
| ------------------- | -------------------- | ------------------- |
| Throughput          | 524 req/s            | 3,742 req/s         |
| Mean latency        | 94.95 ms             | 13.35 ms            |
| p99 latency         | 146.12 ms            | 36.31 ms            |

Flag change to SSE delivery (admin toggle request until a connected client receives `flag-updated`): p50 35 ms, p95 63 ms.

**What the profiling found:** flag configs were already served from memory, but every SDK request still verified its API key with a database lookup plus a `lastUsedAt` update. Caching verified keys removed both from the hot path. Revoking a key, or deleting its environment or project, invalidates the cache immediately, and an epoch counter prevents a slow in-flight lookup from re-inserting a key that was just revoked.

These are single-machine numbers (the load generator competes with the API for CPU), so treat them as relative, not absolute. Reproduce them:

```bash
# Start the API with a high rate limit, otherwise you will measure 429 responses
RATE_LIMIT_MAX=1000000 npm run dev:api
SDK_KEY=<client or server key> FLAG_KEY=<flag key> node scripts/bench.mjs
```

`node scripts/check.mjs` verifies that Node, Docker, Postgres, the API, the dashboard and your `.env` are set up correctly.

## Testing

```bash
# Run all quality checks
npm run format:check
npm run lint
npm run typecheck
npm run test
npm run build

# API coverage report (requires PostgreSQL ffs_test on localhost:5433)
npm run test:coverage -w @ffs/api
```

- `@ffs/api` runs unit tests (evaluation, bucketing, operators, analytics buffer, API key cache), fast in-memory integration tests (auth, projects, API keys, API key cache invalidation, hardening), real PostgreSQL tests (`apps/api/tests/postgres/*.pg.test.ts` running against `ffs_test`), SSE real-HTTP tests, and a full end-to-end test driving the real `@ffs/sdk` client against the HTTP server.
- `@ffs/dashboard` runs Vitest + Testing Library component/client tests.
- `@ffs/sdk` runs Vitest tests against a mock HTTP/SSE server.

## Design Decisions and Trade-offs

- **PostgreSQL as Single Source of Truth (No Redis Required Yet):** Keeping configuration and analytics inside PostgreSQL avoids running an extra stateful dependency in single-node deployments while keeping cold cache loads fast with one query set.
- **In-Memory `ConfigCache` + Pure Evaluation Module:** Separating pure evaluation logic (`apps/api/src/evaluation`) from Fastify/Prisma lets `/v1/evaluate*` run purely in memory without touching the DB on warm reads and makes deterministic evaluation trivial to unit test.
- **Short-TTL API Key Cache with Explicit Invalidation:** Verifying a key on every request cost a database round trip, so verified keys are cached for 30 s. Only successes are cached, revoke and environment/project deletion clear entries immediately, and the TTL bounds staleness if an invalidation is ever missed.
- **SHA-256 Hashing for API Keys & Analytics User Keys:** Raw API keys are shown once at creation and only SHA-256 hashes + prefixes are stored; analytics events hash `userKey` before writing so PII isn't persisted in `evaluation_events`.
- **Soft-Archive Flags & Append-Only Audit Logs:** `DELETE /api/v1/flags/:flagId` sets `archived=true` to avoid silently breaking stale SDK evaluations, and `audit_logs` has no cascading foreign keys so historical records survive deleted entities.

## Known Limitations

- **Single-Instance Cache & Event Bus:** `ConfigCache`, `TypedEventBus`, and `SseRegistry` live in API process memory. Running multiple horizontal API replicas requires replacing the in-process `EventEmitter` with Redis Pub/Sub or PostgreSQL `LISTEN/NOTIFY` (see [docs/architecture.md](docs/architecture.md)).
- **Serverless / Free-Tier Cold Starts & SSE Keep-Alive:** Cloud free tiers (such as Render Free Web Services) spin down idle HTTP containers after inactivity and may drop long-lived TCP/SSE streams during idle timeouts or restarts. Tune `SSE_HEARTBEAT_MS` below proxy idle limits (for example `15000` ms) and keep `@ffs/sdk`'s polling fallback enabled (`pollIntervalMs`) so clients gracefully recover and keep receiving updates when an instance sleeps or recycles.
- **Revocation Across Instances:** `ApiKeyCache` invalidation is local to the process that handled the revoke. With multiple replicas, other instances honor a revoked key for up to `API_KEY_CACHE_TTL_MS` (30 s) unless invalidation is broadcast (see the Redis Pub/Sub item above).
- **Process-Local Rate Limiter:** `ApiKeyRateLimiter` uses an in-memory fixed window per API key rather than a distributed store.

## Roadmap

- Cross-instance invalidation & SSE fan-out via Redis Pub/Sub or PostgreSQL `LISTEN/NOTIFY`
- Flag prerequisite dependencies and scheduled toggle rollouts
- Webhook notifications for audit events
- Multi-user project RBAC roles (viewer / editor / admin)

---

## Deploying to Render or Railway

You can deploy PostgreSQL, API, Dashboard, and Demo App cleanly to **Render** or **Railway** to get public links.

### Free-Tier Caveats (Important)

- **Free-tier services sleep after inactivity** (e.g., Render Free Web Services spin down after ~15 minutes without inbound traffic), causing cold-start delays (15–50 seconds) on the next request and dropping open SSE connections.
- **SSE keep-alive:** Set `SSE_HEARTBEAT_MS=15000` (15 seconds) so reverse proxies keep `/v1/stream` connections alive instead of timing out idle sockets; `@ffs/sdk` automatically reconnects with exponential backoff and falls back to polling (`pollIntervalMs`) if SSE fails while waking up.

### Option A: Render Deployment

1. **Managed PostgreSQL:**
   - In Render Dashboard, click **New -> PostgreSQL**, choose a region and plan (Free or Starter), and copy the **Internal Database URL** once provisioned.
2. **API Web Service (`@ffs/api`):**
   - Click **New -> Web Service**, connect your repository, and select **Runtime: Node** (or **Docker** with Dockerfile Path `apps/api/Dockerfile`).
   - If using **Node Runtime** from repo root:
     - **Build Command:** `npm ci && npm run build -w @ffs/shared && npm run prisma:generate -w @ffs/api && npm run build -w @ffs/api`
     - **Pre-Deploy Command** _(or start command prefix)_: `npx prisma migrate deploy --schema=apps/api/prisma/schema.prisma`
     - **Start Command:** `node apps/api/dist/server.js`
   - If using **Docker Runtime**, `apps/api/Dockerfile` runs `npx prisma migrate deploy && node dist/server.js` automatically on startup.
   - Set **Environment Variables**:
     - `NODE_ENV=production`
     - `DATABASE_URL=<Render Internal Database URL>`
     - `JWT_SECRET=<random 32+ char string>`
     - `ALLOW_REGISTRATION=false` (set `true` temporarily only to register your first admin account, or run `npm run seed -w @ffs/api` via Render Shell / local tunnel to DB)
     - `CORS_ORIGIN=https://<your-dashboard>.onrender.com,https://<your-demo>.onrender.com`
     - `SSE_HEARTBEAT_MS=15000`
   - Set **Health Check Path** to `/health`.
3. **Seed Initial Admin & Demo Project (one-time):**
   - Open the API service **Shell** tab in Render (or run locally pointing `DATABASE_URL` at Render's External Database URL) and execute:
     ```bash
     npm run prisma:deploy -w @ffs/api
     npm run seed -w @ffs/api
     npm run seed:demo
     ```
   - Save the printed client API key for the demo app.
4. **Dashboard Static Site (`@ffs/dashboard`):**
   - Click **New -> Static Site**, connect the same repository:
     - **Build Command:** `npm ci && npm run build -w @ffs/shared && npm run build -w @ffs/dashboard`
     - **Publish Directory:** `apps/dashboard/dist`
   - Add **Environment Variable**:
     - `VITE_API_URL=https://<your-api>.onrender.com`
   - Add a **Rewrite Rule** (`/* -> /index.html`, Action: `Rewrite`) for SPA routing.
5. **Demo App Static Site (`@ffs/demo-app`):**
   - Click **New -> Static Site**, connect the same repository:
     - **Build Command:** `npm ci && npm run build -w @ffs/shared && npm run build -w @ffs/sdk && npm run build -w @ffs/demo-app`
     - **Publish Directory:** `apps/demo-app/dist`
   - Add **Environment Variables**:
     - `VITE_API_URL=https://<your-api>.onrender.com`
     - `VITE_API_KEY=<client API key from seed:demo>`
   - Re-check `CORS_ORIGIN` on the API service so both static site URLs (no trailing slashes) are included.

### Option B: Railway Deployment

1. **Managed PostgreSQL:**
   - Create a new Railway project and click **+ New -> Database -> PostgreSQL**.
2. **API Service:**
   - Click **+ New -> GitHub Repo**, set **Dockerfile Path** to `apps/api/Dockerfile` (which automatically runs `npx prisma migrate deploy && node dist/server.js` on boot).
   - Link `DATABASE_URL=${{Postgres.DATABASE_URL}}`, set `JWT_SECRET`, `ALLOW_REGISTRATION`, `CORS_ORIGIN` (comma-separated public domains of Dashboard and Demo App once generated), and `SSE_HEARTBEAT_MS=15000`.
   - Generate a public domain under **Settings -> Networking**.
3. **Dashboard & Demo App Services:**
   - Add two more services from the same repo (or deploy them as Nginx/static services):
     - **Dashboard:** Dockerfile `apps/dashboard/Dockerfile` (or Nixpacks build `npm ci && npm run build -w @ffs/shared && npm run build -w @ffs/dashboard` serving `apps/dashboard/dist`), with build-time variable `VITE_API_URL=https://<api-domain>`.
     - **Demo App:** Build command `npm ci && npm run build -w @ffs/shared && npm run build -w @ffs/sdk && npm run build -w @ffs/demo-app`, start/serve `apps/demo-app/dist`, with `VITE_API_URL=https://<api-domain>` and `VITE_API_KEY=<client key from seed:demo>`.
   - Run `railway run npm run seed:demo` once against the linked environment to populate demo flags and print the client API key, then update `VITE_API_KEY` on the Demo App and redeploy it.

## License

[MIT](LICENSE)
