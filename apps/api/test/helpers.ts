import { type ChildProcess, spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { AuthResponse, ClientToServerEvents, ServerToClientEvents } from '@lemonfizz/shared';
import { REALTIME_PATH } from '@lemonfizz/shared';
import { Worker } from 'bullmq';
import { Redis } from 'ioredis';
import postgres from 'postgres';
import { io, type Socket } from 'socket.io-client';
import { buildApp } from '../src/app';
import { loadConfig } from '../src/config';
import { type AppContext, closeContext, createContext } from '../src/context';
import { createLogger } from '../src/logger';
import { MemoryMailer } from '../src/mail/mailer';
import { defaultMigrationsFolder, runMigrations } from '../src/migrate';
import { createProcessor } from '../src/notifications/processor';
import type { PushMessage, PushProvider, PushReceipt, PushTicket } from '../src/notifications/push';
import { NOTIFY_QUEUE, type NotifyJob } from '../src/notifications/queue';
import { createRedisEmitter } from '../src/realtime/emitter';
import { seed } from '../src/seed';

const ADMIN_URL =
  process.env.TEST_ADMIN_DATABASE_URL ?? 'postgres://lemonfizz:lemonfizz@localhost:5432/postgres';
const TEST_DB = 'lemonfizz_test';
const TEST_DB_URL =
  process.env.TEST_DATABASE_URL ?? `postgres://lemonfizz:lemonfizz@localhost:5432/${TEST_DB}`;
const TEST_REDIS_URL = process.env.TEST_REDIS_URL ?? 'redis://localhost:6379/15';

/** Records pushes instead of sending them. Tokens listed in `gone` are reported as uninstalled. */
export class FakePushProvider implements PushProvider {
  readonly sent: PushMessage[] = [];
  readonly gone = new Set<string>();
  isValidToken(token: string) {
    return token.startsWith('ExponentPushToken[');
  }
  async send(messages: PushMessage[]): Promise<PushTicket[]> {
    this.sent.push(...messages);
    return messages.map((m, i) =>
      this.gone.has(m.token)
        ? { token: m.token, status: 'error', deviceGone: true, message: 'DeviceNotRegistered' }
        : { token: m.token, status: 'ok', receiptId: `r-${Date.now()}-${i}` },
    );
  }
  async receipts(ids: string[]): Promise<PushReceipt[]> {
    return ids.map((receiptId) => ({ receiptId, status: 'ok' }));
  }
}

export interface TestEnv {
  ctx: AppContext;
  baseUrl: string;
  mailer: MemoryMailer;
  /** Notification emails, kept apart from sign-in emails so tests can count either. */
  notifyMailer: MemoryMailer;
  push: FakePushProvider;
  close(): Promise<void>;
}

async function resetDatabase() {
  const admin = postgres(ADMIN_URL, { max: 1, onnotice: () => {} });
  try {
    await admin.unsafe(`drop database if exists ${TEST_DB} with (force)`);
    await admin.unsafe(`create database ${TEST_DB}`);
  } finally {
    await admin.end();
  }
  await runMigrations(TEST_DB_URL, defaultMigrationsFolder());
}

export async function startTestEnv(options: { engineUrl?: string } = {}): Promise<TestEnv> {
  await resetDatabase();
  const flush = new Redis(TEST_REDIS_URL);
  await flush.flushdb();
  flush.disconnect();

  const config = loadConfig({
    ...process.env,
    NODE_ENV: 'test',
    DATABASE_URL: TEST_DB_URL,
    REDIS_URL: TEST_REDIS_URL,
    WEB_ORIGIN: 'http://localhost:5173',
    // Nothing listens here unless a test starts the engine, so no test reaches a dev engine by accident.
    ENGINE_URL: options.engineUrl ?? 'http://127.0.0.1:9',
    FILES_DIR: mkdtempSync(path.join(tmpdir(), 'lemonfizz-files-')),
  });
  const log = createLogger(config, 'test');
  const mailer = new MemoryMailer();
  const ctx = createContext(config, log, { mailer });
  await seed(ctx.db);

  const push = new FakePushProvider();
  const notifyMailer = new MemoryMailer();
  const { app } = await buildApp(ctx, { push });
  await app.listen({ host: '127.0.0.1', port: 0 });
  const { port } = app.server.address() as AddressInfo;

  const workerRedis = new Redis(TEST_REDIS_URL);
  const worker = new Worker<NotifyJob>(
    NOTIFY_QUEUE,
    createProcessor({
      db: ctx.db,
      push,
      realtime: createRedisEmitter(workerRedis),
      queue: ctx.notifyQueue,
      log,
      mailer: notifyMailer,
      webOrigin: 'http://localhost:5173',
    }),
    { connection: { url: TEST_REDIS_URL }, concurrency: 1 },
  );
  await worker.waitUntilReady();

  return {
    ctx,
    baseUrl: `http://127.0.0.1:${port}`,
    mailer,
    notifyMailer,
    push,
    async close() {
      await worker.close();
      workerRedis.disconnect();
      await app.close();
      await closeContext(ctx);
      rmSync(config.FILES_DIR, { recursive: true, force: true });
    },
  };
}

export async function api<T = unknown>(
  env: TestEnv,
  method: string,
  path: string,
  options: { token?: string; body?: unknown } = {},
): Promise<{ status: number; body: T }> {
  const headers: Record<string, string> = {};
  if (options.body !== undefined) headers['content-type'] = 'application/json';
  if (options.token) headers.authorization = `Bearer ${options.token}`;
  const res = await fetch(`${env.baseUrl}${path}`, {
    method,
    headers,
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
  });
  const text = await res.text();
  return { status: res.status, body: (text ? JSON.parse(text) : undefined) as T };
}

export function lastCode(env: TestEnv, email: string): string {
  const mail = env.mailer.lastTo(email);
  const code = mail?.text.match(/code in the app: (\d{6})/)?.[1];
  if (!code) throw new Error(`no sign-in code emailed to ${email}`);
  return code;
}

export function lastLinkToken(env: TestEnv, email: string): string {
  const mail = env.mailer.lastTo(email);
  const token = mail?.text.match(/token=([^\s]+)/)?.[1];
  if (!token) throw new Error(`no sign-in link emailed to ${email}`);
  return decodeURIComponent(token);
}

export async function signIn(env: TestEnv, email: string): Promise<AuthResponse> {
  const req = await api(env, 'POST', '/auth/magic-link', { body: { email } });
  if (req.status !== 202) throw new Error(`magic-link returned ${req.status}`);
  const res = await api<AuthResponse>(env, 'POST', '/auth/verify', {
    body: { email, code: lastCode(env, email) },
  });
  if (res.status !== 200) throw new Error(`verify returned ${res.status}: ${JSON.stringify(res.body)}`);
  return res.body;
}

export type TestSocket = Socket<ServerToClientEvents, ClientToServerEvents>;

export async function connectSocket(env: TestEnv, token: string): Promise<TestSocket> {
  const socket: TestSocket = io(env.baseUrl, {
    path: REALTIME_PATH,
    transports: ['websocket'],
    auth: { token },
    reconnection: false,
  });
  await new Promise<void>((resolve, reject) => {
    socket.once('connect', () => resolve());
    socket.once('connect_error', (err) => reject(err));
  });
  return socket;
}

/** Resolves with the next matching event, or rejects after `ms`. */
export function nextEvent<E extends keyof ServerToClientEvents>(
  socket: TestSocket,
  event: E,
  ms = 3000,
): Promise<Parameters<ServerToClientEvents[E]>[0]> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`timed out waiting for ${event}`)), ms);
    // biome-ignore lint/suspicious/noExplicitAny: socket.io's typed once() is awkward to express generically
    (socket as any).once(event, (payload: Parameters<ServerToClientEvents[E]>[0]) => {
      clearTimeout(timer);
      resolve(payload);
    });
  });
}

