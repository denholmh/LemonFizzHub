/**
 * Database schema (Drizzle). Column names are snake_case in Postgres.
 *
 * This file holds the foundation tables: identity, businesses, shops, admin permissions,
 * chat and notifications. Rostering, availability, agreements, announcements, knowledge,
 * forms and tasks are specified in docs/04-domain-model.md and land in later migrations.
 */
import {
  BUSINESS_MEMBER_ROLES,
  BUSINESS_STATUSES,
  CONVERSATION_KINDS,
  DEFAULT_TIMEZONE,
  DEVICE_PLATFORMS,
  USER_STATUSES,
} from '@lemonfizz/shared';
import { type SQL, sql } from 'drizzle-orm';
import {
  boolean,
  customType,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  primaryKey,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';

const tsvector = customType<{ data: string }>({
  dataType() {
    return 'tsvector';
  },
});

const createdAt = () => timestamp({ withTimezone: true }).notNull().defaultNow();
const updatedAt = () => timestamp({ withTimezone: true }).notNull().defaultNow();

export const userStatus = pgEnum('user_status', USER_STATUSES);
export const businessStatus = pgEnum('business_status', BUSINESS_STATUSES);
export const businessMemberRole = pgEnum('business_member_role', BUSINESS_MEMBER_ROLES);
export const conversationKind = pgEnum('conversation_kind', CONVERSATION_KINDS);
export const devicePlatform = pgEnum('device_platform', DEVICE_PLATFORMS);

// ─── Identity ────────────────────────────────────────────────────────────────

/** A person who can sign in. Vendors, admins and the owner are all users. */
export const users = pgTable(
  'users',
  {
    id: uuid().primaryKey(),
    /** Always stored lower-case. */
    email: text().notNull(),
    name: text().notNull(),
    phone: text(),
    status: userStatus().notNull().default('invited'),
    /** The owner can do everything, including managing other admins. */
    isOwner: boolean().notNull().default(false),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    lastActiveAt: timestamp({ withTimezone: true }),
  },
  (t) => [uniqueIndex('users_email_key').on(t.email)],
);

/** One-time sign-in link + 6-digit code. Only hashes are stored. */
export const loginTokens = pgTable(
  'login_tokens',
  {
    id: uuid().primaryKey(),
    userId: uuid()
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    tokenHash: text().notNull(),
    codeHash: text().notNull(),
    attempts: integer().notNull().default(0),
    expiresAt: timestamp({ withTimezone: true }).notNull(),
    usedAt: timestamp({ withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex('login_tokens_token_hash_key').on(t.tokenHash),
    index('login_tokens_user_idx').on(t.userId),
  ],
);

/** A signed-in device/browser. Holds the (hashed) rotating refresh token. */
export const sessions = pgTable(
  'sessions',
  {
    id: uuid().primaryKey(),
    userId: uuid()
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    refreshTokenHash: text().notNull(),
    /** Accepted for a short grace period after rotation, so a dropped response doesn't sign the user out. */
    previousRefreshTokenHash: text(),
    rotatedAt: timestamp({ withTimezone: true }),
    userAgent: text(),
    createdAt: createdAt(),
    lastUsedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    expiresAt: timestamp({ withTimezone: true }).notNull(),
    revokedAt: timestamp({ withTimezone: true }),
  },
  (t) => [
    uniqueIndex('sessions_refresh_token_hash_key').on(t.refreshTokenHash),
    index('sessions_previous_refresh_token_hash_idx').on(t.previousRefreshTokenHash),
    index('sessions_user_idx').on(t.userId),
  ],
);

// ─── Businesses and shops ────────────────────────────────────────────────────

/**
 * The central business record ("enter once, reuse everywhere"). Space agreements,
 * hour commitments, shifts and chats all hang off the business, not the person.
 */
export const businesses = pgTable('businesses', {
  id: uuid().primaryKey(),
  name: text().notNull(),
  craft: text(),
  status: businessStatus().notNull().default('active'),
  /** Confidential: only admins with people.view_confidential see these two. */
  planTier: text(),
  privateNotes: text(),
  /** Link to the vendor in the WordPress/Dokan marketplace, when known. */
  marketplaceVendorId: text(),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

/** Logins linked to a business. Several people can share one business and its obligations. */
export const businessMembers = pgTable(
  'business_members',
  {
    businessId: uuid()
      .notNull()
      .references(() => businesses.id, { onDelete: 'cascade' }),
    userId: uuid()
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    role: businessMemberRole().notNull().default('primary'),
    createdAt: createdAt(),
  },
  (t) => [primaryKey({ columns: [t.businessId, t.userId] }), index('business_members_user_idx').on(t.userId)],
);

export const shops = pgTable(
  'shops',
  {
    id: uuid().primaryKey(),
    name: text().notNull(),
    slug: text().notNull(),
    timezone: text().notNull().default(DEFAULT_TIMEZONE),
    address: text(),
    active: boolean().notNull().default(true),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex('shops_slug_key').on(t.slug)],
);

/**
 * Which shops a business trades at. Maintained by hand for now; once space agreements
 * exist (Phase 1) this is kept in sync from active agreements.
 */
export const businessShops = pgTable(
  'business_shops',
  {
    businessId: uuid()
      .notNull()
      .references(() => businesses.id, { onDelete: 'cascade' }),
    shopId: uuid()
      .notNull()
      .references(() => shops.id, { onDelete: 'cascade' }),
    createdAt: createdAt(),
  },
  (t) => [primaryKey({ columns: [t.businessId, t.shopId] }), index('business_shops_shop_idx').on(t.shopId)],
);

// ─── Admin permissions ───────────────────────────────────────────────────────

/** A named bundle of permissions the owner defines, e.g. "Roster coordinator". */
export const adminRoles = pgTable(
  'admin_roles',
  {
    id: uuid().primaryKey(),
    name: text().notNull(),
    description: text(),
    permissions: text().array().notNull().default(sql`'{}'::text[]`),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [uniqueIndex('admin_roles_name_key').on(t.name)],
);

/** Gives a user an admin role, either everywhere (shop_id null) or at one shop. */
export const adminAssignments = pgTable(
  'admin_assignments',
  {
    id: uuid().primaryKey(),
    userId: uuid()
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    roleId: uuid()
      .notNull()
      .references(() => adminRoles.id, { onDelete: 'cascade' }),
    shopId: uuid().references(() => shops.id, { onDelete: 'cascade' }),
    createdAt: createdAt(),
  },
  (t) => [
    unique('admin_assignments_user_role_shop_key').on(t.userId, t.roleId, t.shopId).nullsNotDistinct(),
    index('admin_assignments_user_idx').on(t.userId),
  ],
);

// ─── Chat ────────────────────────────────────────────────────────────────────

export const conversations = pgTable(
  'conversations',
  {
    id: uuid().primaryKey(),
    kind: conversationKind().notNull(),
    /** Group chats only; other kinds derive their title. */
    title: text(),
    /** location chats */
    shopId: uuid().references(() => shops.id, { onDelete: 'cascade' }),
    /** business/admin chats */
    businessId: uuid().references(() => businesses.id, { onDelete: 'cascade' }),
    /** direct chats: "<lowerUserId>:<higherUserId>" so each pair has one thread */
    directKey: text(),
    onlyAdminsPost: boolean().notNull().default(false),
    createdBy: uuid().references(() => users.id, { onDelete: 'set null' }),
    createdAt: createdAt(),
    lastMessageAt: timestamp({ withTimezone: true }),
  },
  (t) => [
    uniqueIndex('conversations_location_shop_key').on(t.shopId).where(sql`kind = 'location'`),
    uniqueIndex('conversations_business_key').on(t.businessId).where(sql`kind = 'business'`),
    uniqueIndex('conversations_direct_key').on(t.directKey),
  ],
);

/** Explicit membership + per-member read state (drives unread counts and read receipts). */
export const conversationMembers = pgTable(
  'conversation_members',
  {
    conversationId: uuid()
      .notNull()
      .references(() => conversations.id, { onDelete: 'cascade' }),
    userId: uuid()
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    addedAt: createdAt(),
    lastReadMessageId: uuid(),
    lastReadAt: timestamp({ withTimezone: true }),
    mutedUntil: timestamp({ withTimezone: true }),
  },
  (t) => [
    primaryKey({ columns: [t.conversationId, t.userId] }),
    index('conversation_members_user_idx').on(t.userId),
  ],
);

export const messages = pgTable(
  'messages',
  {
    /** UUIDv7: time-ordered, so ordering and cursors use the id. */
    id: uuid().primaryKey(),
    conversationId: uuid()
      .notNull()
      .references(() => conversations.id, { onDelete: 'cascade' }),
    senderId: uuid()
      .notNull()
      .references(() => users.id, { onDelete: 'restrict' }),
    body: text().notNull(),
    /** Client idempotency key. */
    clientId: text(),
    createdAt: createdAt(),
    editedAt: timestamp({ withTimezone: true }),
    deletedAt: timestamp({ withTimezone: true }),
    search: tsvector().generatedAlwaysAs((): SQL => sql`to_tsvector('english', ${messages.body})`),
  },
  (t) => [
    index('messages_conversation_id_idx').on(t.conversationId, t.id),
    unique('messages_sender_client_id_key').on(t.senderId, t.clientId),
    index('messages_search_idx').using('gin', t.search),
  ],
);

// ─── Notifications ───────────────────────────────────────────────────────────

export const devices = pgTable(
  'devices',
  {
    id: uuid().primaryKey(),
    userId: uuid()
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    platform: devicePlatform().notNull(),
    pushToken: text().notNull(),
    appVersion: text(),
    createdAt: createdAt(),
    lastSeenAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    /** Set when the push service reports the token is dead (app uninstalled, etc.). */
    disabledAt: timestamp({ withTimezone: true }),
  },
  (t) => [uniqueIndex('devices_push_token_key').on(t.pushToken), index('devices_user_idx').on(t.userId)],
);

/** In-app inbox. Chat messages are not stored here; they notify via push and unread counts. */
export const notifications = pgTable(
  'notifications',
  {
    id: uuid().primaryKey(),
    userId: uuid()
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    type: text().notNull(),
    title: text().notNull(),
    body: text().notNull(),
    data: jsonb().$type<Record<string, unknown>>().notNull().default({}),
    createdAt: createdAt(),
    readAt: timestamp({ withTimezone: true }),
  },
  (t) => [index('notifications_user_idx').on(t.userId, t.id)],
);
