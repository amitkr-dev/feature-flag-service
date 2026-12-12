# Feature Flag Service

[![CI](https://github.com/OWNER/REPO/actions/workflows/ci.yml/badge.svg)](https://github.com/OWNER/REPO/actions/workflows/ci.yml)

A full-stack Feature Flag Service monorepo built with TypeScript, Fastify, PostgreSQL, Prisma, React, Tailwind CSS, and Server-Sent Events (SSE).

## Workspaces

- `apps/api`: Fastify backend for auth, projects, environments, API keys, feature flags, deterministic evaluation, real-time SSE streaming, and batched evaluation analytics.
- `apps/dashboard`: React + Vite + Tailwind CSS management console with rule builder, variant weight editor, audit history, and Recharts analytics.
- `apps/demo-app`: React + Vite sample application demonstrating real-time SDK flag updates and targeting attributes.
- `packages/sdk`: Isomorphic TypeScript SDK (`createClient`) for Node.js and browsers with in-memory caching, SSE real-time updates, exponential backoff, polling fallback, and optional persistent cache.
- `packages/shared`: Shared Zod schemas and rule operator definitions reused across the API, evaluation engine, and dashboard.

## Quick Start (Docker Compose)

Starts PostgreSQL 16, applies Prisma migrations automatically, launches the API (`http://localhost:3000`), and serves the Dashboard (`http://localhost:5173`):

```bash
cp .env.example .env
docker compose up --build
```

## Local Development

```bash
npm install
docker compose up -d db
npm run prisma:deploy -w @ffs/api
npm run seed -w @ffs/api
npm run seed:demo
```

Start services in separate terminals:

```bash
npm run dev:api
npm run dev:dashboard
npm run dev:demo
```

## Quality Checks

```bash
npm run format:check
npm run lint
npm run typecheck
npm run test
npm run build
```
