import type { Permission } from '@lemonfizz/shared';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { type Actor, loadActor } from '../access/actor';
import type { AppContext } from '../context';
import { forbidden, unauthorized } from '../lib/errors';

declare module 'fastify' {
  interface FastifyRequest {
    actor: Actor | null;
    sessionId: string | null;
  }
}

/** Reads the bearer token (if any) and loads the actor onto the request. */
export function registerAuth(app: FastifyInstance, ctx: AppContext) {
  app.decorateRequest('actor', null);
  app.decorateRequest('sessionId', null);

  app.addHook('preHandler', async (req) => {
    const header = req.headers.authorization;
    if (!header?.startsWith('Bearer ')) return;
    const claims = await ctx.tokens.verify(header.slice(7));
    if (!claims) return;
    const actor = await loadActor(ctx.db, claims.userId);
    if (!actor || actor.status === 'disabled') return;
    req.actor = actor;
    req.sessionId = claims.sessionId;
  });
}

export function requireActor(req: FastifyRequest): Actor {
  if (!req.actor) throw unauthorized();
  return req.actor;
}

export function requirePermission(
  req: FastifyRequest,
  permission: Permission,
  shopId?: string | null,
): Actor {
  const actor = requireActor(req);
  if (!actor.can(permission, shopId)) throw forbidden();
  return actor;
}
