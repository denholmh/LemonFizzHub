/**
 * Database schema (Drizzle). Column names are snake_case in Postgres.
 *
 * Foundation tables (identity, businesses, shops, admin permissions, chat, notifications) and
 * milestone 1 rostering (groups, blocks, hour commitments, rosters, opening hours, shifts,
 * assignments, availability), then the later milestones' tables in the order they arrived.
 * Agreements, forms and tasks are specified in docs/03-domain-model.md and land in later migrations.
 *
 * Two constraints Drizzle can't express live in hand-written migrations: the exclusion
 * constraint that stops anyone being booked onto overlapping shifts in any roster, and the one
 * that stops a shop's blocks overlapping.
 */
import {
  AGREEMENT_FREQUENCIES,
  AGREEMENT_STATUSES,
  type Answers,
  APPLICATION_STATUSES,
  ASSIGNMENT_SOURCES,
  ASSIGNMENT_STATUSES,
  AUDIENCE_KINDS,
  AVAILABILITY_MODES,
  BUSINESS_DOCUMENT_KINDS,
  BUSINESS_MEMBER_ROLES,
  BUSINESS_STATUSES,
  CONVERSATION_KINDS,
  COVER_OFFER_STATUSES,
  COVER_OPTIONS,
  COVER_STATUSES,
  DEFAULT_TIMEZONE,
  DEVICE_PLATFORMS,
  EMAIL_NOTIFICATION_PREFS,
  type Question,
  RENEWAL_DECISIONS,
  RESPONDER_KINDS,
  ROSTER_KINDS,
  RULE_KINDS,
  SHIFT_STATUSES,
  TARGET_KINDS,
  type TaskItem,
  USER_STATUSES,
} from '@lemonfizz/shared';
import { type SQL, sql } from 'drizzle-orm';
import {
  type AnyPgColumn,
  boolean,
  check,
  customType,
  date,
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

/** Postgres tstzrange, written as '[start,end)'. Used for the double-booking exclusion constraint. */
const tstzrange = customType<{ data: string }>({
  dataType() {
    return 'tstzrange';
  },
});

/** "YYYY-MM-DD", no time zone. */
const day = () => date({ mode: 'string' });

const createdAt = () => timestamp({ withTimezone: true }).notNull().defaultNow();
const updatedAt = () => timestamp({ withTimezone: true }).notNull().defaultNow();

export const userStatus = pgEnum('user_status', USER_STATUSES);
export const businessStatus = pgEnum('business_status', BUSINESS_STATUSES);
export const businessMemberRole = pgEnum('business_member_role', BUSINESS_MEMBER_ROLES);
export const conversationKind = pgEnum('conversation_kind', CONVERSATION_KINDS);
export const devicePlatform = pgEnum('device_platform', DEVICE_PLATFORMS);
export const emailNotificationPref = pgEnum('email_notification_pref', EMAIL_NOTIFICATION_PREFS);
export const agreementFrequency = pgEnum('agreement_frequency', AGREEMENT_FREQUENCIES);
export const agreementStatus = pgEnum('agreement_status', AGREEMENT_STATUSES);
export const renewalDecision = pgEnum('renewal_decision', RENEWAL_DECISIONS);
export const rosterKind = pgEnum('roster_kind', ROSTER_KINDS);
export const shiftStatus = pgEnum('shift_status', SHIFT_STATUSES);
export const assignmentSource = pgEnum('assignment_source', ASSIGNMENT_SOURCES);
export const assignmentStatus = pgEnum('assignment_status', ASSIGNMENT_STATUSES);
export const availabilityMode = pgEnum('availability_mode', AVAILABILITY_MODES);
export const ruleKind = pgEnum('rule_kind', RULE_KINDS);
export const coverOption = pgEnum('cover_option', COVER_OPTIONS);
export const coverStatus = pgEnum('cover_status', COVER_STATUSES);
export const coverOfferStatus = pgEnum('cover_offer_status', COVER_OFFER_STATUSES);
export const audienceKind = pgEnum('audience_kind', AUDIENCE_KINDS);
/** Who forms and tasks go to: the audiences above, plus businesses holding an agreement type. */
export const targetKind = pgEnum('target_kind', TARGET_KINDS);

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
    /** A reminder the afternoon before each shift. Each person can turn it off. */
    shiftReminders: boolean().notNull().default(true),
    /** When notifications also go by email: only without the phone app (auto), always, or never. */
    emailNotifications: emailNotificationPref().notNull().default('auto'),
    /** When the last daily email about unread chats went. */
    chatDigestAt: timestamp({ withTimezone: true }),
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

// ─── Groups ──────────────────────────────────────────────────────────────────

/** Custom groups (shift vendors, Young Entrepreneurs, marketplace…). People can be in several. */
export const groups = pgTable(
  'groups',
  {
    id: uuid().primaryKey(),
    name: text().notNull(),
    description: text(),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex('groups_name_key').on(t.name)],
);

export const groupMembers = pgTable(
  'group_members',
  {
    groupId: uuid()
      .notNull()
      .references(() => groups.id, { onDelete: 'cascade' }),
    userId: uuid()
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    addedAt: createdAt(),
  },
  (t) => [primaryKey({ columns: [t.groupId, t.userId] }), index('group_members_user_idx').on(t.userId)],
);

// ─── Blocks and contracted hours ─────────────────────────────────────────────

/** A shop's trading block (6, 8, 10 weeks or any length). A shop's blocks never overlap. */
export const blocks = pgTable(
  'blocks',
  {
    id: uuid().primaryKey(),
    shopId: uuid()
      .notNull()
      .references(() => shops.id, { onDelete: 'cascade' }),
    name: text().notNull(),
    startsOn: day().notNull(),
    endsOn: day().notNull(),
    /** Last day for vendors to say whether they're staying for the next block. */
    renewalDeadline: day(),
    /** When the week-before reminder about it went. */
    renewalRemindedAt: timestamp({ withTimezone: true }),
    /** Extra on weekly, monthly and block rent during this block, e.g. 20 for Christmas. */
    rentUpliftPercent: integer().notNull().default(0),
    createdAt: createdAt(),
  },
  (t) => [
    index('blocks_shop_idx').on(t.shopId, t.startsOn),
    check('blocks_dates_check', sql`${t.endsOn} >= ${t.startsOn}`),
    check('blocks_uplift_check', sql`${t.rentUpliftPercent} between 0 and 200`),
  ],
);

/**
 * Hours a business must work at a shop during a block. Entered by an admin for now; once
 * agreements exist they are calculated from them and stay adjustable here.
 */
export const hourCommitments = pgTable(
  'hour_commitments',
  {
    id: uuid().primaryKey(),
    businessId: uuid()
      .notNull()
      .references(() => businesses.id, { onDelete: 'cascade' }),
    blockId: uuid()
      .notNull()
      .references(() => blocks.id, { onDelete: 'cascade' }),
    requiredMinutes: integer().notNull(),
    /** Why the figure is what it is (e.g. "Christmas uplift"). */
    note: text(),
    updatedBy: uuid().references(() => users.id, { onDelete: 'set null' }),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex('hour_commitments_business_block_key').on(t.businessId, t.blockId),
    index('hour_commitments_block_idx').on(t.blockId),
    check('hour_commitments_minutes_check', sql`${t.requiredMinutes} >= 0`),
  ],
);

// ─── Rosters ─────────────────────────────────────────────────────────────────

/** A shop roster (one per shop) or a custom roster for workshops, events, bump-ins or training. */
export const rosters = pgTable(
  'rosters',
  {
    id: uuid().primaryKey(),
    name: text().notNull(),
    kind: rosterKind().notNull(),
    /** Required for shop rosters. A custom roster may name a shop, or a venue instead. */
    shopId: uuid().references(() => shops.id, { onDelete: 'cascade' }),
    venue: text(),
    description: text(),
    archivedAt: timestamp({ withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex('rosters_shop_roster_key').on(t.shopId).where(sql`kind = 'shop'`),
    check('rosters_shop_kind_check', sql`${t.kind} <> 'shop' or ${t.shopId} is not null`),
  ],
);

/**
 * Who can see a roster and claim its open shifts, by group or by business. Businesses trading
 * at a shop can always see and claim from that shop's roster; these rows add anyone else.
 */
export const rosterAccess = pgTable(
  'roster_access',
  {
    id: uuid().primaryKey(),
    rosterId: uuid()
      .notNull()
      .references(() => rosters.id, { onDelete: 'cascade' }),
    groupId: uuid().references(() => groups.id, { onDelete: 'cascade' }),
    businessId: uuid().references(() => businesses.id, { onDelete: 'cascade' }),
    canClaim: boolean().notNull().default(true),
    createdAt: createdAt(),
  },
  (t) => [
    unique('roster_access_target_key').on(t.rosterId, t.groupId, t.businessId).nullsNotDistinct(),
    check('roster_access_one_target_check', sql`num_nonnulls(${t.groupId}, ${t.businessId}) = 1`),
  ],
);

/** A shop's usual trading hours per weekday (1 = Monday). No row = closed that day. */
export const openingHours = pgTable(
  'opening_hours',
  {
    shopId: uuid()
      .notNull()
      .references(() => shops.id, { onDelete: 'cascade' }),
    weekday: integer().notNull(),
    /** "HH:MM", local to the shop. */
    opensAt: text().notNull(),
    closesAt: text().notNull(),
    /** How many people should be on at once. */
    staff: integer().notNull().default(1),
  },
  (t) => [
    primaryKey({ columns: [t.shopId, t.weekday] }),
    check('opening_hours_weekday_check', sql`${t.weekday} between 1 and 7`),
    check('opening_hours_times_check', sql`${t.closesAt} > ${t.opensAt}`),
  ],
);

/** One-off changes: public holidays, late nights, events, double staffing. */
export const openingHourOverrides = pgTable(
  'opening_hour_overrides',
  {
    id: uuid().primaryKey(),
    shopId: uuid()
      .notNull()
      .references(() => shops.id, { onDelete: 'cascade' }),
    date: day().notNull(),
    closed: boolean().notNull().default(false),
    opensAt: text(),
    closesAt: text(),
    staff: integer(),
    note: text(),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex('opening_hour_overrides_shop_date_key').on(t.shopId, t.date),
    check(
      'opening_hour_overrides_times_check',
      sql`${t.closed} or (${t.opensAt} is not null and ${t.closesAt} is not null and ${t.closesAt} > ${t.opensAt})`,
    ),
  ],
);

/** One person-slot on a roster. Double staffing is two shifts at the same time. */
export const shifts = pgTable(
  'shifts',
  {
    id: uuid().primaryKey(),
    rosterId: uuid()
      .notNull()
      .references(() => rosters.id, { onDelete: 'cascade' }),
    /** Where it's worked. Null for a custom roster held off-site. */
    shopId: uuid().references(() => shops.id, { onDelete: 'restrict' }),
    startsAt: timestamp({ withTimezone: true }).notNull(),
    endsAt: timestamp({ withTimezone: true }).notNull(),
    status: shiftStatus().notNull().default('draft'),
    /** Unfilled and claimable by people with access to the roster. */
    open: boolean().notNull().default(false),
    /** Kept as-is when the rostering engine regenerates a draft. */
    locked: boolean().notNull().default(false),
    notes: text(),
    createdBy: uuid().references(() => users.id, { onDelete: 'set null' }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    publishedAt: timestamp({ withTimezone: true }),
  },
  (t) => [
    index('shifts_roster_time_idx').on(t.rosterId, t.startsAt),
    index('shifts_shop_time_idx').on(t.shopId, t.startsAt),
    check('shifts_times_check', sql`${t.endsAt} > ${t.startsAt}`),
  ],
);

/**
 * Who works a shift. `business_id` is whose obligation it meets; `credited_shop_id` is whose
 * hours it counts towards (defaults to where it's worked; an admin with hours.manage can change
 * it). `during` copies the shift's times so Postgres can refuse overlapping bookings for the
 * same person across every roster. Ended rows are kept for history.
 */
export const shiftAssignments = pgTable(
  'shift_assignments',
  {
    id: uuid().primaryKey(),
    shiftId: uuid()
      .notNull()
      .references(() => shifts.id, { onDelete: 'cascade' }),
    userId: uuid()
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    businessId: uuid().references(() => businesses.id, { onDelete: 'set null' }),
    creditedShopId: uuid().references(() => shops.id, { onDelete: 'set null' }),
    creditNote: text(),
    source: assignmentSource().notNull().default('allocated'),
    status: assignmentStatus().notNull().default('active'),
    during: tstzrange().notNull(),
    acknowledgedAt: timestamp({ withTimezone: true }),
    /** When the day-before reminder went (or was skipped); cleared when the shift moves. */
    remindedAt: timestamp({ withTimezone: true }),
    createdBy: uuid().references(() => users.id, { onDelete: 'set null' }),
    createdAt: createdAt(),
    endedAt: timestamp({ withTimezone: true }),
    endedBy: uuid().references(() => users.id, { onDelete: 'set null' }),
    endReason: text(),
  },
  (t) => [
    uniqueIndex('shift_assignments_active_shift_key').on(t.shiftId).where(sql`status = 'active'`),
    index('shift_assignments_user_idx').on(t.userId, t.status),
    index('shift_assignments_business_idx').on(t.businessId),
  ],
);

/** Append-only history of changes to rosters: who did what, and when. */
export const rosterChanges = pgTable(
  'roster_changes',
  {
    id: uuid().primaryKey(),
    rosterId: uuid()
      .notNull()
      .references(() => rosters.id, { onDelete: 'cascade' }),
    /** No foreign key: the history outlives a deleted draft shift. */
    shiftId: uuid(),
    actorId: uuid().references(() => users.id, { onDelete: 'set null' }),
    action: text().notNull(),
    detail: jsonb().$type<Record<string, unknown>>().notNull().default({}),
    createdAt: createdAt(),
  },
  (t) => [
    index('roster_changes_roster_idx').on(t.rosterId, t.id),
    index('roster_changes_shift_idx').on(t.shiftId),
  ],
);

/**
 * A draft made by the rostering engine: the dates, the options and a summary of how it went
 * (coverage, gaps, each business's hours against its share and why). Kept for review.
 */
export const rosterRuns = pgTable(
  'roster_runs',
  {
    id: uuid().primaryKey(),
    rosterId: uuid()
      .notNull()
      .references(() => rosters.id, { onDelete: 'cascade' }),
    from: day().notNull(),
    to: day().notNull(),
    summary: jsonb().$type<Record<string, unknown>>().notNull(),
    createdBy: uuid().references(() => users.id, { onDelete: 'set null' }),
    createdAt: createdAt(),
  },
  (t) => [index('roster_runs_roster_idx').on(t.rosterId, t.createdAt)],
);

/**
 * A personal restriction the rostering engine never breaks: for one person, everyone in a
 * business, or everyone; at one shop or all. Admin-only: the reason may be personal.
 */
export const rosterRules = pgTable(
  'roster_rules',
  {
    id: uuid().primaryKey(),
    kind: ruleKind().notNull(),
    value: integer().notNull(),
    userId: uuid().references(() => users.id, { onDelete: 'cascade' }),
    businessId: uuid().references(() => businesses.id, { onDelete: 'cascade' }),
    shopId: uuid().references(() => shops.id, { onDelete: 'cascade' }),
    reason: text(),
    /** Set by the person themselves on their availability; only they change it. */
    self: boolean().notNull().default(false),
    updatedBy: uuid().references(() => users.id, { onDelete: 'set null' }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex('roster_rules_self_key').on(t.userId, t.kind).where(sql`${t.self}`),
    index('roster_rules_shop_idx').on(t.shopId),
    index('roster_rules_user_idx').on(t.userId),
    index('roster_rules_business_idx').on(t.businessId),
    check('roster_rules_target_check', sql`num_nonnulls(${t.userId}, ${t.businessId}) <= 1`),
  ],
);

/**
 * Unable to work this shift. The shift stays the requester's until someone accepts (or an
 * admin resolves it); then the assignment moves over in one transaction. One open request per
 * assignment.
 */
export const coverRequests = pgTable(
  'cover_requests',
  {
    id: uuid().primaryKey(),
    shiftId: uuid()
      .notNull()
      .references(() => shifts.id, { onDelete: 'cascade' }),
    assignmentId: uuid()
      .notNull()
      .references(() => shiftAssignments.id, { onDelete: 'cascade' }),
    requesterId: uuid()
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    option: coverOption().notNull(),
    /** The swap partner or the arranged replacement. */
    targetUserId: uuid().references(() => users.id, { onDelete: 'set null' }),
    /** For a swap: the shift offered in exchange. */
    targetShiftId: uuid().references(() => shifts.id, { onDelete: 'set null' }),
    note: text(),
    /** Paid cover: what the vendor will pay, in cents. Settled between vendors. */
    offerCents: integer(),
    deadline: timestamp({ withTimezone: true }).notNull(),
    status: coverStatus().notNull().default('pending'),
    resolvedBy: uuid().references(() => users.id, { onDelete: 'set null' }),
    resolvedAt: timestamp({ withTimezone: true }),
    resolution: text(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex('cover_requests_open_key').on(t.assignmentId).where(sql`status in ('pending', 'escalated')`),
    index('cover_requests_requester_idx').on(t.requesterId, t.createdAt),
    index('cover_requests_target_idx').on(t.targetUserId),
    index('cover_requests_open_idx').on(t.status, t.deadline),
  ],
);

/** An offer to take an advertised paid-cover shift. Offering is agreeing: if chosen, it's theirs. */
export const coverOffers = pgTable(
  'cover_offers',
  {
    id: uuid().primaryKey(),
    requestId: uuid()
      .notNull()
      .references(() => coverRequests.id, { onDelete: 'cascade' }),
    userId: uuid()
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    note: text(),
    status: coverOfferStatus().notNull().default('offered'),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex('cover_offers_request_user_key').on(t.requestId, t.userId)],
);

// ─── Availability ────────────────────────────────────────────────────────────

/**
 * A person's usual availability per weekday, entered once and read by every roster. No row
 * for a weekday means available all day.
 */
export const availabilityWeekly = pgTable(
  'availability_weekly',
  {
    userId: uuid()
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    weekday: integer().notNull(),
    mode: availabilityMode().notNull(),
    startsAt: text(),
    endsAt: text(),
  },
  (t) => [
    primaryKey({ columns: [t.userId, t.weekday] }),
    check('availability_weekly_weekday_check', sql`${t.weekday} between 1 and 7`),
    check(
      'availability_weekly_window_check',
      sql`${t.mode} <> 'between' or (${t.startsAt} is not null and ${t.endsAt} is not null and ${t.endsAt} > ${t.startsAt})`,
    ),
  ],
);

/** Date-specific changes: holidays, appointments, or extra availability. */
export const availabilityExceptions = pgTable(
  'availability_exceptions',
  {
    id: uuid().primaryKey(),
    userId: uuid()
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    date: day().notNull(),
    mode: availabilityMode().notNull(),
    startsAt: text(),
    endsAt: text(),
    note: text(),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex('availability_exceptions_user_date_key').on(t.userId, t.date),
    check(
      'availability_exceptions_window_check',
      sql`${t.mode} <> 'between' or (${t.startsAt} is not null and ${t.endsAt} is not null and ${t.endsAt} > ${t.startsAt})`,
    ),
  ],
);

/** When a person last confirmed their availability, so "not entered yet" is distinguishable. */
export const availabilityProfiles = pgTable('availability_profiles', {
  userId: uuid()
    .primaryKey()
    .references(() => users.id, { onDelete: 'cascade' }),
  note: text(),
  updatedAt: updatedAt(),
});

// ─── Chat ────────────────────────────────────────────────────────────────────

// ─── Spaces and agreements ───────────────────────────────────────────────────

/** A rentable space in a shop: a shelf, cabinet, window bay. Who holds it comes from agreements. */
export const spaces = pgTable(
  'spaces',
  {
    id: uuid().primaryKey(),
    shopId: uuid()
      .notNull()
      .references(() => shops.id, { onDelete: 'cascade' }),
    label: text().notNull(),
    kind: text(),
    size: text(),
    notes: text(),
    /** Where it is on the shop's floor plan, in hundredths of a percent of the picture. */
    planX: integer(),
    planY: integer(),
    planW: integer(),
    planH: integer(),
    outOfUse: boolean().notNull().default(false),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [uniqueIndex('spaces_shop_label_key').on(t.shopId, sql`lower(${t.label})`)],
);

/** Kinds of agreement (shelf, shift vendor, Young Entrepreneurs): default price, how often, hours owed. */
export const agreementTypes = pgTable(
  'agreement_types',
  {
    id: uuid().primaryKey(),
    name: text().notNull(),
    description: text(),
    priceCents: integer(),
    frequency: agreementFrequency().notNull().default('week'),
    /** Roster hours owed a week, as minutes. */
    minutesPerWeek: integer(),
    active: boolean().notNull().default(true),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [uniqueIndex('agreement_types_name_key').on(sql`lower(${t.name})`)],
);

/**
 * A business renting at a shop (a space, or none) under a type, between dates. Its own price,
 * frequency or hours override the type's. Confidential; prices are financial. Ended ones are kept.
 */
export const agreements = pgTable(
  'agreements',
  {
    id: uuid().primaryKey(),
    businessId: uuid()
      .notNull()
      .references(() => businesses.id, { onDelete: 'cascade' }),
    shopId: uuid()
      .notNull()
      .references(() => shops.id, { onDelete: 'restrict' }),
    spaceId: uuid().references(() => spaces.id, { onDelete: 'set null' }),
    typeId: uuid()
      .notNull()
      .references(() => agreementTypes.id, { onDelete: 'restrict' }),
    startsOn: day().notNull(),
    endsOn: day(),
    status: agreementStatus().notNull().default('active'),
    priceCents: integer(),
    frequency: agreementFrequency(),
    minutesPerWeek: integer(),
    discountPercent: integer().notNull().default(0),
    signedOn: day(),
    /** Signing in the app: when the business was asked, and who signed, as whom, when and from where. */
    signatureRequestedAt: timestamp({ withTimezone: true }),
    signedBy: uuid().references(() => users.id, { onDelete: 'set null' }),
    signedName: text(),
    signedAt: timestamp({ withTimezone: true }),
    signedIp: text(),
    notes: text(),
    createdBy: uuid().references(() => users.id, { onDelete: 'set null' }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index('agreements_business_idx').on(t.businessId),
    index('agreements_shop_idx').on(t.shopId, t.startsOn),
    index('agreements_space_idx').on(t.spaceId),
    check('agreements_dates_check', sql`${t.endsOn} is null or ${t.endsOn} >= ${t.startsOn}`),
    check('agreements_discount_check', sql`${t.discountPercent} between 0 and 100`),
  ],
);

/**
 * A business's answer for an agreement at the end of a block: staying for the next one, leaving,
 * or wanting a change. One per agreement per block; no answer means staying.
 */
export const renewalDecisions = pgTable(
  'renewal_decisions',
  {
    id: uuid().primaryKey(),
    agreementId: uuid()
      .notNull()
      .references(() => agreements.id, { onDelete: 'cascade' }),
    blockId: uuid()
      .notNull()
      .references(() => blocks.id, { onDelete: 'cascade' }),
    decision: renewalDecision().notNull(),
    note: text(),
    decidedBy: uuid().references(() => users.id, { onDelete: 'set null' }),
    decidedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex('renewal_decisions_agreement_block_key').on(t.agreementId, t.blockId)],
);

/**
 * A business's rent for a block, beyond what its agreements work out: a change made by hand (with
 * why), and what's been paid. Only kept once an admin records something.
 */
export const blockRent = pgTable(
  'block_rent',
  {
    blockId: uuid()
      .notNull()
      .references(() => blocks.id, { onDelete: 'cascade' }),
    businessId: uuid()
      .notNull()
      .references(() => businesses.id, { onDelete: 'cascade' }),
    adjustmentCents: integer().notNull().default(0),
    adjustmentNote: text(),
    paidCents: integer().notNull().default(0),
    paidOn: day(),
    paymentNote: text(),
    updatedBy: uuid().references(() => users.id, { onDelete: 'set null' }),
    updatedAt: updatedAt(),
  },
  (t) => [
    primaryKey({ columns: [t.blockId, t.businessId] }),
    index('block_rent_business_idx').on(t.businessId),
    check('block_rent_paid_check', sql`${t.paidCents} >= 0`),
  ],
);

/**
 * An admin asking a shop's vendors to check their availability by a date, before planning the
 * roster. Who was asked is worked out when it's read (people in businesses trading at the shop);
 * someone has checked once they've saved their availability since it was sent.
 */
export const availabilityRequests = pgTable(
  'availability_requests',
  {
    id: uuid().primaryKey(),
    shopId: uuid()
      .notNull()
      .references(() => shops.id, { onDelete: 'cascade' }),
    dueOn: day().notNull(),
    note: text(),
    createdBy: uuid().references(() => users.id, { onDelete: 'set null' }),
    createdAt: createdAt(),
    /** When the day-before reminder went. */
    remindedAt: timestamp({ withTimezone: true }),
  },
  (t) => [index('availability_requests_shop_idx').on(t.shopId, t.createdAt)],
);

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

// ─── Attachments ─────────────────────────────────────────────────────────────

/**
 * A shared file. Uploaded first (belonging to nothing yet), then attached to a message, an
 * announcement or a Knowledge Hub article when that's saved; uploads never attached are removed
 * by the worker after a day. The file itself lives under
 * FILES_DIR at storage_key, which the API makes up: nothing from the upload goes into the path.
 */
export const attachments = pgTable(
  'attachments',
  {
    id: uuid().primaryKey(),
    uploaderId: uuid()
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    messageId: uuid().references(() => messages.id, { onDelete: 'cascade' }),
    announcementId: uuid().references((): AnyPgColumn => announcements.id, { onDelete: 'cascade' }),
    articleId: uuid().references((): AnyPgColumn => knowledgeArticles.id, { onDelete: 'cascade' }),
    /** A document on an agreement: confidential, like the agreement. */
    agreementId: uuid().references((): AnyPgColumn => agreements.id, { onDelete: 'cascade' }),
    /** A business's own insurance, licence or certificate: confidential. */
    businessDocumentId: uuid().references((): AnyPgColumn => businessDocuments.id, { onDelete: 'cascade' }),
    /** A shop's floor plan picture. */
    shopPlanId: uuid().references((): AnyPgColumn => shops.id, { onDelete: 'cascade' }),
    /** Order within the message, announcement, article, agreement or document. */
    position: integer().notNull().default(0),
    storageKey: text().notNull().unique(),
    fileName: text().notNull(),
    /** From the file's first bytes, not the name or what the browser said. */
    contentType: text().notNull(),
    sizeBytes: integer().notNull(),
    width: integer(),
    height: integer(),
    createdAt: createdAt(),
    attachedAt: timestamp({ withTimezone: true }),
  },
  (t) => [
    index('attachments_message_idx').on(t.messageId, t.position),
    index('attachments_pending_idx')
      .on(t.uploaderId, t.createdAt)
      .where(
        sql`${t.messageId} is null and ${t.announcementId} is null and ${t.articleId} is null and ${t.agreementId} is null and ${t.businessDocumentId} is null and ${t.shopPlanId} is null`,
      ),
    check('attachments_size_check', sql`${t.sizeBytes} >= 0`),
    check(
      'attachments_one_owner',
      sql`num_nonnulls(${t.messageId}, ${t.announcementId}, ${t.articleId}, ${t.agreementId}, ${t.businessDocumentId}, ${t.shopPlanId}) <= 1`,
    ),
    index('attachments_announcement_idx').on(t.announcementId, t.position),
    index('attachments_article_idx').on(t.articleId, t.position),
    index('attachments_agreement_idx').on(t.agreementId, t.position),
    index('attachments_business_document_idx').on(t.businessDocumentId, t.position),
    index('attachments_shop_plan_idx').on(t.shopPlanId),
  ],
);

export const applicationStatus = pgEnum('application_status', APPLICATION_STATUSES);

/** Someone applying to join, from the public form; accepted (becoming a business) or declined. */
export const applications = pgTable(
  'applications',
  {
    id: uuid().primaryKey(),
    status: applicationStatus().notNull().default('new'),
    businessName: text().notNull(),
    craft: text(),
    contactName: text().notNull(),
    email: text().notNull(),
    phone: text(),
    shopIds: uuid().array().notNull().default(sql`'{}'::uuid[]`),
    agreementTypeId: uuid().references(() => agreementTypes.id, { onDelete: 'set null' }),
    startsOn: day(),
    links: text(),
    message: text(),
    businessId: uuid().references(() => businesses.id, { onDelete: 'set null' }),
    decidedBy: uuid().references(() => users.id, { onDelete: 'set null' }),
    decidedAt: timestamp({ withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [index('applications_status_idx').on(t.status, t.createdAt)],
);

export const businessDocumentKind = pgEnum('business_document_kind', BUSINESS_DOCUMENT_KINDS);

/**
 * A business's insurance, licence or certificate, with when it runs out. Renewing one replaces its
 * file and date, which starts its reminders again.
 */
export const businessDocuments = pgTable(
  'business_documents',
  {
    id: uuid().primaryKey(),
    businessId: uuid()
      .notNull()
      .references(() => businesses.id, { onDelete: 'cascade' }),
    kind: businessDocumentKind().notNull(),
    title: text(),
    expiresOn: day(),
    uploadedBy: uuid().references(() => users.id, { onDelete: 'set null' }),
    /** When the business was reminded it's running out, and told it has. */
    remindedAt: timestamp({ withTimezone: true }),
    expiredNoticeAt: timestamp({ withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index('business_documents_business_idx').on(t.businessId),
    index('business_documents_expiry_idx').on(t.expiresOn),
  ],
);

// ─── Forms ───────────────────────────────────────────────────────────────────

export const responderKind = pgEnum('responder_kind', RESPONDER_KINDS);

/** A reusable form. Its questions are a list of {id, kind, label, help, required, options}. */
export const forms = pgTable('forms', {
  id: uuid().primaryKey(),
  title: text().notNull(),
  description: text(),
  questions: jsonb().$type<Question[]>().notNull(),
  createdBy: uuid().references(() => users.id, { onDelete: 'set null' }),
  updatedBy: uuid().references(() => users.id, { onDelete: 'set null' }),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
  archivedAt: timestamp({ withTimezone: true }),
});

/**
 * A form sent to an audience. The title, description and questions are copied when it's sent,
 * so editing the form later never changes one people are already answering.
 */
export const formAssignments = pgTable(
  'form_assignments',
  {
    id: uuid().primaryKey(),
    formId: uuid().references(() => forms.id, { onDelete: 'set null' }),
    title: text().notNull(),
    description: text(),
    questions: jsonb().$type<Question[]>().notNull(),
    responder: responderKind().notNull(),
    opensAt: timestamp({ withTimezone: true }).notNull(),
    closesAt: timestamp({ withTimezone: true }),
    createdBy: uuid().references(() => users.id, { onDelete: 'set null' }),
    createdAt: createdAt(),
    /** Set when the responses were made and people told; null while scheduled. */
    sentAt: timestamp({ withTimezone: true }),
    /** Set when the day-before reminder went out. */
    remindedAt: timestamp({ withTimezone: true }),
  },
  (t) => [
    index('form_assignments_form_idx').on(t.formId),
    index('form_assignments_due_idx').on(t.opensAt).where(sql`${t.sentAt} is null`),
  ],
);

export const formAssignmentTargets = pgTable(
  'form_assignment_targets',
  {
    id: uuid().primaryKey(),
    assignmentId: uuid()
      .notNull()
      .references(() => formAssignments.id, { onDelete: 'cascade' }),
    kind: targetKind().notNull(),
    targetId: uuid(),
    /** For an agreement type: only agreements at this shop. */
    shopId: uuid().references(() => shops.id, { onDelete: 'cascade' }),
  },
  (t) => [index('form_assignment_targets_assignment_idx').on(t.assignmentId)],
);

/**
 * One per person (or business) asked, made when the form is sent; answers are filled in later and
 * can be changed until the form closes.
 */
export const formResponses = pgTable(
  'form_responses',
  {
    id: uuid().primaryKey(),
    assignmentId: uuid()
      .notNull()
      .references(() => formAssignments.id, { onDelete: 'cascade' }),
    userId: uuid().references(() => users.id, { onDelete: 'cascade' }),
    businessId: uuid().references(() => businesses.id, { onDelete: 'cascade' }),
    answers: jsonb().$type<Answers>(),
    submittedBy: uuid().references(() => users.id, { onDelete: 'set null' }),
    submittedAt: timestamp({ withTimezone: true }),
  },
  (t) => [
    unique('form_responses_person_key').on(t.assignmentId, t.userId),
    unique('form_responses_business_key').on(t.assignmentId, t.businessId),
    index('form_responses_user_idx').on(t.userId),
    index('form_responses_business_idx').on(t.businessId),
    check('form_responses_one_responder', sql`(${t.userId} is null) <> (${t.businessId} is null)`),
  ],
);

// ─── Tasks and checklists ────────────────────────────────────────────────────

/** A task, with an optional checklist of steps ({id, label}), sent when it's made. */
export const tasks = pgTable('tasks', {
  id: uuid().primaryKey(),
  title: text().notNull(),
  description: text(),
  items: jsonb().$type<TaskItem[]>().notNull(),
  dueAt: timestamp({ withTimezone: true }),
  responder: responderKind().notNull(),
  createdBy: uuid().references(() => users.id, { onDelete: 'set null' }),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
  /** Set when the day-before reminder went out. Cleared if the due date moves. */
  remindedAt: timestamp({ withTimezone: true }),
  /** Also give it to people (or businesses) who join the audience later: onboarding. */
  autoAdd: boolean().notNull().default(false),
  /** Left out on purpose: those already in the audience when it was sent to newcomers only. */
  autoSkip: jsonb().$type<string[]>().notNull().default([]),
});

export const taskTargets = pgTable(
  'task_targets',
  {
    id: uuid().primaryKey(),
    taskId: uuid()
      .notNull()
      .references(() => tasks.id, { onDelete: 'cascade' }),
    kind: targetKind().notNull(),
    targetId: uuid(),
    /** For an agreement type: only agreements at this shop. */
    shopId: uuid().references(() => shops.id, { onDelete: 'cascade' }),
  },
  (t) => [index('task_targets_task_idx').on(t.taskId)],
);

/** One per person (or business) the task went to: which steps are ticked, and when it was finished. */
export const taskAssignments = pgTable(
  'task_assignments',
  {
    id: uuid().primaryKey(),
    taskId: uuid()
      .notNull()
      .references(() => tasks.id, { onDelete: 'cascade' }),
    userId: uuid().references(() => users.id, { onDelete: 'cascade' }),
    businessId: uuid().references(() => businesses.id, { onDelete: 'cascade' }),
    done: jsonb().$type<string[]>().notNull().default([]),
    completedAt: timestamp({ withTimezone: true }),
    completedBy: uuid().references(() => users.id, { onDelete: 'set null' }),
    updatedAt: updatedAt(),
  },
  (t) => [
    unique('task_assignments_person_key').on(t.taskId, t.userId),
    unique('task_assignments_business_key').on(t.taskId, t.businessId),
    index('task_assignments_user_idx').on(t.userId),
    index('task_assignments_business_idx').on(t.businessId),
    check('task_assignments_one_assignee', sql`(${t.userId} is null) <> (${t.businessId} is null)`),
  ],
);

// ─── Audit log ───────────────────────────────────────────────────────────────

/**
 * Who did what, for the things that need a record: admin access changes, confidential business
 * details seen or changed, exports and hours overrides. Written alongside the change; never edited.
 * Names are copied in, so the record still reads properly after someone leaves.
 */
export const auditEvents = pgTable(
  'audit_events',
  {
    id: uuid().primaryKey(),
    at: timestamp({ withTimezone: true }).notNull().defaultNow(),
    actorId: uuid().references(() => users.id, { onDelete: 'set null' }),
    actorName: text().notNull(),
    /** e.g. admin.access_changed, business.confidential_viewed, export.hours. */
    action: text().notNull(),
    /** What it was about: a business, a person, a role, a form… and its name at the time. */
    targetType: text(),
    targetId: uuid(),
    targetName: text(),
    /** One line in plain words. */
    summary: text().notNull(),
    details: jsonb().$type<Record<string, unknown>>(),
    ip: text(),
  },
  (t) => [
    index('audit_events_at_idx').on(t.at),
    index('audit_events_actor_idx').on(t.actorId, t.at),
    index('audit_events_target_idx').on(t.targetId, t.at),
  ],
);

// ─── Calendar feeds ──────────────────────────────────────────────────────────

/**
 * A private address that a calendar app (Apple, Google, Outlook) subscribes to for one
 * person's shifts. The token is kept as-is so the link can be shown again: it only reveals
 * that person's published shifts, which this database holds anyway. Resetting replaces it.
 */
export const calendarFeeds = pgTable(
  'calendar_feeds',
  {
    userId: uuid()
      .primaryKey()
      .references(() => users.id, { onDelete: 'cascade' }),
    token: text().notNull(),
    createdAt: createdAt(),
    lastFetchedAt: timestamp({ withTimezone: true }),
  },
  (t) => [uniqueIndex('calendar_feeds_token_key').on(t.token)],
);

// ─── Announcements ───────────────────────────────────────────────────────────

/**
 * A message from LFC to some or all of its people. A draft has no publish time; a scheduled one
 * has one in the future; it's sent (receipts made, notifications out) when the time comes.
 */
export const announcements = pgTable(
  'announcements',
  {
    id: uuid().primaryKey(),
    title: text().notNull(),
    body: text().notNull(),
    authorId: uuid().references(() => users.id, { onDelete: 'set null' }),
    publishAt: timestamp({ withTimezone: true }),
    expiresAt: timestamp({ withTimezone: true }),
    requiresAck: boolean().notNull().default(false),
    pinned: boolean().notNull().default(false),
    /** When receipts were made and notifications sent. */
    sentAt: timestamp({ withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index('announcements_due_idx').on(t.sentAt, t.publishAt)],
);

/** Who it goes to: everyone, or a shop, group, business or person (`target_id`). */
export const announcementTargets = pgTable(
  'announcement_targets',
  {
    id: uuid().primaryKey(),
    announcementId: uuid()
      .notNull()
      .references(() => announcements.id, { onDelete: 'cascade' }),
    kind: audienceKind().notNull(),
    /** Points at a shop, group, business or user depending on `kind`; null for everyone. */
    targetId: uuid(),
  },
  (t) => [index('announcement_targets_announcement_idx').on(t.announcementId)],
);

/** One per person it was sent to: when they read it, and acknowledged it if asked to. */
export const announcementReceipts = pgTable(
  'announcement_receipts',
  {
    announcementId: uuid()
      .notNull()
      .references(() => announcements.id, { onDelete: 'cascade' }),
    userId: uuid()
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    readAt: timestamp({ withTimezone: true }),
    acknowledgedAt: timestamp({ withTimezone: true }),
  },
  (t) => [
    primaryKey({ columns: [t.announcementId, t.userId] }),
    index('announcement_receipts_user_idx').on(t.userId),
  ],
);

// ─── Knowledge Hub ───────────────────────────────────────────────────────────

export const knowledgeCategories = pgTable('knowledge_categories', {
  id: uuid().primaryKey(),
  name: text().notNull(),
  description: text(),
  createdAt: createdAt(),
});

/**
 * An article: a draft until it has a publish time. Readable by everyone unless it has audience
 * rows, then only by them (and editors). `search` is kept by Postgres for full-text search.
 */
export const knowledgeArticles = pgTable(
  'knowledge_articles',
  {
    id: uuid().primaryKey(),
    categoryId: uuid().references(() => knowledgeCategories.id, { onDelete: 'set null' }),
    title: text().notNull(),
    body: text().notNull(),
    pinned: boolean().notNull().default(false),
    publishedAt: timestamp({ withTimezone: true }),
    authorId: uuid().references(() => users.id, { onDelete: 'set null' }),
    updatedBy: uuid().references(() => users.id, { onDelete: 'set null' }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    search: tsvector().generatedAlwaysAs(
      (): SQL =>
        sql`setweight(to_tsvector('english', ${knowledgeArticles.title}), 'A') || setweight(to_tsvector('english', ${knowledgeArticles.body}), 'B')`,
    ),
  },
  (t) => [
    index('knowledge_articles_category_idx').on(t.categoryId),
    index('knowledge_articles_search_idx').using('gin', t.search),
  ],
);

/** Who can read an article: shops, groups, businesses or people. None means everyone. */
export const knowledgeAudiences = pgTable(
  'knowledge_audiences',
  {
    id: uuid().primaryKey(),
    articleId: uuid()
      .notNull()
      .references(() => knowledgeArticles.id, { onDelete: 'cascade' }),
    kind: audienceKind().notNull(),
    targetId: uuid().notNull(),
  },
  (t) => [index('knowledge_audiences_article_idx').on(t.articleId)],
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