/** True if the event does NOT arrive within `ms`. */
export function noEvent(socket: TestSocket, event: keyof ServerToClientEvents, ms = 500): Promise<boolean> {
  return new Promise((resolve) => {
    const handler = () => {
      clearTimeout(timer);
      resolve(false);
    };
    const timer = setTimeout(() => {
      // biome-ignore lint/suspicious/noExplicitAny: see above
      (socket as any).off(event, handler);
      resolve(true);
    }, ms);
    // biome-ignore lint/suspicious/noExplicitAny: see above
    (socket as any).once(event, handler);
  });
}

export async function waitFor<T>(
  fn: () => T | undefined | null | false | Promise<T | undefined | null | false>,
  ms = 5000,
): Promise<T> {
  const start = Date.now();
  while (Date.now() - start < ms) {
    const value = await fn();
    if (value) return value;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error('waitFor timed out');
}

const ENGINE_DIR = fileURLToPath(new URL('../../../services/roster-engine/', import.meta.url));

export interface TestEngine {
  url: string;
  stop(): Promise<void>;
}

/**
 * Starts the roster engine (Python + OR-Tools) for a test file. Uses TEST_ENGINE_URL if set,
 * else runs `python3 -m engine.server` (ENGINE_PYTHON picks another interpreter). Without
 * OR-Tools installed it returns null so the tests skip, except in CI, where it fails.
 */
export async function startEngine(): Promise<TestEngine | null> {
  if (process.env.TEST_ENGINE_URL) return { url: process.env.TEST_ENGINE_URL, stop: async () => {} };
  const port = 18000 + Math.floor(Math.random() * 2000);
  const child: ChildProcess = spawn(process.env.ENGINE_PYTHON ?? 'python3', ['-m', 'engine.server'], {
    cwd: ENGINE_DIR,
    env: { ...process.env, HOST: '127.0.0.1', PORT: String(port), LOG_LEVEL: 'WARNING' },
    stdio: ['ignore', 'ignore', 'pipe'],
  });
  let stderr = '';
  child.stderr?.on('data', (chunk) => {
    stderr += String(chunk);
  });
  child.on('error', (err) => {
    stderr += String(err);
  });
  const url = `http://127.0.0.1:${port}`;
  const stop = async () => {
    if (child.exitCode !== null) return;
    child.kill();
    await new Promise((resolve) => child.once('exit', resolve));
  };
  for (let i = 0; i < 150 && child.exitCode === null; i++) {
    try {
      if ((await fetch(`${url}/healthz`)).ok) return { url, stop };
    } catch {
      // not listening yet
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  await stop();
  const reason = stderr.trim().split('\n').at(-1) || 'it did not start';
  if (process.env.CI) throw new Error(`The roster engine is needed in CI but ${reason}`);
  console.warn(
    `Skipping roster engine tests (${reason}). To run them: pip install -r services/roster-engine/requirements.txt`,
  );
  return null;
}
