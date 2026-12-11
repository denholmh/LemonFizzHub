import { z } from 'zod';
import { DEVICE_PLATFORMS, EMAIL_NOTIFICATION_PREFS, LOGIN_CODE_LENGTH, MESSAGE_MAX_LENGTH } from './domain';
import { MAX_ATTACHMENTS_PER_MESSAGE } from './files';
import { PERMISSION_KEYS, type Permission } from './permissions';

/** Request schemas. The API validates with these; clients can reuse them for form validation. */

export const emailSchema = z
  .string()
  .trim()
  .toLowerCase()
  .pipe(z.email({ message: 'Enter a valid email address' }));

export const magicLinkRequestSchema = z.object({
  email: emailSchema,
});
export type MagicLinkRequest = z.infer<typeof magicLinkRequestSchema>;

export const verifyLoginSchema = z.union([
  z.object({ token: z.string().min(20).max(200) }),
  z.object({
    email: emailSchema,
    code: z
      .string()
      .trim()
      .regex(new RegExp(`^\\d{${LOGIN_CODE_LENGTH}}$`), 'Enter the 6-digit code from the email'),
  }),
]);
export type VerifyLoginRequest = z.infer<typeof verifyLoginSchema>;

export const refreshRequestSchema = z.object({
  refreshToken: z.string().min(20).max(200).optional(),
});
export type RefreshRequest = z.infer<typeof refreshRequestSchema>;

export const sendMessageSchema = z
  .object({
    body: z.string().trim().max(MESSAGE_MAX_LENGTH).default(''),
    /** Uploaded with POST /files first; the sender's own, not yet sent. */
    attachmentIds: z
      .array(z.uuid())
      .max(MAX_ATTACHMENTS_PER_MESSAGE, `Up to ${MAX_ATTACHMENTS_PER_MESSAGE} files in one message`)
      .default([]),
    /** Client-generated id so retries never create duplicates. */
    clientId: z.string().min(1).max(64),
  })
  .refine((m) => m.body.length > 0 || m.attachmentIds.length > 0, {
    message: 'Message is empty',
    path: ['body'],
  });
export type SendMessageRequest = z.infer<typeof sendMessageSchema>;

export const listMessagesQuerySchema = z.object({
  before: z.uuid().optional(),
  after: z.uuid().optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});
export type ListMessagesQuery = z.infer<typeof listMessagesQuerySchema>;

export const markReadSchema = z.object({
  messageId: z.uuid(),
});
export type MarkReadRequest = z.infer<typeof markReadSchema>;

export const muteConversationSchema = z.object({
  /** ISO timestamp to mute until, or null to unmute. */
  mutedUntil: z.iso.datetime().nullable(),
});
export type MuteConversationRequest = z.infer<typeof muteConversationSchema>;

export const openDirectSchema = z.object({
  userId: z.uuid(),
});
export type OpenDirectRequest = z.infer<typeof openDirectSchema>;

export const createGroupSchema = z.object({
  title: z.string().trim().min(1).max(80),
  memberIds: z.array(z.uuid()).min(1).max(500),
  onlyAdminsPost: z.boolean().default(false),
});
export type CreateGroupRequest = z.infer<typeof createGroupSchema>;

/** Vendors can update their own contact details, but not contractual details. */
export const updateMeSchema = z.object({
  name: z.string().trim().min(1).max(120).optional(),
  phone: z.string().trim().max(40).nullable().optional(),
  /** A reminder the afternoon before each shift. */
  shiftReminders: z.boolean().optional(),
  emailNotifications: z.enum(EMAIL_NOTIFICATION_PREFS).optional(),
});
export type UpdateMeRequest = z.infer<typeof updateMeSchema>;

/** Owner/admin adds a person who isn't a vendor login yet, e.g. a staff member who will be an admin. */
export const invitePersonSchema = z.object({
  name: z.string().trim().min(1).max(120),
  email: emailSchema,
  phone: z.string().trim().max(40).nullable().default(null),
  /** Email them a sign-in link straight away. */
  sendInvite: z.boolean().default(true),
});
export type InvitePersonRequest = z.input<typeof invitePersonSchema>;

const permissionSchema = z.enum(PERMISSION_KEYS as [Permission, ...Permission[]]);

export const adminRoleSchema = z.object({
  name: z.string().trim().min(1).max(80),
  description: z.string().trim().max(500).nullable().default(null),
  permissions: z.array(permissionSchema).max(PERMISSION_KEYS.length),
});
export type AdminRoleRequest = z.infer<typeof adminRoleSchema>;

export const setAdminAssignmentsSchema = z.object({
  /** Replaces all of the user's role assignments. An empty list removes their admin access. */
  assignments: z.array(z.object({ roleId: z.uuid(), shopId: z.uuid().nullable() })).max(100),
});
export type SetAdminAssignmentsRequest = z.infer<typeof setAdminAssignmentsSchema>;

export const searchMessagesQuerySchema = z.object({
  q: z.string().trim().min(2).max(200),
  limit: z.coerce.number().int().min(1).max(50).default(20),
});

export const registerDeviceSchema = z.object({
  platform: z.enum(DEVICE_PLATFORMS),
  /** Expo push token (ExponentPushToken[...]) on mobile. */
  pushToken: z.string().min(10).max(4096),
  appVersion: z.string().max(40).optional(),
});
export type RegisterDeviceRequest = z.infer<typeof registerDeviceSchema>;

export const unregisterDeviceSchema = z.object({
  pushToken: z.string().min(10).max(4096),
});

export const listNotificationsQuerySchema = z.object({
  before: z.uuid().optional(),
  limit: z.coerce.number().int().min(1).max(100).default(30),
});

export const focusPayloadSchema = z.object({
  conversationId: z.uuid().nullable(),
});
export const typingPayloadSchema = z.object({
  conversationId: z.uuid(),
});
