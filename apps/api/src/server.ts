import { buildApp } from './app';
import { loadConfig } from './config';
import { closeContext, createContext } from './context';
import { createLogger } from './logger';
import { createPushProvider } from './notifications/push';

const config = loadConfig();
const log = createLogger(config, 'api');
const ctx = createContext(config, log);
const { app } = await buildApp(ctx, { push: createPushProvider(config, log) });

const shutdown = async (signal: string) => {
  log.info({ signal }, 'shutting down');
  await app.close();
  await closeContext(ctx);
  process.exit(0);
};
process.once('SIGTERM', () => void shutdown('SIGTERM'));
process.once('SIGINT', () => void shutdown('SIGINT'));

await app.listen({ host: config.HOST, port: config.PORT });
