import { buildApp } from './app.js';

const port = Number(process.env.PORT ?? 8080);
const host = process.env.HOST ?? '127.0.0.1';
const dataDir = process.env.DATA_DIR;

const app = await buildApp({
  logger: { level: process.env.LOG_LEVEL ?? 'info' },
  serveStatic: true,
  ...(dataDir ? { dataDir } : {}),
});

try {
  await app.listen({ port, host });
  app.log.info(
    { event: 'server.started', port, host },
    'vouch night handover service listening',
  );
} catch (err) {
  app.log.error(err);
  process.exit(1);
}

const shutdown = async (signal: string) => {
  app.log.info({ event: 'server.stopping', signal }, 'shutting down');
  await app.close();
  process.exit(0);
};
process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('SIGTERM', () => void shutdown('SIGTERM'));
