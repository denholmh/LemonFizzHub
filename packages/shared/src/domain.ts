/** All current shops are in South Australia. Each shop row still carries its own timezone. */
export const DEFAULT_TIMEZONE = 'Australia/Adelaide';

export const USER_STATUSES = ['invited', 'active', 'disabled'] as const;
export type UserStatus = (typeof USER_STATUSES)[number];

/** A login can belong to one or more businesses (multiple logins per business is supported from day one). */
export const BUSINESS_MEMBER_ROLES = ['primary', 'member'] as const;
export type BusinessMemberRole = (typeof BUSINESS_MEMBER_ROLES)[number];

export const BUSINESS_STATUSES = ['upcoming', 'active', 'inactive', 'former'] as const;
export type BusinessStatus = (typeof BUSINESS_STATUSES)[number];

/**
 * direct:   private chat between exactly two people.
 * group:    named chat with hand-picked members (e.g. "Young Entrepreneurs").
 * location: one chat per shop; members are synced from the businesses at that shop plus admins
 *           who hold `chat.participate` for that shop.
 * business: business/admin chat, named after the business; members are the business's logins plus admins
 *           who hold `chat.participate` for one of the business's shops.
 */
export const CONVERSATION_KINDS = ['direct', 'group', 'location', 'business'] as const;
export type ConversationKind = (typeof CONVERSATION_KINDS)[number];

export const DEVICE_PLATFORMS = ['ios', 'android', 'web'] as const;
export type DevicePlatform = (typeof DEVICE_PLATFORMS)[number];

/** In-app inbox notification types. Chat messages notify by push only and do not create inbox rows. */
export const NOTIFICATION_TYPES = [
  'shift.published',
  'shift.changed',
  'shift.acknowledge_required',
  'cover.requested',
  'cover.accepted',
  'cover.declined',
  'cover.advertised',
  'cover.deadline',
  'announcement.published',
  'announcement.acknowledge_required',
  'task.assigned',
  'form.assigned',
  'availability.requested',
  'system',
] as const;
export type NotificationType = (typeof NOTIFICATION_TYPES)[number];

/**
 * shop:   the main roster for one shop (one per shop).
 * custom: anything else the owner creates — workshops, events, bump-ins, training — at a shop or elsewhere.
 */
export const ROSTER_KINDS = ['shop', 'custom'] as const;
export type RosterKind = (typeof ROSTER_KINDS)[number];

/** draft: only admins see it. published: visible to the person on it. cancelled: kept for history. */
export const SHIFT_STATUSES = ['draft', 'published', 'cancelled'] as const;
export type ShiftStatus = (typeof SHIFT_STATUSES)[number];

/** How a person came to be on a shift. Drives hours crediting for swaps and cover. */
export const ASSIGNMENT_SOURCES = [
  'allocated',
  'claimed',
  'swap',
  'own_replacement',
  'paid_cover',
  'lfc_cover',
] as const;
export type AssignmentSource = (typeof ASSIGNMENT_SOURCES)[number];

export const ASSIGNMENT_SOURCE_LABELS: Record<AssignmentSource, string> = {
  allocated: 'Allocated',
  claimed: 'Claimed open shift',
  swap: 'Swap',
  own_replacement: 'Own replacement',
  paid_cover: 'Paid cover',
  lfc_cover: 'Lemon Fizz cover',
};

export const ASSIGNMENT_STATUSES = ['active', 'ended'] as const;
export type AssignmentStatus = (typeof ASSIGNMENT_STATUSES)[number];

/**
 * A person's availability for a weekday or a date.
 * any:     available all day (also the meaning of "nothing entered").
 * between: available only between `start` and `end`.
 * none:    not available.
 */
export const AVAILABILITY_MODES = ['any', 'between', 'none'] as const;
export type AvailabilityMode = (typeof AVAILABILITY_MODES)[number];

/** Longest shift the builder accepts, in minutes. */
export const MAX_SHIFT_MINUTES = 16 * 60;

export const MESSAGE_MAX_LENGTH = 4000;
export const LOGIN_CODE_LENGTH = 6;
