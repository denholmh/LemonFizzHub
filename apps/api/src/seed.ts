import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Permission } from '@lemonfizz/shared';
import { and, asc, eq } from 'drizzle-orm';
import { syncAllDerivedConversations } from './chat/membership';
import { loadConfig } from './config';
import { createDb, type Db } from './db/client';
import {
  adminAssignments,
  adminRoles,
  businesses,
  businessMembers,
  businessShops,
  conversations,
  messages,
  rosters,
  shops,
  users,
} from './db/schema';
import { newId } from './lib/ids';
import { seedRostering } from './seed-rostering';

/**
 * Development seed, mirroring the SwiftUI mockup. ALL DATA IS INVENTED (example.com emails).
 * Sign in as claire@example.com (owner), jane@example.com (scoped admin) or maya@example.com (vendor).
 */

const SHOPS = [
  { name: 'Mount Barker', slug: 'mount-barker' },
  { name: 'Blackwood', slug: 'blackwood' },
  { name: 'Christies Beach', slug: 'christies-beach' },
] as const;
type ShopSlug = (typeof SHOPS)[number]['slug'];

const VENDORS: { name: string; business: string; craft: string; shops: ShopSlug[]; tier: string }[] = [
  {
    name: 'Maya Thompson',
    business: 'Wattle & Clay',
    craft: 'Ceramics',
    shops: ['mount-barker', 'blackwood'],
    tier: 'Standard',
  },
  {
    name: 'Jo Parker',
    business: 'Hills Honey Co',
    craft: 'Honey & beeswax',
    shops: ['mount-barker'],
    tier: 'Premium',
  },
  {
    name: 'Sam Whitlock',
    business: 'Driftline Studio',
    craft: 'Art prints',
    shops: ['christies-beach', 'blackwood'],
    tier: 'Standard',
  },
  {
    name: 'Priya Nair',
    business: 'Saltbush Soap',
    craft: 'Skincare',
    shops: ['mount-barker', 'blackwood', 'christies-beach'],
    tier: 'Premium',
  },
  {
    name: 'Tom Riedel',
    business: 'Stringybark Timber',
    craft: 'Woodwork',
    shops: ['mount-barker'],
    tier: 'Starter',
  },
  {
    name: 'Elise Moreau',
    business: 'Little Wren Candles',
    craft: 'Candles',
    shops: ['blackwood', 'christies-beach'],
    tier: 'Standard',
  },
  {
    name: 'Hannah Lutz',
    business: 'Onkaparinga Knits',
    craft: 'Knitwear',
    shops: ['mount-barker', 'christies-beach'],
    tier: 'Starter',
  },
  {
    name: 'Ravi Desai',
    business: 'Fleurieu Fudge',
    craft: 'Gourmet treats',
    shops: ['christies-beach'],
    tier: 'Standard',
  },
  {
    name: 'Bec Carmody',
    business: 'Bluegum Jewellery',
    craft: 'Jewellery',
    shops: ['mount-barker', 'blackwood'],
    tier: 'Premium',
  },
  {
    name: 'Nate Okafor',
    business: 'Pressed Petal Co',
    craft: 'Cards & stationery',
    shops: ['blackwood'],
    tier: 'Starter',
  },
  {
    name: 'Lucy Hartmann',
    business: 'Copper Kettle Tea',
    craft: 'Tea blends',
    shops: ['mount-barker', 'blackwood', 'christies-beach'],
    tier: 'Standard',
  },
  {
    name: 'Dan Fisher',
    business: 'Seaglass & Twine',
    craft: 'Homewares',
    shops: ['christies-beach', 'mount-barker'],
    tier: 'Starter',
  },
];

const ROLES: { name: string; description: string; permissions: Permission[] }[] = [
  {
    name: 'Roster coordinator',
    description:
      'Builds and publishes rosters, approves swaps. No access to financial or confidential records.',
    permissions: ['roster.view', 'roster.manage', 'swaps.approve', 'chat.participate'],
  },
  {
    name: 'Communications',
    description: 'Announcements, chats and the Knowledge Hub.',
    permissions: ['announcements.publish', 'chat.participate', 'chat.manage', 'knowledge.manage'],
  },
];

const emailFor = (name: string) => `${name.split(' ')[0]?.toLowerCase()}@example.com`;

