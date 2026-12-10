import type { AdminDto, AdminPersonDto, AdminRoleDto, Permission } from '@lemonfizz/shared';
import { adminRoleSchema, invitePersonSchema, setAdminAssignmentsSchema } from '@lemonfizz/shared';
import { asc, eq, inArray, or } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { computeEffectivePermissions } from '../access/actor';
import { audit } from '../audit/log';
import { requirePermission } from '../auth/plugin';
import { requestMagicLink } from '../auth/service';
import { syncAllDerivedConversations } from '../chat/membership';
import type { AppContext, RealtimeApi } from '../context';
import { adminAssignments, adminRoles, businesses, businessMembers, shops, users } from '../db/schema';
import { badRequest, conflict, forbidden, notFound, parse } from '../lib/errors';
import { newId } from '../lib/ids';

const idParams = z.object({ id: z.uuid() });
const userParams = z.object({ userId: z.uuid() });

const toRoleDto = (r: typeof adminRoles.$inferSelect): AdminRoleDto => ({
  id: r.id,
  name: r.name,
  description: r.description,
  permissions: r.permissions as Permission[],
});

/**
 * Admin roles and assignments. The owner defines roles (bundles of permissions) and assigns
 * them to people, optionally limited to particular shops. Only the owner can hand out roles
 * that include admins.manage, and nobody can change their own assignments.
 */
