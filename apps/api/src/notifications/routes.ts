import type { NotificationDto, NotificationType } from '@lemonfizz/shared';
import {
  listNotificationsQuerySchema,
  registerDeviceSchema,
  unregisterDeviceSchema,
} from '@lemonfizz/shared';
import { and, desc, eq, isNull, lt } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { requireActor } from '../auth/plugin';
import type { AppContext } from '../context';
import { devices, notifications } from '../db/schema';
import { badRequest, parse } from '../lib/errors';
import { newId } from '../lib/ids';
import type { PushProvider } from './push';

const idParams = z.object({ id: z.uuid() });

export function notificationRoutes(
  app: FastifyInstance,
  ctx: AppContext,
  push: Pick<PushProvider, 'isValidToken'>,
) {
  /** Registers (or re-assigns) a device for push. A token follows whoever last signed in on that device. */
  app.post('/devices', async (req, reply) => {
    const actor = requireActor(req);
    const input = parse(registerDeviceSchema, req.body);
    if (input.platform !== 'web' && !push.isValidToken(input.pushToken))
      throw badRequest('Invalid push token');
    const now = new Date();
    await ctx.db
      .insert(devices)
      .values({
        id: newId(),
        userId: actor.id,
        platform: input.platform,
        pushToken: input.pushToken,
        appVersion: input.appVersion,
        lastSeenAt: now,
      })
      .onConflictDoUpdate({
        target: devices.pushToken,
        set: {
          userId: actor.id,
          platform: input.platform,
          appVersion: input.appVersion ?? null,
          lastSeenAt: now,
          disabledAt: null,
        },
      });
    return reply.code(204).send();
  });

  /** Called on sign-out so the device stops receiving this user's notifications. */
  app.post('/devices/unregister', async (req, reply) => {
    const actor = requireActor(req);
    const { pushToken } = parse(unregisterDeviceSchema, req.body);
    await ctx.db.delete(devices).where(and(eq(devices.pushToken, pushToken), eq(devices.userId, actor.id)));
    return reply.code(204).send();
  });

  app.get('/notifications', async (req): Promise<NotificationDto[]> => {
    const actor = requireActor(req);
    const { before, limit } = parse(listNotificationsQuerySchema, req.query);
    const rows = await ctx.db
      .select()
      .from(notifications)
      .where(and(eq(notifications.userId, actor.id), before ? lt(notifications.id, before) : undefined))
      .orderBy(desc(notifications.id))
      .limit(limit);
    return rows.map((n) => ({
      id: n.id,
      type: n.type as NotificationType,
      title: n.title,
      body: n.body,
      data: n.data,
      createdAt: n.createdAt.toISOString(),
      readAt: n.readAt?.toISOString() ?? null,
    }));
  });

  app.post('/notifications/:id/read', async (req, reply) => {
    const actor = requireActor(req);
    const { id } = parse(idParams, req.params);
    await ctx.db
      .update(notifications)
      .set({ readAt: new Date() })
      .where(and(eq(notifications.id, id), eq(notifications.userId, actor.id), isNull(notifications.readAt)));
    return reply.code(204).send();
  });

  app.post('/notifications/read-all', async (req, reply) => {
    const actor = requireActor(req);
    await ctx.db
      .update(notifications)
      .set({ readAt: new Date() })
      .where(and(eq(notifications.userId, actor.id), isNull(notifications.readAt)));
    return reply.code(204).send();
  });
}
