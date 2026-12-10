import {
  addDays,
  DEFAULT_TIMEZONE,
  dateRange,
  startOfWeek,
  todayIn,
  type Weekday,
  weekdayOf,
  zonedToUtc,
} from '@lemonfizz/shared';
import { asc, eq, type SQL } from 'drizzle-orm';
import type { Db } from './db/client';
import {
  availabilityProfiles,
  availabilityWeekly,
  blocks,
  businesses,
  businessMembers,
  businessShops,
  groupMembers,
  groups,
  hourCommitments,
  openingHours,
  rosterAccess,
  rosters,
  shiftAssignments,
  shifts,
  shops,
  users,
} from './db/schema';
import { newId } from './lib/ids';
import { rangeSql } from './rostering/shifts';

/** Opening hours per shop slug: [weekday, opens, closes, staff]. Missing weekdays are closed. */
const HOURS: Record<string, [Weekday, string, string, number][]> = {
  'mount-barker': [
    [1, '09:00', '17:00', 1],
    [2, '09:00', '17:00', 1],
    [3, '09:00', '17:00', 1],
    [4, '09:00', '17:00', 1],
    [5, '09:00', '17:00', 1],
    [6, '09:00', '17:00', 2],
    [7, '10:00', '16:00', 1],
  ],
  blackwood: [
    [2, '09:30', '16:30', 1],
    [3, '09:30', '16:30', 1],
    [4, '09:30', '16:30', 1],
    [5, '09:30', '16:30', 1],
    [6, '09:30', '16:30', 2],
    [7, '10:00', '16:00', 1],
  ],
  'christies-beach': [
    [1, '09:00', '17:00', 1],
    [2, '09:00', '17:00', 1],
    [3, '09:00', '17:00', 1],
    [4, '09:00', '17:00', 1],
    [5, '09:00', '17:00', 1],
    [6, '09:00', '17:00', 1],
    [7, '10:00', '16:00', 1],
  ],
};

const REQUIRED_HOURS: Record<string, number> = { Premium: 30, Standard: 24, Starter: 16 };

