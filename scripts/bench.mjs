#!/usr/bin/env node
/* global process, console, fetch, performance, TextDecoder, AbortController, setTimeout, clearTimeout */
/**
 * Benchmark for the Feature Flag Service. Zero dependencies (Node 20+).
 *
 *   1. Evaluation throughput and latency: POST /v1/evaluate under load
 *   2. Propagation latency: time from an admin toggle (POST .../toggle)
 *      until a connected SSE client receives the `flag-updated` event
 *
 * Usage:
 *   SDK_KEY=ffs_cli_... FLAG_KEY=new-banner node scripts/bench.mjs
 *
 * Environment variables:
 *   API_URL         default http://localhost:3000
 *   SDK_KEY         (required) a "client" or "server" API key
 *   FLAG_KEY        (required) key of an existing flag in that key's environment
 *   ADMIN_EMAIL     default demo@featureflags.local   (propagation test)
 *   ADMIN_PASSWORD  default DemoPassword123!          (propagation test)
 *   DURATION_S      default 10    load test length in seconds
 *   CONCURRENCY     default 50    parallel in-flight requests
 *   SSE_RUNS        default 20    toggles to measure (rounded up to an even number)
 *   SKIP            set to "load" or "sse" to skip that part
 *
 * IMPORTANT: start the API with a high rate limit, otherwise you will just
 * measure 429 responses (default is 100 requests/minute per key):
 *   RATE_LIMIT_MAX=1000000 npm run dev:api
 */

const API_URL = (process.env.API_URL ?? 'http://localhost:3000').replace(/\/$/, '');
const SDK_KEY = process.env.SDK_KEY;
const FLAG_KEY = process.env.FLAG_KEY;
const ADMIN_EMAIL = process.env.ADMIN_EMAIL ?? 'demo@featureflags.local';
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD ?? 'DemoPassword123!';
const DURATION_S = Number(process.env.DURATION_S ?? 10);
const CONCURRENCY = Number(process.env.CONCURRENCY ?? 50);
const SSE_RUNS = Math.ceil(Number(process.env.SSE_RUNS ?? 20) / 2) * 2;
const SKIP = process.env.SKIP ?? '';

if (!SDK_KEY || !FLAG_KEY) {
  console.error('SDK_KEY and FLAG_KEY are required. See the header of scripts/bench.mjs.');
  process.exit(1);
}

function percentile(sortedAsc, p) {
  if (sortedAsc.length === 0) return NaN;
  const idx = Math.min(sortedAsc.length - 1, Math.ceil((p / 100) * sortedAsc.length) - 1);
  return sortedAsc[Math.max(0, idx)];
}

function summarize(latenciesMs) {
  const s = [...latenciesMs].sort((a, b) => a - b);
  const mean = s.reduce((a, b) => a + b, 0) / (s.length || 1);
  return {
    count: s.length,
    mean: mean,
    p50: percentile(s, 50),
    p95: percentile(s, 95),
    p99: percentile(s, 99),
    max: s[s.length - 1],
  };
}

const fmt = (n) => (Number.isFinite(n) ? n.toFixed(2) : 'n/a');

async function lookupFlag() {
  const res = await fetch(`${API_URL}/v1/flags`, { headers: { 'x-api-key': SDK_KEY } });
  if (!res.ok) throw new Error(`GET /v1/flags failed: HTTP ${res.status}. Is SDK_KEY correct?`);
  const { environmentId, flags } = await res.json();
  const flag = flags.find((f) => f.key === FLAG_KEY);
  if (!flag) {
    const keys = flags.map((f) => f.key).join(', ') || '(none)';
    throw new Error(
      `Flag "${FLAG_KEY}" not found in this API key's environment.\n` +
        `FLAG_KEY must be the flag's key (for example "testing-api"), not its display name.\n` +
        `Available flag keys: ${keys}`,
    );
  }
  return { environmentId, flag };
}

