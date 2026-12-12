import { execSync } from 'node:child_process';

const DEFAULT_TEST_DATABASE_URL = 'postgresql://ffs:ffs_password@localhost:5433/ffs_test';

export async function setup() {
  const testDatabaseUrl = process.env.TEST_DATABASE_URL ?? DEFAULT_TEST_DATABASE_URL;
  process.env.TEST_DATABASE_URL = testDatabaseUrl;

  execSync('npx prisma migrate deploy', {
    stdio: 'inherit',
    env: {
      ...process.env,
      DATABASE_URL: testDatabaseUrl,
    },
  });
}
