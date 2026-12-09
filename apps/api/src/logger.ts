import type { FastifyBaseLogger } from 'fastify';
import { pino } from 'pino';
import type { Config } from './config';

export function createLogger(config: Config, name: string): FastifyBaseLogger {
  return pino({
    name,
    level: config.LOG_LEVEL,
    redact: ['req.headers.authorization', 'req.headers.cookie', 'refreshToken', 'token', 'code'],
    transport: config.isProd || config.NODE_ENV === 'test' ? undefined : { target: 'pino-pretty' },
  }) as FastifyBaseLogger;
}
