import {
  emailSchema,
  type ImportResultDto,
  type ImportRowResultDto,
  importPeopleSchema,
} from '@lemonfizz/shared';
import { inArray, sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { audit } from '../audit/log';
import { requireActor } from '../auth/plugin';
import { requestMagicLink } from '../auth/service';
import { syncAllDerivedConversations } from '../chat/membership';
import type { AppContext, RealtimeApi } from '../context';
import { businesses, businessMembers, businessShops, shops, users } from '../db/schema';
import { forbidden, parse } from '../lib/errors';
import { newId } from '../lib/ids';

const key = (s: string) => s.trim().toLowerCase().replace(/\s+/g, ' ');

/**
 * Imports people and businesses from a spreadsheet (a Connecteam export, say). A dry run says
 * exactly what would happen; the real run makes the logins and businesses, links them to their
 * shops, and keeps chats in step. Nothing existing is renamed or removed.
 */
export function importRoutes(app: FastifyInstance, ctx: AppContext, realtime: RealtimeApi) {
  app.post(
    '/import/people',
    { bodyLimit: 2 * 1024 * 1024, config: { rateLimit: { max: 20, timeWindow: '1 minute' } } },
    async (req): Promise<ImportResultDto> => {
      const actor = requireActor(req);
      if (!actor.can('people.manage', null)) {
        throw forbidden('Importing needs Add and edit businesses and vendor logins at every shop');
      }
      const input = parse(importPeopleSchema, req.body);
      const db = ctx.db;

      const allShops = await db.select({ id: shops.id, name: shops.name }).from(shops);
      const shopByName = new Map(allShops.map((s) => [key(s.name), s]));
      const emails = [
        ...new Set(
          input.rows.flatMap((r) => {
            const e = emailSchema.safeParse(r.email);
            return e.success ? [e.data] : [];
          }),
        ),
      ];
      const existingUsers = emails.length
        ? await db.select().from(users).where(inArray(users.email, emails))
        : [];
      const userByEmail = new Map(existingUsers.map((u) => [u.email, u]));
      const businessNames = [...new Set(input.rows.map((r) => key(r.business)).filter(Boolean))];
      const existingBusinesses = businessNames.length
        ? await db
            .select({ id: businesses.id, name: businesses.name })
            .from(businesses)
            .where(inArray(sql`lower(${businesses.name})`, businessNames))
        : [];
      const businessByKey = new Map(existingBusinesses.map((b) => [key(b.name), b]));

      // ── Plan ──
      const seen = new Set<string>();
      const newLogins = new Map<string, { name: string; phone: string | null }>();
      const newBusinesses = new Map<string, string>();
      const memberships: { email: string; business: string }[] = [];
      const links = new Set<string>();
      const results: ImportRowResultDto[] = [];

      for (const row of input.rows) {
        const problems: string[] = [];
        const parsed = emailSchema.safeParse(row.email);
        const email = parsed.success ? parsed.data : '';
        const existing = email ? userByEmail.get(email) : undefined;
        const name = row.name.trim();
        const businessKey = key(row.business);
        const foundShops = row.shops.map((s) => ({ name: s, shop: shopByName.get(key(s)) }));
        for (const s of foundShops) if (!s.shop) problems.push(`No shop called “${s.name}”`);

        let login: ImportRowResultDto['login'] = existing ? 'existing' : 'new';
        if (!email) {
          problems.unshift(row.email ? `“${row.email}” isn't an email address` : 'No email address');
          login = 'skipped';
        } else if (seen.has(email)) {
          problems.unshift('This email is on an earlier line too; only the first is used');
          login = 'skipped';
        } else if (!existing && !name) {
          problems.unshift('No name');
          login = 'skipped';
        }
        if (email) seen.add(email);

        const businessStatus: ImportRowResultDto['businessStatus'] = businessKey
          ? businessByKey.has(businessKey)
            ? 'existing'
            : 'new'
          : null;
        if (login !== 'skipped') {
          if (login === 'new') newLogins.set(email, { name, phone: row.phone.trim() || null });
          if (businessKey) {
            if (!businessByKey.has(businessKey) && !newBusinesses.has(businessKey)) {
              newBusinesses.set(businessKey, row.business.trim());
            }
            memberships.push({ email, business: businessKey });
            for (const s of foundShops) if (s.shop) links.add(`${businessKey}|${s.shop.id}`);
          } else if (foundShops.some((s) => s.shop)) {
            problems.push('Shops are linked through a business; add a business to link them');
          }
        }
        results.push({
          line: row.line,
          name: name || existing?.name || '',
          email: email || row.email,
          business: row.business.trim() || null,
          shops: foundShops.filter((s) => s.shop).map((s) => s.shop?.name ?? s.name),
          login,
          businessStatus: login === 'skipped' ? null : businessStatus,
          problems,
        });
      }

      // Links that already exist don't count.
      const existingLinks = existingBusinesses.length
        ? await db
            .select({ businessId: businessShops.businessId, shopId: businessShops.shopId })
            .from(businessShops)
            .where(
              inArray(
                businessShops.businessId,
                existingBusinesses.map((b) => b.id),
              ),
            )
        : [];
      const linked = new Set(
        existingLinks.map((l) => {
          const b = existingBusinesses.find((x) => x.id === l.businessId);
          return `${key(b?.name ?? '')}|${l.shopId}`;
        }),
      );
      const newLinks = [...links].filter((l) => !linked.has(l));

      const counts = {
        newLogins: newLogins.size,
        existingLogins: results.filter((r) => r.login === 'existing').length,
        newBusinesses: newBusinesses.size,
        shopLinks: newLinks.length,
        skipped: results.filter((r) => r.login === 'skipped').length,
      };
      if (input.dryRun) return { dryRun: true, rows: results, counts };

      // ── Apply ──
      const created = await db.transaction(async (tx) => {
        const userIds = new Map(existingUsers.map((u) => [u.email, u.id]));
        const loginRows = [...newLogins].map(([email, p]) => ({
          id: newId(),
          email,
          name: p.name,
          phone: p.phone,
          status: 'invited' as const,
        }));
        if (loginRows.length) await tx.insert(users).values(loginRows).onConflictDoNothing();
        for (const r of loginRows) userIds.set(r.email, r.id);

        const businessIds = new Map(existingBusinesses.map((b) => [key(b.name), b.id]));
        const businessRows = [...newBusinesses].map(([k, name]) => ({ id: newId(), key: k, name }));
        if (businessRows.length) {
          await tx
            .insert(businesses)
            .values(businessRows.map((b) => ({ id: b.id, name: b.name, status: 'active' as const })));
        }
        for (const b of businessRows) businessIds.set(b.key, b.id);

        const firstMember = new Set<string>();
        for (const m of memberships) {
          const businessId = businessIds.get(m.business);
          const userId = userIds.get(m.email);
          if (!businessId || !userId) continue;
          const isNew = businessRows.some((b) => b.key === m.business);
          await tx
            .insert(businessMembers)
            .values({
              businessId,
              userId,
              role: isNew && !firstMember.has(m.business) ? 'primary' : 'member',
            })
            .onConflictDoNothing();
          firstMember.add(m.business);
        }
        const linkRows = newLinks.flatMap((l) => {
          const [bk, shopId] = l.split('|');
          const businessId = businessIds.get(bk ?? '');
          return businessId && shopId ? [{ businessId, shopId }] : [];
        });
        if (linkRows.length) await tx.insert(businessShops).values(linkRows).onConflictDoNothing();
        await audit(
          tx,
          actor,
          {
            action: 'import.people',
            summary: `Imported ${counts.newLogins} new logins and ${counts.newBusinesses} new businesses from a spreadsheet (${counts.skipped} rows skipped)`,
            details: counts,
          },
          req,
        );
        return loginRows;
      });

      for (const change of await syncAllDerivedConversations(db)) {
        realtime.toUsers([...change.added, ...change.removed], 'conversation.updated', {
          conversationId: change.conversationId,
        });
      }
      if (input.sendInvites) {
        for (const login of created) await requestMagicLink(ctx, login.email);
      }
      return { dryRun: false, rows: results, counts };
    },
  );
}
