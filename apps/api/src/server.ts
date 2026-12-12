import { buildApp } from './app.js';
import { loadConfig } from './config/env.js';
import { createPrisma } from './db.js';

async function main() {
  const config = loadConfig();
  const db = createPrisma(config.DATABASE_URL);
  const app = buildApp({ config, db });

  const shutdown = async (signal: string) => {
    app.log.info({ signal }, 'shutting down');
    await app.close();
    process.exit(0);
  };
  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));

  await app.listen({ port: config.PORT, host: config.HOST });
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