export function adminRoutes(app: FastifyInstance, ctx: AppContext, realtime: RealtimeApi) {
  async function listAdmins(): Promise<AdminDto[]> {
    const assignmentRows = await ctx.db
      .select({
        userId: adminAssignments.userId,
        roleId: adminAssignments.roleId,
        shopId: adminAssignments.shopId,
        permissions: adminRoles.permissions,
      })
      .from(adminAssignments)
      .innerJoin(adminRoles, eq(adminRoles.id, adminAssignments.roleId));
    const ids = [...new Set(assignmentRows.map((a) => a.userId))];
    const people = await ctx.db
      .select({ id: users.id, name: users.name, email: users.email, isOwner: users.isOwner })
      .from(users)
      .where(ids.length ? or(eq(users.isOwner, true), inArray(users.id, ids)) : eq(users.isOwner, true))
      .orderBy(asc(users.name));
    return people.map((p) => {
      const mine = assignmentRows.filter((a) => a.userId === p.id);
      return {
        user: { id: p.id, name: p.name, email: p.email },
        isOwner: p.isOwner,
        assignments: mine.map(({ roleId, shopId }) => ({ roleId, shopId })),
        permissions: computeEffectivePermissions(mine),
      };
    });
  }

  async function resyncChats() {
    const changes = await syncAllDerivedConversations(ctx.db);
    for (const change of changes) {
      realtime.toUsers([...change.added, ...change.removed], 'conversation.updated', {
        conversationId: change.conversationId,
      });
    }
  }

  app.get('/admin/roles', async (req) => {
    requirePermission(req, 'admins.manage');
    const rows = await ctx.db.select().from(adminRoles).orderBy(asc(adminRoles.name));
    return rows.map(toRoleDto);
  });

  app.post('/admin/roles', async (req, reply) => {
    const actor = requirePermission(req, 'admins.manage');
    const input = parse(adminRoleSchema, req.body);
    if (input.permissions.includes('admins.manage') && !actor.isOwner) {
      throw forbidden('Only the owner can create roles that manage admins');
    }
    const [row] = await ctx.db
      .insert(adminRoles)
      .values({ id: newId(), ...input })
      .onConflictDoNothing()
      .returning();
    if (!row) throw conflict('A role with that name already exists');
    await audit(
      ctx.db,
      actor,
      {
        action: 'admin.role_created',
        summary: `Created the role ${row.name}: ${row.permissions.join(', ') || 'no permissions'}`,
        target: { type: 'role', id: row.id, name: row.name },
      },
      req,
    );
    return reply.code(201).send(toRoleDto(row));
  });

  app.put('/admin/roles/:id', async (req) => {
    const actor = requirePermission(req, 'admins.manage');
    const { id } = parse(idParams, req.params);
    const input = parse(adminRoleSchema, req.body);
    const [existing] = await ctx.db.select().from(adminRoles).where(eq(adminRoles.id, id)).limit(1);
    if (!existing) throw notFound('Role not found');
    const touchesAdmins =
      input.permissions.includes('admins.manage') || existing.permissions.includes('admins.manage');
    if (touchesAdmins && !actor.isOwner)
      throw forbidden('Only the owner can change roles that manage admins');
    const [row] = await ctx.db
      .update(adminRoles)
      .set({ ...input, updatedAt: new Date() })
      .where(eq(adminRoles.id, id))
      .returning();
    const added = input.permissions.filter((p) => !existing.permissions.includes(p));
    const removed = existing.permissions.filter((p) => !(input.permissions as string[]).includes(p));
    await audit(
      ctx.db,
      actor,
      {
        action: 'admin.role_changed',
        summary: [
          `Changed the role ${input.name}`,
          added.length ? `added ${added.join(', ')}` : null,
          removed.length ? `removed ${removed.join(', ')}` : null,
        ]
          .filter(Boolean)
          .join('; '),
        target: { type: 'role', id, name: input.name },
      },
      req,
    );
    await resyncChats();
    return toRoleDto(row ?? existing);
  });

  app.delete('/admin/roles/:id', async (req, reply) => {
    const actor = requirePermission(req, 'admins.manage');
    const { id } = parse(idParams, req.params);
    const [existing] = await ctx.db.select().from(adminRoles).where(eq(adminRoles.id, id)).limit(1);
    if (!existing) throw notFound('Role not found');
    if (existing.permissions.includes('admins.manage') && !actor.isOwner) throw forbidden();
    await ctx.db.delete(adminRoles).where(eq(adminRoles.id, id));
    await audit(
      ctx.db,
      actor,
      {
        action: 'admin.role_deleted',
        summary: `Deleted the role ${existing.name}`,
        target: { type: 'role', id, name: existing.name },
      },
      req,
    );
    await resyncChats();
    return reply.code(204).send();
  });

  async function listPeople(): Promise<AdminPersonDto[]> {
    const rows = await ctx.db.select().from(users).orderBy(asc(users.name));
    const memberships = await ctx.db
      .select({ userId: businessMembers.userId, business: businesses.name })
      .from(businessMembers)
      .innerJoin(businesses, eq(businesses.id, businessMembers.businessId));
    const adminIds = new Set(
      (await ctx.db.selectDistinct({ userId: adminAssignments.userId }).from(adminAssignments)).map(
        (a) => a.userId,
      ),
    );
    return rows.map((u) => ({
      id: u.id,
      name: u.name,
      email: u.email,
      phone: u.phone,
      status: u.status,
      isOwner: u.isOwner,
      isAdmin: u.isOwner || adminIds.has(u.id),
      businesses: memberships.filter((m) => m.userId === u.id).map((m) => m.business),
      lastActiveAt: u.lastActiveAt?.toISOString() ?? null,
    }));
  }

  /** Everyone with a login, so the owner can pick who to make an admin. */
  app.get('/admin/people', async (req) => {
    requirePermission(req, 'admins.manage');
    return listPeople();
  });

  /** Adds a person (typically staff who will become an admin) and optionally emails them a sign-in link. */
  app.post('/admin/people', async (req, reply) => {
    const actor = requirePermission(req, 'admins.manage');
    const input = parse(invitePersonSchema, req.body);
    const [row] = await ctx.db
      .insert(users)
      .values({ id: newId(), name: input.name, email: input.email, phone: input.phone, status: 'invited' })
      .onConflictDoNothing()
      .returning({ id: users.id });
    if (!row) throw conflict('Someone with that email already has a login');
    await audit(
      ctx.db,
      actor,
      {
        action: 'admin.person_added',
        summary: `Added ${input.name} (${input.email})`,
        target: { type: 'person', id: row.id, name: input.name },
      },
      req,
    );
    if (input.sendInvite) await requestMagicLink(ctx, input.email);
    const person = (await listPeople()).find((p) => p.id === row.id);
    return reply.code(201).send(person);
  });

  app.get('/admin/admins', async (req) => {
    requirePermission(req, 'admins.manage');
    return listAdmins();
  });

  /** Replaces a person's admin role assignments. An empty list removes their admin access. */
  app.put('/admin/admins/:userId', async (req) => {
    const actor = requirePermission(req, 'admins.manage');
    const { userId } = parse(userParams, req.params);
    const { assignments } = parse(setAdminAssignmentsSchema, req.body);
    if (userId === actor.id) throw forbidden("You can't change your own admin access");

    const [target] = await ctx.db.select().from(users).where(eq(users.id, userId)).limit(1);
    if (!target) throw notFound('Person not found');
    if (target.isOwner) throw badRequest('The owner already has full access');

    const roleIds = [...new Set(assignments.map((a) => a.roleId))];
    const roles = roleIds.length
      ? await ctx.db.select().from(adminRoles).where(inArray(adminRoles.id, roleIds))
      : [];
    if (roles.length !== roleIds.length) throw badRequest('Unknown role');
    if (!actor.isOwner && roles.some((r) => r.permissions.includes('admins.manage'))) {
      throw forbidden('Only the owner can grant admin management');
    }
    const shopIds = [...new Set(assignments.map((a) => a.shopId).filter((s): s is string => s !== null))];
    if (shopIds.length) {
      const found = await ctx.db.select({ id: shops.id }).from(shops).where(inArray(shops.id, shopIds));
      if (found.length !== shopIds.length) throw badRequest('Unknown shop');
    }

    const shopNames = new Map(
      (shopIds.length
        ? await ctx.db
            .select({ id: shops.id, name: shops.name })
            .from(shops)
            .where(inArray(shops.id, shopIds))
        : []
      ).map((s) => [s.id, s.name]),
    );
    const describe = assignments
      .map(
        (a) =>
          `${roles.find((r) => r.id === a.roleId)?.name ?? 'a role'} at ${a.shopId ? (shopNames.get(a.shopId) ?? 'a shop') : 'all shops'}`,
      )
      .join(', ');
    await ctx.db.transaction(async (tx) => {
      await audit(
        tx,
        actor,
        {
          action: 'admin.access_changed',
          summary: assignments.length
            ? `${target.name} is now ${describe}`
            : `Removed ${target.name}'s admin access`,
          target: { type: 'person', id: userId, name: target.name },
          details: { assignments },
        },
        req,
      );
      await tx.delete(adminAssignments).where(eq(adminAssignments.userId, userId));
      if (assignments.length) {
        await tx
          .insert(adminAssignments)
          .values(assignments.map((a) => ({ id: newId(), userId, roleId: a.roleId, shopId: a.shopId })))
          .onConflictDoNothing();
      }
    });
    await resyncChats();

    const admins = await listAdmins();
    const updated = admins.find((a) => a.user.id === userId);
    return (
      updated ?? {
        user: { id: target.id, name: target.name, email: target.email },
        isOwner: false,
        assignments: [],
        permissions: {},
      }
    );
  });
}
