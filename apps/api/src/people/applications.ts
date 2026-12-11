import {
  type AcceptResultDto,
  type ApplicationDto,
  type ApplyOptionsDto,
  acceptApplicationSchema,
  applicationSchema,
  DEFAULT_TIMEZONE,
  declineApplicationSchema,
  todayIn,
} from '@lemonfizz/shared';
import { and, asc, desc, eq, inArray } from 'drizzle-orm';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { Actor } from '../access/actor';
import { audit } from '../audit/log';
import { requireActor } from '../auth/plugin';
import type { AppContext } from '../context';
import { agreementTypes, applications, businesses, shops, users } from '../db/schema';
import { conflict, forbidden, HttpError, notFound, parse, unauthorized } from '../lib/errors';
import { newId } from '../lib/ids';
import { plainEmail } from '../mail/templates';
import { notifyUsers, usersWithPermission } from '../rostering/common';

const MANAGE = 'people.manage' as const;
const idParams = z.object({ id: z.uuid() });
const listQuery = z.object({
  status: z.enum(['new', 'waiting', 'accepted', 'declined', 'all']).default('new'),
});
type Row = typeof applications.$inferSelect;

/** Applications an admin may handle: any shop they manage people at, or none chosen. */
function inScope(actor: Actor, row: Pick<Row, 'shopIds'>) {
  const scope = actor.scopeOf(MANAGE);
  if (scope === 'all') return true;
  if (scope === 'none') return false;
  return row.shopIds.length === 0 || row.shopIds.some((s) => scope.includes(s));
}

/**
 * Joining the collective: a public form (or the website posting to it) makes an application; admins
 * who manage people are told, and accept it, which sets the business up through the app's own
 * endpoints as that admin, or decline it with an optional note to the applicant.
 */