export async function seed(db: Db) {
  const existing = await db.select({ id: businesses.id }).from(businesses).limit(1);
  if (existing.length) {
    // A database seeded before rostering existed gets the sample rosters on their own.
    const [roster] = await db.select({ id: rosters.id }).from(rosters).limit(1);
    const [owner] = await db.select({ id: users.id }).from(users).where(eq(users.isOwner, true)).limit(1);
    if (!roster && owner) {
      await seedRostering(db, owner.id);
      console.log('seed: added sample rosters to the existing data');
      return;
    }
    console.log('seed: data already present, skipping');
    return;
  }

  const shopIds = new Map<ShopSlug, string>();
  for (const s of SHOPS) {
    const id = newId();
    shopIds.set(s.slug, id);
    await db.insert(shops).values({ id, name: s.name, slug: s.slug });
  }

  const claireId = newId();
  const janeId = newId();
  await db.insert(users).values([
    { id: claireId, email: 'claire@example.com', name: 'Claire', isOwner: true, status: 'active' },
    { id: janeId, email: 'jane@example.com', name: 'Jane', phone: '0400 000 100', status: 'active' },
  ]);

  const roleIds = new Map<string, string>();
  for (const r of ROLES) {
    const id = newId();
    roleIds.set(r.name, id);
    await db.insert(adminRoles).values({ id, ...r });
  }
  // Jane: rosters at Blackwood only; communications everywhere.
  await db.insert(adminAssignments).values([
    {
      id: newId(),
      userId: janeId,
      roleId: roleIds.get('Roster coordinator') ?? '',
      shopId: shopIds.get('blackwood') ?? null,
    },
    { id: newId(), userId: janeId, roleId: roleIds.get('Communications') ?? '', shopId: null },
  ]);

  const vendorUserIds: string[] = [];
  for (const [i, v] of VENDORS.entries()) {
    const userId = newId();
    const businessId = newId();
    vendorUserIds.push(userId);
    await db.insert(users).values({
      id: userId,
      email: emailFor(v.name),
      name: v.name,
      phone: `0400 000 0${String(i + 1).padStart(2, '0')}`,
      status: 'active',
    });
    await db
      .insert(businesses)
      .values({ id: businessId, name: v.business, craft: v.craft, planTier: v.tier });
    await db.insert(businessMembers).values({ businessId, userId, role: 'primary' });
    await db
      .insert(businessShops)
      .values(v.shops.map((slug) => ({ businessId, shopId: shopIds.get(slug) ?? '' })));
  }

  await syncAllDerivedConversations(db);

  // A little history so chats aren't empty.
  const location = await db
    .select({ id: conversations.id, shopId: conversations.shopId })
    .from(conversations)
    .where(eq(conversations.kind, 'location'));
  const hour = 3_600_000;
  const base = Date.now() - 20 * hour;
  for (const [i, c] of location.entries()) {
    const shopName = SHOPS.find((s) => shopIds.get(s.slug) === c.shopId)?.name ?? 'the shop';
    const posters = VENDORS.map((v, idx) => ({ v, id: vendorUserIds[idx] ?? '' })).filter(({ v }) =>
      v.shops.some((slug) => shopIds.get(slug) === c.shopId),
    );
    const t = base + i * 4 * hour;
    const rows = [
      {
        senderId: posters[0]?.id ?? claireId,
        body: `Till roll is running low at ${shopName}, I've left a note on the counter.`,
        at: t,
      },
      { senderId: claireId, body: 'Thanks! More arriving tomorrow morning.', at: t + hour },
      {
        senderId: posters[1]?.id ?? claireId,
        body: 'Can anyone cover the last hour on Friday? Happy to trade.',
        at: t + 5 * hour,
      },
    ];
    for (const r of rows) {
      await db.insert(messages).values({
        id: newId(),
        conversationId: c.id,
        senderId: r.senderId,
        body: r.body,
        createdAt: new Date(r.at),
      });
    }
    await db
      .update(conversations)
      .set({ lastMessageAt: new Date(t + 5 * hour) })
      .where(eq(conversations.id, c.id));
  }

  const [maya] = await db.select().from(users).where(eq(users.email, 'maya@example.com')).limit(1);
  const [mayaBusiness] = await db
    .select({ id: conversations.id })
    .from(conversations)
    .innerJoin(businessMembers, eq(businessMembers.businessId, conversations.businessId))
    .where(and(eq(conversations.kind, 'business'), eq(businessMembers.userId, maya?.id ?? '')))
    .orderBy(asc(conversations.id))
    .limit(1);
  if (maya && mayaBusiness) {
    const t = Date.now() - 30 * hour;
    await db.insert(messages).values([
      {
        id: newId(),
        conversationId: mayaBusiness.id,
        senderId: maya.id,
        body: 'Hi Claire, is there room for a second shelf at Blackwood?',
        createdAt: new Date(t),
      },
      {
        id: newId(),
        conversationId: mayaBusiness.id,
        senderId: claireId,
        body: "Should be! I'll measure up on Thursday and let you know.",
        createdAt: new Date(t + hour),
      },
    ]);
    await db
      .update(conversations)
      .set({ lastMessageAt: new Date(t + hour) })
      .where(eq(conversations.id, mayaBusiness.id));
  }

  await seedRostering(db, claireId);

  console.log('seed: done. Sign in as claire@example.com, jane@example.com or maya@example.com');
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  const config = loadConfig();
  const { db, sql } = createDb(config.DATABASE_URL, { max: 1 });
  seed(db)
    .catch((err) => {
      console.error(err);
      process.exitCode = 1;
    })
    .finally(() => sql.end({ timeout: 5 }));
}
