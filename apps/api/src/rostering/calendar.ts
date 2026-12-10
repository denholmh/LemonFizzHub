import { addDays, type CalendarFeedDto, type CalendarFeedStateDto, todayIn } from '@lemonfizz/shared';
import { and, eq, gte, lt } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { requireActor } from '../auth/plugin';
import { primaryWebOrigin } from '../config';
import type { AppContext } from '../context';
import { calendarFeeds, shiftAssignments, shifts, users } from '../db/schema';
import { notFound, parse } from '../lib/errors';
import { randomToken } from '../lib/ids';
import { rangeBounds, tzOr } from './common';
import { shiftsCalendar } from './ics';
import { listShifts } from './shifts';

/** How far back and ahead a subscribed calendar sees. */
export const FEED_DAYS_BACK = 30;
export const FEED_DAYS_AHEAD = 92;

// randomToken() is 32 bytes of base64url: 43 characters.
const feedParams = z.object({ file: z.string().regex(/^[A-Za-z0-9_-]{43}\.ics$/) });

type FeedRow = typeof calendarFeeds.$inferSelect;

export function calendarRoutes(app: FastifyInstance, ctx: AppContext) {
  const toDto = (row: FeedRow): CalendarFeedDto => {
    const url = `${ctx.config.API_ORIGIN.replace(/\/$/, '')}/calendar/${row.token}.ics`;
    const webcalUrl = url.replace(/^https?:/, 'webcal:');
    return {
      url,
      webcalUrl,
      googleUrl: `https://calendar.google.com/calendar/render?cid=${encodeURIComponent(webcalUrl)}`,
      createdAt: row.createdAt.toISOString(),
      lastFetchedAt: row.lastFetchedAt?.toISOString() ?? null,
    };
  };

  app.get('/me/calendar-feed', async (req): Promise<CalendarFeedStateDto> => {
    const actor = requireActor(req);
    const [row] = await ctx.db.select().from(calendarFeeds).where(eq(calendarFeeds.userId, actor.id));
    return { feed: row ? toDto(row) : null };
  });

  /** Makes a link, replacing any earlier one, which stops working. */
  app.post('/me/calendar-feed', async (req): Promise<CalendarFeedDto> => {
    const actor = requireActor(req);
    const values = { token: randomToken(), createdAt: new Date(), lastFetchedAt: null };
    const [row] = await ctx.db
      .insert(calendarFeeds)
      .values({ userId: actor.id, ...values })
      .onConflictDoUpdate({ target: calendarFeeds.userId, set: values })
      .returning();
    if (!row) throw new Error('calendar feed not saved');
    return toDto(row);
  });

  app.delete('/me/calendar-feed', async (req, reply) => {
    const actor = requireActor(req);
    await ctx.db.delete(calendarFeeds).where(eq(calendarFeeds.userId, actor.id));
    return reply.code(204).send();
  });

  /**
   * The feed itself. No sign-in: calendar apps fetch it on their own, so the token is the key.
   * Logged at warn only, so the token in the address stays out of the request log.
   */
  app.get('/calendar/:file', { logLevel: 'warn' }, async (req, reply) => {
    const { file } = parse(feedParams, req.params);
    const token = file.slice(0, -'.ics'.length);
    const [found] = await ctx.db
      .select({ userId: calendarFeeds.userId, status: users.status })
      .from(calendarFeeds)
      .innerJoin(users, eq(users.id, calendarFeeds.userId))
      .where(eq(calendarFeeds.token, token));
    if (!found || found.status === 'disabled') throw notFound('This calendar link no longer works');

    const timezone = tzOr(null);
    const today = todayIn(timezone);
    const bounds = rangeBounds(addDays(today, -FEED_DAYS_BACK), addDays(today, FEED_DAYS_AHEAD), timezone);
    const list = await listShifts(
      ctx.db,
      and(
        eq(shiftAssignments.userId, found.userId),
        eq(shifts.status, 'published'),
        gte(shifts.startsAt, bounds.from),
        lt(shifts.startsAt, bounds.to),
      ),
    );
    await ctx.db
      .update(calendarFeeds)
      .set({ lastFetchedAt: new Date() })
      .where(eq(calendarFeeds.userId, found.userId));

    const body = shiftsCalendar({
      name: 'Lemon Fizz shifts',
      shifts: list,
      shiftsUrl: `${primaryWebOrigin(ctx.config)}/shifts`,
    });
    return reply
      .header('content-type', 'text/calendar; charset=utf-8')
      .header('content-disposition', 'inline; filename="lemon-fizz-shifts.ics"')
      .header('cache-control', 'private, max-age=300')
      .send(body);
  });
}
