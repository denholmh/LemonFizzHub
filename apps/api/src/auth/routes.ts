import {
  type AuthResponse,
  magicLinkRequestSchema,
  refreshRequestSchema,
  verifyLoginSchema,
} from '@lemonfizz/shared';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { loadActor } from '../access/actor';
import type { AppContext } from '../context';
import { parse, unauthorized } from '../lib/errors';
import { buildMe } from '../people/me';
import {
  consumeLogin,
  createSession,
  type IssuedSession,
  refreshSession,
  requestMagicLink,
  revokeSession,
} from './service';

const REFRESH_COOKIE = 'lf_rt';

export function authRoutes(app: FastifyInstance, ctx: AppContext) {
  const cookieOptions = {
    httpOnly: true,
    secure: ctx.config.isProd,
    sameSite: 'lax' as const,
    path: '/auth',
    maxAge: ctx.config.REFRESH_TOKEN_TTL_DAYS * 86_400,
  };

  async function respond(reply: FastifyReply, issued: IssuedSession): Promise<AuthResponse> {
    const actor = await loadActor(ctx.db, issued.userId);
    if (!actor) throw unauthorized();
    // Web: refresh token lives in an httpOnly cookie. Mobile: the app stores the body copy in secure storage.
    reply.setCookie(REFRESH_COOKIE, issued.refreshToken, cookieOptions);
    return {
      accessToken: issued.accessToken,
      accessTokenExpiresAt: issued.accessTokenExpiresAt.toISOString(),
      refreshToken: issued.refreshToken,
      user: await buildMe(ctx.db, actor),
    };
  }

  const refreshTokenFrom = (req: FastifyRequest): string | undefined => {
    const body = parse(refreshRequestSchema, req.body);
    return body.refreshToken ?? req.cookies[REFRESH_COOKIE];
  };

  app.post(
    '/auth/magic-link',
    {
      config: {
        rateLimit: {
          max: 5,
          timeWindow: '15 minutes',
          // Run after body parsing so the key really is per email (onRequest would see no body).
          hook: 'preHandler',
          keyGenerator: (req: FastifyRequest) => {
            const email = (req.body as { email?: unknown } | undefined)?.email;
            return `magic:${req.ip}:${typeof email === 'string' ? email.toLowerCase() : ''}`;
          },
        },
      },
    },
    async (req, reply) => {
      const { email } = parse(magicLinkRequestSchema, req.body);
      await requestMagicLink(ctx, email);
      return reply.code(202).send();
    },
  );

  app.post(
    '/auth/verify',
    { config: { rateLimit: { max: 20, timeWindow: '15 minutes' } } },
    async (req, reply) => {
      const input = parse(verifyLoginSchema, req.body);
      const userId = await consumeLogin(ctx, input);
      if (!userId)
        throw unauthorized('That sign-in link or code is invalid or has expired. Request a new one.');
      const issued = await createSession(ctx, userId, req.headers['user-agent']);
      return respond(reply, issued);
    },
  );

  app.post('/auth/refresh', async (req, reply) => {
    const token = refreshTokenFrom(req);
    const issued = token ? await refreshSession(ctx, token) : null;
    if (!issued) {
      reply.clearCookie(REFRESH_COOKIE, { path: '/auth' });
      throw unauthorized('Your session has ended. Please sign in again.');
    }
    return respond(reply, issued);
  });

  app.post('/auth/logout', async (req, reply) => {
    const token = refreshTokenFrom(req);
    if (token) await revokeSession(ctx, token);
    reply.clearCookie(REFRESH_COOKIE, { path: '/auth' });
    return reply.code(204).send();
  });
}