async function loadTest() {
  console.log(`\n== Evaluation load test: ${CONCURRENCY} connections for ${DURATION_S}s ==`);
  await lookupFlag(); // fail early if the flag key is wrong

  const body = JSON.stringify({
    flagKey: FLAG_KEY,
    user: { key: 'bench-user', attributes: { plan: 'pro', country: 'IN' } },
    defaultValue: false,
  });
  const headers = { 'content-type': 'application/json', 'x-api-key': SDK_KEY };

  // Warm up the config cache and fail fast on a bad key or flag.
  const warm = await fetch(`${API_URL}/v1/evaluate`, { method: 'POST', headers, body });
  if (!warm.ok) {
    throw new Error(`Warm-up request failed: HTTP ${warm.status} ${await warm.text()}`);
  }
  await warm.arrayBuffer();

  const latencies = [];
  const statuses = new Map();
  const deadline = performance.now() + DURATION_S * 1000;
  const started = performance.now();

  async function worker() {
    while (performance.now() < deadline) {
      const t0 = performance.now();
      try {
        const res = await fetch(`${API_URL}/v1/evaluate`, { method: 'POST', headers, body });
        await res.arrayBuffer();
        statuses.set(res.status, (statuses.get(res.status) ?? 0) + 1);
        if (res.ok) latencies.push(performance.now() - t0);
      } catch {
        statuses.set('network-error', (statuses.get('network-error') ?? 0) + 1);
      }
    }
  }

  await Promise.all(Array.from({ length: CONCURRENCY }, worker));
  const elapsedS = (performance.now() - started) / 1000;

  const total = [...statuses.values()].reduce((a, b) => a + b, 0);
  const ok = statuses.get(200) ?? 0;
  const result = summarize(latencies);
  const rps = ok / elapsedS;

  console.log(`Requests: ${total} total, ${ok} OK in ${elapsedS.toFixed(1)}s`);
  console.log(`Status codes: ${JSON.stringify(Object.fromEntries(statuses))}`);
  if (statuses.get(429)) {
    console.warn('WARNING: got 429s. Restart the API with RATE_LIMIT_MAX=1000000 and re-run.');
  }
  console.log(`Throughput: ${rps.toFixed(0)} req/s`);
  console.log(
    `Latency ms: mean ${fmt(result.mean)}  p50 ${fmt(result.p50)}  p95 ${fmt(result.p95)}  p99 ${fmt(result.p99)}  max ${fmt(result.max)}`,
  );
  return { rps, ...result };
}

async function readSse(response, onEvent) {
  const decoder = new TextDecoder();
  let buffer = '';
  for await (const chunk of response.body) {
    buffer += decoder.decode(chunk, { stream: true });
    let idx;
    while ((idx = buffer.indexOf('\n\n')) !== -1) {
      const block = buffer.slice(0, idx);
      buffer = buffer.slice(idx + 2);
      const eventLine = block.split('\n').find((l) => l.startsWith('event:'));
      if (eventLine) onEvent(eventLine.slice(6).trim());
    }
  }
}

async function propagationTest() {
  console.log(`\n== SSE propagation test: ${SSE_RUNS} toggles ==`);

  const { environmentId, flag } = await lookupFlag();

  const loginRes = await fetch(`${API_URL}/api/v1/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email: ADMIN_EMAIL, password: ADMIN_PASSWORD }),
  });
  if (!loginRes.ok) throw new Error(`Login failed: HTTP ${loginRes.status}`);
  const { accessToken } = await loginRes.json();

  const abort = new AbortController();
  const streamRes = await fetch(`${API_URL}/v1/stream`, {
    headers: { 'x-api-key': SDK_KEY, accept: 'text/event-stream' },
    signal: abort.signal,
  });
  if (!streamRes.ok) throw new Error(`GET /v1/stream failed: HTTP ${streamRes.status}`);

  let waiter = null;
  readSse(streamRes, (name) => {
    if (name === 'flag-updated' && waiter) {
      const resolve = waiter;
      waiter = null;
      resolve(performance.now());
    }
  }).catch(() => undefined);

  await new Promise((r) => setTimeout(r, 300)); // let the stream register

  const toggleUrl = `${API_URL}/api/v1/flags/${flag.flagId}/environments/${environmentId}/toggle`;
  const latencies = [];

  for (let i = 0; i < SSE_RUNS; i++) {
    let timer;
    const received = new Promise((resolve, reject) => {
      waiter = resolve;
      timer = setTimeout(() => reject(new Error('timed out waiting for flag-updated')), 5000);
    });
    const t0 = performance.now();
    const res = await fetch(toggleUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${accessToken}` },
      body: '{}',
    });
    if (!res.ok) throw new Error(`Toggle failed: HTTP ${res.status}`);
    await res.arrayBuffer();
    const receivedAt = await received;
    clearTimeout(timer);
    latencies.push(receivedAt - t0);
    await new Promise((r) => setTimeout(r, 50));
  }

  abort.abort();
  const result = summarize(latencies);
  console.log(
    `Toggle request sent -> SSE event received (ms): mean ${fmt(result.mean)}  p50 ${fmt(result.p50)}  p95 ${fmt(result.p95)}  max ${fmt(result.max)}`,
  );
  console.log('(The flag is toggled an even number of times, so it ends in its original state.)');
  return result;
}

async function main() {
  const summary = {};
  if (SKIP !== 'load') summary.load = await loadTest();
  if (SKIP !== 'sse') summary.sse = await propagationTest();

  console.log('\n== Summary (paste into your README) ==');
  if (summary.load) {
    console.log(
      `- /v1/evaluate: ~${summary.load.rps.toFixed(0)} req/s, p99 ${fmt(summary.load.p99)} ms (${CONCURRENCY} connections, single API instance)`,
    );
  }
  if (summary.sse) {
    console.log(
      `- Flag change to SSE delivery: p50 ${fmt(summary.sse.p50)} ms, p95 ${fmt(summary.sse.p95)} ms (includes the admin toggle request)`,
    );
  }
}

try {
  await main();
  process.exit(0);
} catch (err) {
  console.error(`\nERROR: ${err instanceof Error ? err.message : err}`);
  process.exitCode = 1; // let Node exit on its own (avoids a Windows libuv assertion)
}