export function applicationRoutes(app: FastifyInstance, ctx: AppContext) {
  const db = ctx.db;

  async function dtos(rows: Row[]): Promise<ApplicationDto[]> {
    if (rows.length === 0) return [];
    const shopRows = await db.select({ id: shops.id, name: shops.name }).from(shops);
    const typeIds = rows.flatMap((r) => (r.agreementTypeId ? [r.agreementTypeId] : []));
    const types = typeIds.length
      ? await db
          .select({ id: agreementTypes.id, name: agreementTypes.name })
          .from(agreementTypes)
          .where(inArray(agreementTypes.id, typeIds))
      : [];
    const businessIds = rows.flatMap((r) => (r.businessId ? [r.businessId] : []));
    const made = businessIds.length
      ? await db
          .select({ id: businesses.id, name: businesses.name })
          .from(businesses)
          .where(inArray(businesses.id, businessIds))
      : [];
    const deciderIds = rows.flatMap((r) => (r.decidedBy ? [r.decidedBy] : []));
    const deciders = deciderIds.length
      ? await db.select({ id: users.id, name: users.name }).from(users).where(inArray(users.id, deciderIds))
      : [];
    const named = <T extends { id: string; name: string }>(list: T[], id: string | null) => {
      const found = id ? list.find((x) => x.id === id) : undefined;
      return found ? { id: found.id, name: found.name } : null;
    };
    return rows.map((r) => ({
      id: r.id,
      status: r.status,
      businessName: r.businessName,
      craft: r.craft,
      contactName: r.contactName,
      email: r.email,
      phone: r.phone,
      shops: r.shopIds.flatMap((id) => {
        const s = named(shopRows, id);
        return s ? [s] : [];
      }),
      agreementType: named(types, r.agreementTypeId),
      startsOn: r.startsOn,
      links: r.links,
      message: r.message,
      createdAt: r.createdAt.toISOString(),
      business: named(made, r.businessId),
      decidedBy: named(deciders, r.decidedBy),
      decidedAt: r.decidedAt?.toISOString() ?? null,
    }));
  }

  async function loadOne(actor: Actor, id: string) {
    const [row] = await db.select().from(applications).where(eq(applications.id, id)).limit(1);
    if (!row) throw notFound('Application not found');
    if (!inScope(actor, row)) throw forbidden();
    return row;
  }

  /** For the public form: open shops and kinds of agreement, by name. */
  app.get(
    '/apply/options',
    async (): Promise<ApplyOptionsDto> => ({
      shops: await db
        .select({ id: shops.id, name: shops.name })
        .from(shops)
        .where(eq(shops.active, true))
        .orderBy(asc(shops.name)),
      agreementTypes: await db
        .select({ id: agreementTypes.id, name: agreementTypes.name })
        .from(agreementTypes)
        .where(eq(agreementTypes.active, true))
        .orderBy(asc(agreementTypes.name)),
    }),
  );

  /** Anyone can apply; a few times an hour from one place, so it can't be used to spam the team. */
  app.post(
    '/applications',
    { config: { rateLimit: { max: 5, timeWindow: '1 hour' } } },
    async (req: FastifyRequest, reply) => {
      const input = parse(applicationSchema, req.body);
      // Filled in by bots: thank them and keep nothing.
      if (input.website) return reply.code(202).send();
      const open = await db.select({ id: shops.id }).from(shops).where(eq(shops.active, true));
      const shopIds = [...new Set(input.shopIds)].filter((id) => open.some((s) => s.id === id));
      const [type] = input.agreementTypeId
        ? await db
            .select({ id: agreementTypes.id })
            .from(agreementTypes)
            .where(and(eq(agreementTypes.id, input.agreementTypeId), eq(agreementTypes.active, true)))
        : [];
      const id = newId();
      await db.insert(applications).values({
        id,
        businessName: input.businessName,
        craft: input.craft,
        contactName: input.contactName,
        email: input.email.toLowerCase(),
        phone: input.phone,
        shopIds,
        agreementTypeId: type?.id ?? null,
        startsOn: input.startsOn,
        links: input.links,
        message: input.message,
      });
      const admins = new Set<string>();
      for (const shopId of shopIds.length ? shopIds : [null]) {
        for (const u of await usersWithPermission(db, MANAGE, shopId)) admins.add(u);
      }
      await notifyUsers(ctx, [...admins], {
        type: 'application.received',
        title: `New application: ${input.businessName}`,
        body: `${input.contactName}${input.craft ? `, ${input.craft}` : ''}. Have a look on Businesses → Applications.`,
        data: { applicationId: id },
      });
      await ctx.mailer.send(
        plainEmail({
          to: input.email.toLowerCase(),
          name: input.contactName,
          subject: 'Thanks for applying to Lemon Fizz',
          paragraphs: [
            `Thanks for applying for ${input.businessName}. We've got your application, and someone from the team will be in touch.`,
            "You don't need to do anything else for now.",
          ],
        }),
      );
      return reply.code(202).send();
    },
  );

  app.get('/applications', async (req): Promise<ApplicationDto[]> => {
    const actor = requireActor(req);
    if (actor.scopeOf(MANAGE) === 'none') throw forbidden();
    const { status } = parse(listQuery, req.query);
    const rows = await db
      .select()
      .from(applications)
      .where(status === 'all' ? undefined : eq(applications.status, status))
      .orderBy(desc(applications.createdAt))
      .limit(200);
    return dtos(rows.filter((r) => inScope(actor, r)));
  });

  /**
   * Sets the business up as the admin, through the app's own endpoints so every check and side
   * effect applies: the business and its shops (and so its chats), its login, and a draft
   * agreement sent for signing, which brings its onboarding. Each step is reported; a later step
   * that fails can be finished by hand on the business page.
   */
  app.post('/applications/:id/accept', async (req): Promise<AcceptResultDto> => {
    const actor = requireActor(req);
    const { id } = parse(idParams, req.params);
    const input = parse(acceptApplicationSchema, req.body);
    const row = await loadOne(actor, id);
    if (row.status !== 'new' && row.status !== 'waiting')
      throw conflict('This application has already been dealt with');
    const authorization = req.headers.authorization;
    if (!authorization) throw unauthorized();
    const call = async <T>(method: 'POST', url: string, payload?: unknown) => {
      const res = await app.inject({ method, url, payload: payload as object, headers: { authorization } });
      const body = res.body ? JSON.parse(res.body) : undefined;
      return { ok: res.statusCode < 400, status: res.statusCode, body: body as T & { message?: string } };
    };
    const today = todayIn(DEFAULT_TIMEZONE);
    const startsLater = !!input.agreement && input.agreement.startsOn > today;
    const made = await call<{ id: string; name: string }>('POST', '/businesses', {
      name: input.name,
      craft: input.craft,
      shopIds: input.shopIds,
      status: startsLater ? 'upcoming' : 'active',
    });
    if (!made.ok)
      throw new HttpError(made.status, 'accept_failed', made.body?.message ?? "Couldn't create the business");
    const business = { id: made.body.id, name: made.body.name };
    const steps: AcceptResultDto['steps'] = [{ step: `Added ${business.name}`, ok: true, message: null }];

    const person = await call('POST', `/businesses/${business.id}/people`, {
      email: input.email,
      name: input.contactName,
    });
    steps.push({
      step: `Gave ${input.contactName} a login`,
      ok: person.ok,
      message: person.ok ? null : (person.body?.message ?? null),
    });

    if (input.agreement) {
      const agreement = await call<{ id: string }>('POST', `/businesses/${business.id}/agreements`, {
        shopId: input.agreement.shopId,
        typeId: input.agreement.typeId,
        spaceId: input.agreement.spaceId,
        startsOn: input.agreement.startsOn,
        status: 'draft',
      });
      steps.push({
        step: 'Drafted their agreement',
        ok: agreement.ok,
        message: agreement.ok ? null : (agreement.body?.message ?? null),
      });
      if (agreement.ok && input.agreement.askToSign) {
        const asked = await call('POST', `/agreements/${agreement.body.id}/request-signature`);
        steps.push({
          step: 'Asked them to sign it',
          ok: asked.ok,
          message: asked.ok ? null : (asked.body?.message ?? null),
        });
      }
    }

    await db
      .update(applications)
      .set({ status: 'accepted', businessId: business.id, decidedBy: actor.id, decidedAt: new Date() })
      .where(eq(applications.id, id));
    await audit(
      db,
      actor,
      {
        action: 'application.accepted',
        summary: `Accepted ${row.businessName}'s application`,
        target: { type: 'business', id: business.id, name: business.name },
        details: { applicationId: id, steps },
      },
      req,
    );
    const [dto] = await dtos([await loadOne(actor, id)]);
    if (!dto) throw notFound('Application not found');
    return { application: dto, business, steps };
  });

  /** Not yet: they go on the waiting list for a space, oldest first. */
  app.post('/applications/:id/wait', async (req): Promise<ApplicationDto> => {
    const actor = requireActor(req);
    const { id } = parse(idParams, req.params);
    const row = await loadOne(actor, id);
    if (row.status !== 'new') throw conflict('Only new applications can go on the waiting list');
    await db
      .update(applications)
      .set({ status: 'waiting', decidedBy: actor.id, decidedAt: new Date() })
      .where(eq(applications.id, id));
    const [dto] = await dtos([await loadOne(actor, id)]);
    if (!dto) throw notFound('Application not found');
    return dto;
  });

  app.post('/applications/:id/decline', async (req): Promise<ApplicationDto> => {
    const actor = requireActor(req);
    const { id } = parse(idParams, req.params);
    const input = parse(declineApplicationSchema, req.body);
    const row = await loadOne(actor, id);
    if (row.status !== 'new' && row.status !== 'waiting')
      throw conflict('This application has already been dealt with');
    await db
      .update(applications)
      .set({ status: 'declined', decidedBy: actor.id, decidedAt: new Date() })
      .where(eq(applications.id, id));
    if (input.message) {
      await ctx.mailer.send(
        plainEmail({
          to: row.email,
          name: row.contactName,
          subject: `Your application to Lemon Fizz`,
          paragraphs: input.message.split(/\n{2,}/),
        }),
      );
    }
    await audit(
      db,
      actor,
      {
        action: 'application.declined',
        summary: `Declined ${row.businessName}'s application${input.message ? ', with a note' : ''}`,
        details: { applicationId: id },
      },
      req,
    );
    const [dto] = await dtos([await loadOne(actor, id)]);
    if (!dto) throw notFound('Application not found');
    return dto;
  });
}
