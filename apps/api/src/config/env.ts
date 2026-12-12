import { z } from 'zod';

const booleanEnv = z
  .preprocess(
    (value) => (value === '' ? undefined : typeof value === 'boolean' ? String(value) : value),
    z.enum(['true', 'false']).default('false'),
  )
  .transform((value) => value === 'true');

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  HOST: z.string().default('0.0.0.0'),
  DATABASE_URL: z.string().min(1, 'DATABASE_URL is required'),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
  JWT_SECRET: z.string().min(32, 'JWT_SECRET must be at least 32 characters'),
  JWT_EXPIRES_IN: z.string().min(1).default('1h'),
  ALLOW_REGISTRATION: booleanEnv,
  CORS_ORIGIN: z.string().default('http://localhost:5173'),
  BODY_LIMIT_BYTES: z.coerce.number().int().min(1024).default(1_048_576),
  RATE_LIMIT_MAX: z.coerce.number().int().min(1).default(100),
  RATE_LIMIT_WINDOW_MS: z.coerce.number().int().min(100).default(60_000),
  SSE_HEARTBEAT_MS: z.coerce.number().int().min(10).default(20_000),
  MAX_SSE_CONNECTIONS_PER_KEY: z.coerce.number().int().min(1).default(50),
  ANALYTICS_SAMPLE_RATE: z.coerce.number().min(0).max(1).default(1),
  ANALYTICS_FLUSH_MS: z.coerce.number().int().min(10).default(5_000),
  ANALYTICS_RETENTION_DAYS: z.coerce.number().int().min(1).default(30),
  ANALYTICS_RETENTION_INTERVAL_MS: z.coerce.number().int().min(50).default(3_600_000),
});

export type Config = z.infer<typeof envSchema>;

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const parsed = envSchema.safeParse(env);
  if (!parsed.success) {
    const details = parsed.error.issues
      .map((i) => `${i.path.join('.') || 'env'}: ${i.message}`)
      .join('; ');
    throw new Error(`Invalid environment configuration: ${details}`);
  }
  return parsed.data;
}
