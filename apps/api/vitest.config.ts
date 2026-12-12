import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    include: ['tests/**/*.test.ts', 'src/**/*.test.ts'],
    globalSetup: ['./tests/postgres/global-setup.ts'],
    fileParallelism: false,
    coverage: {
      provider: 'v8',
      reporter: ['text', 'lcov'],
      include: ['src/**/*.ts'],
      exclude: ['src/evaluation/index.ts'],
    },
    env: {
      NODE_ENV: 'test',
      DATABASE_URL: 'postgresql://test:test@localhost:5432/test',
      TEST_DATABASE_URL:
        process.env.TEST_DATABASE_URL ?? 'postgresql://ffs:ffs_password@localhost:5433/ffs_test',
      JWT_SECRET: 'test_jwt_secret_that_is_at_least_32_characters_long',
      JWT_EXPIRES_IN: '1h',
    },
  },
});