/** Splits a trading day into two shifts at the midpoint, rounded to the half hour. */
function halves(opens: string, closes: string): [string, string][] {
  const toMin = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3));
  const toTime = (m: number) =>
    `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
  const mid = Math.round((toMin(opens) + toMin(closes)) / 2 / 30) * 30;
  return [
    [opens, toTime(mid)],
    [toTime(mid), closes],
  ];
}

/**
 * Rosters, opening hours, a current block per shop, contracted hours, a little availability,
 * this week's roster published and next week's in draft. ALL DATA IS INVENTED.
 */
export async function seedRostering(db: Db, ownerId: string) {
  const tz = DEFAULT_TIMEZONE;
  const today = todayIn(tz);
  const thisWeek = startOfWeek(today);
  const nextWeek = addDays(thisWeek, 7);

  const shopRows = await db.select().from(shops).orderBy(asc(shops.name));
  const people = await db
    .select({
      userId: users.id,
      name: users.name,
      businessId: businesses.id,
      tier: businesses.planTier,
    })
    .from(businessMembers)
    .innerJoin(users, eq(users.id, businessMembers.userId))
    .innerJoin(businesses, eq(businesses.id, businessMembers.businessId))
    .orderBy(asc(users.name));
  const trading = await db.select().from(businessShops);
  const byName = (first: string) => people.find((p) => p.name.startsWith(first));

  // Availability for a few people; everyone else hasn't entered theirs yet.
  const maya = byName('Maya');
  const sam = byName('Sam');
  const priya = byName('Priya');
  const weekly: (typeof availabilityWeekly.$inferInsert)[] = [];
  if (maya) {
    weekly.push({ userId: maya.userId, weekday: 1, mode: 'none' });
    weekly.push({ userId: maya.userId, weekday: 2, mode: 'between', startsAt: '09:00', endsAt: '13:00' });
  }
  if (sam) weekly.push({ userId: sam.userId, weekday: 7, mode: 'none' });
  if (priya) weekly.push({ userId: priya.userId, weekday: 3, mode: 'none' });
  if (weekly.length) await db.insert(availabilityWeekly).values(weekly);
  const withAvailability = [maya, sam, priya, byName('Jo'), byName('Lucy')].filter((p) => !!p);
  await db.insert(availabilityProfiles).values(withAvailability.map((p) => ({ userId: p.userId })));

  const unavailable = (userId: string, date: string, start: string, end: string) => {
    const w = weekly.find((x) => x.userId === userId && x.weekday === weekdayOf(date));
    if (!w) return false;
    if (w.mode === 'none') return true;
    return w.mode === 'between' && (start < (w.startsAt ?? '') || end > (w.endsAt ?? ''));
  };

  // One person can't be in two places at once: track who is busy on each date.
  const busy = new Map<string, Set<string>>();
  const shiftRows: (typeof shifts.$inferInsert)[] = [];
  const assignmentRows: (Omit<typeof shiftAssignments.$inferInsert, 'during'> & { during: SQL })[] = [];

  for (const shop of shopRows) {
    const rosterId = newId();
    await db.insert(rosters).values({ id: rosterId, name: shop.name, kind: 'shop', shopId: shop.id });
    const hours = HOURS[shop.slug] ?? [];
    if (hours.length) {
      await db.insert(openingHours).values(
        hours.map(([weekday, opensAt, closesAt, staff]) => ({
          shopId: shop.id,
          weekday,
          opensAt,
          closesAt,
          staff,
        })),
      );
    }

    // An eight-week block that started the Monday before last.
    const blockId = newId();
    const blockStart = addDays(thisWeek, -7);
    await db.insert(blocks).values({
      id: blockId,
      shopId: shop.id,
      name: 'Summer block',
      startsOn: blockStart,
      endsOn: addDays(blockStart, 55),
      renewalDeadline: addDays(blockStart, 42),
    });

    const vendors = people.filter((p) =>
      trading.some((t) => t.shopId === shop.id && t.businessId === p.businessId),
    );
    await db.insert(hourCommitments).values(
      vendors.map((v) => ({
        id: newId(),
        businessId: v.businessId,
        blockId,
        requiredMinutes: (REQUIRED_HOURS[v.tier ?? ''] ?? 20) * 60,
        updatedBy: ownerId,
      })),
    );

    let turn = shopRows.indexOf(shop);
    for (const date of dateRange(thisWeek, addDays(nextWeek, 6))) {
      const day = hours.find(([weekday]) => weekday === weekdayOf(date));
      if (!day) continue;
      const [, opens, closes, staff] = day;
      const status = date < nextWeek ? 'published' : 'draft';
      for (let copy = 0; copy < staff; copy++) {
        for (const [start, end] of halves(opens, closes)) {
          const shiftId = newId();
          const startsAt = zonedToUtc(date, start, tz);
          const endsAt = zonedToUtc(date, end, tz);
          const taken = busy.get(date) ?? new Set<string>();
          busy.set(date, taken);
          let pick: (typeof vendors)[number] | undefined;
          for (let i = 0; i < vendors.length && !pick; i++) {
            const v = vendors[(turn + i) % vendors.length];
            if (v && !taken.has(v.userId) && !unavailable(v.userId, date, start, end)) pick = v;
          }
          turn++;
          // Leave a couple of shifts open for people to claim.
          const leaveOpen =
            shop.slug === 'blackwood' && weekdayOf(date) === 6 && copy === 1 && start === opens;
          shiftRows.push({
            id: shiftId,
            rosterId,
            shopId: shop.id,
            startsAt,
            endsAt,
            status,
            open: leaveOpen,
            publishedAt: status === 'published' ? new Date() : null,
            createdBy: ownerId,
          });
          if (pick && !leaveOpen) {
            taken.add(pick.userId);
            assignmentRows.push({
              id: newId(),
              shiftId,
              userId: pick.userId,
              businessId: pick.businessId,
              creditedShopId: shop.id,
              during: rangeSql(startsAt, endsAt),
              // Most people have acknowledged this week's shifts; a few haven't yet.
              acknowledgedAt: status === 'published' && turn % 4 !== 0 ? new Date() : null,
              createdBy: ownerId,
            });
          }
        }
      }
    }
  }

  // A custom roster for workshops, open to a group.
  const hostsId = newId();
  await db
    .insert(groups)
    .values({ id: hostsId, name: 'Workshop hosts', description: 'Vendors who run classes.' });
  const hosts = ['Maya', 'Bec', 'Lucy'].map(byName).filter((p) => !!p);
  await db.insert(groupMembers).values(hosts.map((h) => ({ groupId: hostsId, userId: h.userId })));
  await db
    .insert(groups)
    .values({ id: newId(), name: 'Shift vendors', description: 'Vendors who work shop shifts.' });

  const workshopsId = newId();
  const mountBarker = shopRows.find((s) => s.slug === 'mount-barker');
  await db.insert(rosters).values({
    id: workshopsId,
    name: 'Workshops & events',
    kind: 'custom',
    shopId: null,
    venue: 'Various',
    description: 'Classes, markets and bump-ins.',
  });
  await db
    .insert(rosterAccess)
    .values({ id: newId(), rosterId: workshopsId, groupId: hostsId, canClaim: true });
  const workshopDate = addDays(nextWeek, 5);
  shiftRows.push({
    id: newId(),
    rosterId: workshopsId,
    shopId: mountBarker?.id ?? null,
    startsAt: zonedToUtc(workshopDate, '18:00', tz),
    endsAt: zonedToUtc(workshopDate, '20:00', tz),
    status: 'published',
    open: true,
    notes: 'Wheel-throwing taster class. Set up from 5:30pm.',
    publishedAt: new Date(),
    createdBy: ownerId,
  });

  for (let i = 0; i < shiftRows.length; i += 200) await db.insert(shifts).values(shiftRows.slice(i, i + 200));
  for (let i = 0; i < assignmentRows.length; i += 200) {
    await db.insert(shiftAssignments).values(assignmentRows.slice(i, i + 200));
  }
}
