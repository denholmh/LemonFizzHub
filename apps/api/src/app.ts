import cookie from '@fastify/cookie';
import cors from '@fastify/cors';
import helmet from '@fastify/helmet';
import rateLimit from '@fastify/rate-limit';
import Fastify, { type FastifyBaseLogger } from 'fastify';
import { dashboardRoutes } from './admin/dashboard';
import { RequestStats, recordError } from './admin/health';
import { adminRoutes } from './admin/routes';
import { statusRoutes } from './admin/status';
import { renewalRoutes } from './agreements/renewals';
import { agreementRoutes } from './agreements/routes';
import { spaceBoardRoutes } from './agreements/spaceBoard';
import { fizzRoutes } from './ai/fizz';
import { aiRoutes } from './ai/routes';
import { announcementRoutes } from './announcements/routes';
import { auditRoutes } from './audit/log';
import { registerAuth } from './auth/plugin';
import { authRoutes } from './auth/routes';
import { chatRoutes } from './chat/routes';
import { ChatService } from './chat/service';
import type { AppContext } from './context';
import { fileRoutes } from './files/routes';
import { formRoutes } from './forms/routes';
import { knowledgeRoutes } from './knowledge/routes';
import { HttpError } from './lib/errors';
import type { PushProvider } from './notifications/push';
import { notificationRoutes } from './notifications/routes';
import { applicationRoutes } from './people/applications';
import { businessRoutes } from './people/businesses';
import { businessDocumentRoutes } from './people/documents';
import { importRoutes } from './people/import';
import { myBusinessRoutes } from './people/myBusiness';
import { peopleRoutes } from './people/routes';
import { attachRealtime } from './realtime/server';
import { rosteringRoutes } from './rostering/routes';
import { taskRoutes } from './tasks/routes';

export interface BuildOptions {
  push: Pick<PushProvider, 'isValidToken'>;
}

export async function buildApp(ctx: AppContext, options: BuildOptions) {
  const app = Fastify({
    loggerInstance: ctx.log as FastifyBaseLogger,
    trustProxy: ctx.config.TRUST_PROXY,
    bodyLimit: 256 * 1024,
  });

  await app.register(helmet, { contentSecurityPolicy: false });
  await app.register(cors, {
    origin: ctx.config.webOrigins,
    credentials: true,
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'],
  });
  await app.register(cookie);
  await app.register(rateLimit, {
    global: true,
    max: 300,
    timeWindow: '1 minute',
    redis: ctx.redis,
    nameSpace: 'lf-rl:',
  });

  app.setErrorHandler((error, req, reply) => {
    if (error instanceof HttpError) {
      return reply
        .code(error.statusCode)
        .send({ error: error.code, message: error.message, details: error.details });
    }
    const status = (error as { statusCode?: number }).statusCode ?? 500;
    if (status === 429) {
      return reply
        .code(429)
        .send({ error: 'rate_limited', message: 'Too many requests. Please wait and try again.' });
    }
    if (status >= 400 && status < 500) {
      return reply.code(status).send({ error: 'bad_request', message: (error as Error).message });
    }
    req.log.error({ err: error }, 'unhandled error');
    recordError(ctx.redis, {
      source: 'api',
      where: `${req.method} ${req.routeOptions.url ?? req.url.split('?')[0]}`,
      status: 500,
      message: (error as Error).message ?? String(error),
    });
    return reply.code(500).send({ error: 'internal', message: 'Something went wrong. Please try again.' });
  });

  registerAuth(app, ctx);
  const { api: realtime } = attachRealtime(app, ctx);
  const chat = new ChatService(ctx, realtime);

  // How busy and how fast the API is, for System status. Health checks don't count.
  const stats = new RequestStats(ctx.redis);
  stats.start();
  app.addHook('onResponse', async (req, reply) => {
    const route = req.routeOptions.url;
    if (route === '/healthz' || route === '/readyz') return;
    stats.record(reply.elapsedTime, reply.statusCode);
  });
  app.addHook('onClose', async () => stats.stop());

  app.get('/healthz', { config: { rateLimit: false } }, async () => ({ ok: true }));
  app.get('/readyz', { config: { rateLimit: false } }, async (_req, reply) => {
    try {
      await ctx.sql`select 1`;
      await ctx.redis.ping();
      return { ok: true };
    } catch (err) {
      return reply.code(503).send({ ok: false, error: (err as Error).message });
    }
  });

  authRoutes(app, ctx);
  peopleRoutes(app, ctx);
  myBusinessRoutes(app, ctx);
  agreementRoutes(app, ctx, realtime);
  businessDocumentRoutes(app, ctx);
  applicationRoutes(app, ctx);
  spaceBoardRoutes(app, ctx);
  renewalRoutes(app, ctx);
  await fileRoutes(app, ctx);
  chatRoutes(app, chat);
  notificationRoutes(app, ctx, options.push);
  adminRoutes(app, ctx, realtime);
  auditRoutes(app, ctx);
  dashboardRoutes(app, ctx);
  statusRoutes(app, ctx);
  businessRoutes(app, ctx, realtime);
  importRoutes(app, ctx, realtime);
  rosteringRoutes(app, ctx, realtime);
  aiRoutes(app, ctx);
  fizzRoutes(app, ctx);
  announcementRoutes(app, ctx);
  knowledgeRoutes(app, ctx);
  formRoutes(app, ctx);
  taskRoutes(app, ctx);

  return { app, realtime, chat };
}
