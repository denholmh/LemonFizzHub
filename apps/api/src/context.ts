import type { ServerToClientEvents } from '@lemonfizz/shared';
import type { FastifyBaseLogger } from 'fastify';
import { Redis } from 'ioredis';
import type { Sql } from 'postgres';
import { watchedMailer } from './admin/health';
import { claudeAssistant, type RosterAssistant } from './ai/assistant';
import { claudeFizz, type FizzModel } from './ai/fizz';
import { AccessTokens } from './auth/tokens';
import type { Config } from './config';
import { createDb, type Db } from './db/client';
import { FileLinks } from './files/sign';
import { diskStore, type FileStore } from './files/store';
import { createMailer, type Mailer } from './mail/mailer';
import { createNotifyQueue, type NotifyQueue } from './notifications/queue';
import { httpEngine, type RosterEngine } from './rostering/engine';

export type EmitArgs<E extends keyof ServerToClientEvents> = Parameters<ServerToClientEvents[E]>;

/** Server -> client realtime fan-out. Implemented by Socket.IO in the API and the Redis emitter in the worker. */
export interface RealtimeEmitter {
  toUsers<E extends keyof ServerToClientEvents>(userIds: string[], event: E, ...args: EmitArgs<E>): void;
  disconnectUser(userId: string): void;
}

export interface RealtimeApi extends RealtimeEmitter {
  /** Users with a connected client that currently has this conversation on screen. */
  focusedUserIds(conversationId: string): Promise<string[]>;
}

export interface AppContext {
  config: Config;
  db: Db;
  sql: Sql;
  redis: Redis;
  notifyQueue: NotifyQueue;
  mailer: Mailer;
  tokens: AccessTokens;
  /** Drafts rosters (services/roster-engine). */
  engine: RosterEngine;
  /** The AI assistant, or null when no Claude API key is set. */
  assistant: RosterAssistant | null;
  /** Fizz, the assistant for everyone; null without a Claude API key. */
  fizz: FizzModel | null;
  /** Shared files, and the signed links that serve them. */
  files: FileStore;
  fileLinks: FileLinks;
  log: FastifyBaseLogger;
}

export interface ContextOverrides {
  mailer?: Mailer;
  engine?: RosterEngine;
  assistant?: RosterAssistant | null;
  fizz?: FizzModel | null;
}

export function createContext(
  config: Config,
  log: FastifyBaseLogger,
  overrides: ContextOverrides = {},
): AppContext {
  const { db, sql } = createDb(config.DATABASE_URL);
  const redis = new Redis(config.REDIS_URL, { maxRetriesPerRequest: 3, lazyConnect: false });
  return {
    config,
    db,
    sql,
    redis,
    notifyQueue: createNotifyQueue(config.REDIS_URL),
    mailer: watchedMailer(overrides.mailer ?? createMailer(config, log), redis),
    tokens: new AccessTokens(config.JWT_SECRET, config.ACCESS_TOKEN_TTL_MINUTES),
    engine: overrides.engine ?? httpEngine(config.ENGINE_URL),
    assistant:
      overrides.assistant !== undefined
        ? overrides.assistant
        : config.ANTHROPIC_API_KEY
          ? claudeAssistant(config.ANTHROPIC_API_KEY, config.AI_MODEL, log)
          : null,
    fizz:
      overrides.fizz !== undefined
        ? overrides.fizz
        : config.ANTHROPIC_API_KEY
          ? claudeFizz(config.ANTHROPIC_API_KEY, config.AI_MODEL, log)
          : null,
    files: diskStore(config.FILES_DIR),
    fileLinks: new FileLinks(config.JWT_SECRET),
    log,
  };
}

export async function closeContext(ctx: AppContext) {
  await ctx.notifyQueue.close();
  ctx.redis.disconnect();
  await ctx.sql.end({ timeout: 5 });
}

export const userRoom = (userId: string) => `user:${userId}`;
export const focusRoom = (conversationId: string) => `focus:${conversationId}`;
