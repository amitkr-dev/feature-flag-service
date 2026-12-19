#!/usr/bin/env node
/* global process, console, fetch, AbortSignal */
/**
 * Checks that everything the Feature Flag Service needs is set up and running.
 * Run from the repo root:  node scripts/check.mjs
 * Zero dependencies (Node 20+). Works on Windows, macOS and Linux.
 */
import { execSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import net from 'node:net';

const API_URL = process.env.API_URL ?? 'http://localhost:3000';
const results = [];

function record(ok, name, detail, fix) {
  results.push({ ok, name, detail, fix });
}

function run(cmd) {
  try {
    return execSync(cmd, { stdio: ['ignore', 'pipe', 'ignore'], timeout: 15000 })
      .toString()
      .trim();
  } catch {
    return null;
  }
}

function portOpen(port, host = '127.0.0.1') {
  return new Promise((resolve) => {
    const socket = net.connect({ port, host, timeout: 1500 });
    socket.once('connect', () => {
      socket.destroy();
      resolve(true);
    });
    socket.once('error', () => resolve(false));
    socket.once('timeout', () => {
      socket.destroy();
      resolve(false);
    });
  });
}

async function http(url) {
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(3000) });
    return { status: res.status, text: await res.text() };
  } catch {
    return null;
  }
}

function parseEnv(path) {
  const out = {};
  for (const line of readFileSync(path, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (m) out[m[1]] = m[2].replace(/^['"]|['"]$/g, '');
  }
  return out;
}

// --- Tooling -----------------------------------------------------------
const nodeMajor = Number(process.versions.node.split('.')[0]);
record(
  nodeMajor >= 20,
  'Node.js >= 20',
  `found v${process.versions.node}`,
  'Install Node 20 or newer from nodejs.org',
);

const npmVersion = run('npm --version');
record(
  Boolean(npmVersion) && Number(npmVersion.split('.')[0]) >= 10,
  'npm >= 10',
  npmVersion ? `found ${npmVersion}` : 'not found',
  'Update npm: npm install -g npm@latest',
);

const dockerVersion = run('docker --version');
record(
  Boolean(dockerVersion),
  'Docker installed',
  dockerVersion ?? 'not found',
  'Install Docker Desktop and start it',
);

if (dockerVersion) {
  const daemon = run('docker info --format "{{.ServerVersion}}"');
  record(
    Boolean(daemon),
    'Docker daemon running',
    daemon ? `server ${daemon}` : 'cannot connect',
    'Open Docker Desktop and wait until it says "running"',
  );
}

// --- Project setup -----------------------------------------------------
record(
  existsSync('package.json') && existsSync('apps/api'),
  'Running from repo root',
  process.cwd(),
  'cd into the feature-flag-service folder first',
);

record(
  existsSync('node_modules'),
  'Dependencies installed',
  existsSync('node_modules') ? 'node_modules present' : 'node_modules missing',
  'Run: npm install',
);

record(
  existsSync('packages/shared/dist') && existsSync('packages/sdk/dist'),
  'Shared packages built',
  existsSync('packages/sdk/dist') ? 'dist folders present' : 'dist missing',
  'Run: npm run build -w @ffs/shared && npm run build -w @ffs/sdk',
);

record(
  existsSync('node_modules/.prisma/client/schema.prisma'),
  'Prisma client generated',
  existsSync('node_modules/.prisma/client/schema.prisma')
    ? 'generated'
    : 'not generated (placeholder only)',
  'Run: npm run prisma:generate -w @ffs/api',
);

// --- .env ----------------------------------------------------------------
if (!existsSync('.env')) {
  record(false, '.env file', 'missing', 'Run: cp .env.example .env  (then set JWT_SECRET)');
} else {
  const env = parseEnv('.env');
  record(true, '.env file', 'found');

  const secret = env.JWT_SECRET ?? '';
  record(
    secret.length >= 32,
    'JWT_SECRET set (32+ chars)',
    secret ? `${secret.length} characters` : 'missing',
    'Set JWT_SECRET in .env. Generate one with: openssl rand -hex 32',
  );

  record(
    Boolean(env.DATABASE_URL),
    'DATABASE_URL set',
    env.DATABASE_URL ? 'set' : 'missing',
    'Set DATABASE_URL in .env (see .env.example)',
  );

  const cors = env.CORS_ORIGIN ?? 'http://localhost:5173';
  const hasDemo = cors === '*' || cors.includes('5174');
  record(
    hasDemo,
    'CORS_ORIGIN allows demo app (port 5174)',
    cors,
    'Set CORS_ORIGIN=http://localhost:5173,http://localhost:5174 in .env, then restart the API',
  );
}

// --- Services ------------------------------------------------------------
const pg = await portOpen(5433);
record(
  pg,
  'PostgreSQL reachable on localhost:5433',
  pg ? 'port open' : 'nothing listening',
  'Run: docker compose up -d db',
);

const health = await http(`${API_URL}/health`);
let healthOk = false;
let healthDetail = 'no response';
if (health) {
  try {
    const body = JSON.parse(health.text);
    healthOk = health.status === 200 && body.status === 'ok';
    healthDetail = `HTTP ${health.status}, status=${body.status}, database=${body.database}`;
  } catch {
    healthDetail = `HTTP ${health.status}, unexpected body`;
  }
}
record(
  healthOk,
  `API healthy at ${API_URL}/health`,
  healthDetail,
  'Start it: npm run dev:api  (or docker compose up --build). If database=down, check Postgres and DATABASE_URL',
);

if (health) {
  const docs = await http(`${API_URL}/docs/json`);
  record(
    docs?.status === 200,
    'OpenAPI docs served at /docs',
    docs ? `HTTP ${docs.status}` : 'no response',
    'Only matters if your build includes Swagger; ignore if you removed it',
  );
}

const dash = await http('http://localhost:5173');
record(
  dash?.status === 200,
  'Dashboard at http://localhost:5173',
  dash ? `HTTP ${dash.status}` : 'no response',
  'Start it: npm run dev:dashboard',
);

const demo = await http('http://localhost:5174');
record(
  demo?.status === 200,
  'Demo app at http://localhost:5174 (optional)',
  demo ? `HTTP ${demo.status}` : 'no response',
  'Start it: npm run dev:demo (needs VITE_API_KEY in apps/demo-app/.env)',
);

if (existsSync('apps/demo-app/.env')) {
  const demoEnv = parseEnv('apps/demo-app/.env');
  record(
    Boolean(demoEnv.VITE_API_KEY),
    'apps/demo-app/.env has VITE_API_KEY',
    demoEnv.VITE_API_KEY ? 'set' : 'empty',
    'Run: npm run seed:demo, then paste the printed client key into apps/demo-app/.env',
  );
} else {
  record(
    false,
    'apps/demo-app/.env exists',
    'missing',
    'Run: cp apps/demo-app/.env.example apps/demo-app/.env and add the key from seed:demo',
  );
}

// --- Report ---------------------------------------------------------------
console.log('\nFeature Flag Service environment check\n');
for (const r of results) {
  console.log(`${r.ok ? '  PASS' : '  FAIL'}  ${r.name}${r.detail ? `  (${r.detail})` : ''}`);
  if (!r.ok && r.fix) console.log(`        -> ${r.fix}`);
}
const failed = results.filter((r) => !r.ok).length;
console.log(
  `\n${results.length - failed}/${results.length} checks passed.${failed ? ' Fix the FAIL items above, top to bottom.' : ' All good.'}\n`,
);
process.exit(failed ? 1 : 0);
