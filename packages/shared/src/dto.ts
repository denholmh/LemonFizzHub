import type {
  BusinessMemberRole,
  BusinessStatus,
  ConversationKind,
  DevicePlatform,
  EmailNotificationPref,
  NotificationType,
  UserStatus,
} from './domain';
import type { AttachmentDto } from './files';
import type { EffectivePermissions, Permission } from './permissions';

/** Response shapes returned by the API. Dates are ISO-8601 strings. */

export interface ShopSummary {
  id: string;
  name: string;
  slug: string;
  timezone: string;
}

export interface BusinessMembership {
  id: string;
  name: string;
  role: BusinessMemberRole;
}

export interface MeDto {
  id: string;
  name: string;
  email: string;
  phone: string | null;
  /** Gets a reminder the afternoon before each shift. */
  shiftReminders: boolean;
  /** When notifications also go by email. */
  emailNotifications: EmailNotificationPref;
  isOwner: boolean;
  /** True when the user is the owner or holds any admin role. */
  isAdmin: boolean;
  permissions: EffectivePermissions;
  businesses: BusinessMembership[];
  /** Shops the user's businesses trade at. */
  shops: ShopSummary[];
}

export interface PersonContact {
  id: string;
  name: string;
  email: string;
  phone: string | null;
  role: BusinessMemberRole;
}

/**
 * Directory entry for a business. Contact details are visible to every signed-in user
 * so vendors can reach each other. `confidential` is only present for admins with
 * `people.view_confidential` at one of the business's shops.
 */
export interface DirectoryBusinessDto {
  id: string;
  name: string;
  craft: string | null;
  status: BusinessStatus;
  shops: Pick<ShopSummary, 'id' | 'name'>[];
  people: PersonContact[];
  confidential?: {
    planTier: string | null;
    privateNotes: string | null;
  };
}

/** Lightweight entry for people pickers (new message, group members). No contact details. */
export interface PersonSummaryDto {
  id: string;
  name: string;
  kind: 'owner' | 'admin' | 'vendor' | 'staff';
  /** Business name(s) for vendors, "Owner" / "Admin" / "Staff" otherwise. */
  label: string;
}

/** Everyone with a login, for the admin console. */
export interface AdminPersonDto {
  id: string;
  name: string;
  email: string;
  phone: string | null;
  status: UserStatus;
  isOwner: boolean;
  isAdmin: boolean;
  businesses: string[];
  lastActiveAt: string | null;
}

export interface UserRef {
  id: string;
  name: string;
}

export interface MessageDto {
  id: string;
  conversationId: string;
  sender: UserRef;
  /** May be empty when the message carries attachments. */
  body: string;
  attachments: AttachmentDto[];
  clientId: string | null;
  createdAt: string;
  editedAt: string | null;
}

export interface ConversationDto {
  id: string;
  kind: ConversationKind;
  /** Title as seen by the requesting user: "Blackwood", "Wattle & Clay", or the other person's name. */
  title: string;
  shopId: string | null;
  businessId: string | null;
  memberCount: number;
  canPost: boolean;
  lastMessage: MessageDto | null;
  unreadCount: number;
  lastReadMessageId: string | null;
  mutedUntil: string | null;
}

export interface ConversationMemberDto {
  user: UserRef;
  lastReadMessageId: string | null;
  lastReadAt: string | null;
}

export interface MessagePage {
  messages: MessageDto[];
  /** Pass as `before` to load older messages; null when there is nothing older. */
  nextBefore: string | null;
}

export interface NotificationDto {
  id: string;
  type: NotificationType;
  title: string;
  body: string;
  data: Record<string, unknown>;
  createdAt: string;
  readAt: string | null;
}

export interface AdminRoleDto {
  id: string;
  name: string;
  description: string | null;
  permissions: Permission[];
}

export interface AdminAssignmentDto {
  roleId: string;
  /** null = all shops */
  shopId: string | null;
}

export interface AdminDto {
  user: UserRef & { email: string };
  isOwner: boolean;
  assignments: AdminAssignmentDto[];
  permissions: EffectivePermissions;
}

export interface DeviceDto {
  id: string;
  platform: DevicePlatform;
  appVersion: string | null;
  lastSeenAt: string;
}

export interface AuthResponse {
  accessToken: string;
  accessTokenExpiresAt: string;
  /** Mobile clients keep this in secure storage. Web clients ignore it and rely on the httpOnly cookie. */
  refreshToken: string;
  user: MeDto;
}

export interface ApiErrorBody {
  error: string;
  message: string;
  details?: unknown;
}
