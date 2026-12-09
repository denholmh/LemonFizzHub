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

export const MESSAGE_MAX_LENGTH = 4000;
export const LOGIN_CODE_LENGTH = 6;
