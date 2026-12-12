import { buildApp } from './app.js';
import { loadConfig } from './config/env.js';
import { createPrisma } from './db.js';

async function main() {
  const config = loadConfig();
  const db = createPrisma(config.DATABASE_URL);
  const app = buildApp({ config, db });

  let shuttingDown = false;
  const shutdown = async (signal: string) => {
    if (shuttingDown) {
      return;
    }
    shuttingDown = true;
    app.log.info({ signal }, 'shutting down');

    const forceTimer = setTimeout(() => {
      app.log.error({ signal }, 'graceful shutdown timed out; forcing exit');
      process.exit(1);
    }, 10_000);
    forceTimer.unref();

    try {
      await app.close();
      clearTimeout(forceTimer);
      process.exit(0);
    } catch (err) {
      clearTimeout(forceTimer);
      app.log.error({ err, signal }, 'error during graceful shutdown');
      process.exit(1);
    }
  };

  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));

  await app.listen({ port: config.PORT, host: config.HOST });
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
