import { z } from 'zod';
import type { AgreementDto, MyRentDto } from './agreements';
import type { BusinessDocumentDto } from './documents';
import {
  BUSINESS_MEMBER_ROLES,
  BUSINESS_STATUSES,
  type BusinessMemberRole,
  type BusinessStatus,
} from './domain';
import type { PersonContact, UserRef } from './dto';
import type { MyHoursDto, NamedRef } from './rostering';
import { emailSchema } from './schemas';

/** Business records as the admin screens see them. */

export const BUSINESS_STATUS_LABELS: Record<BusinessStatus, string> = {
  upcoming: 'Starting soon',
  active: 'Active',
  inactive: 'Paused',
  former: 'Former',
};

export const BUSINESS_STATUS_HINTS: Record<BusinessStatus, string> = {
  upcoming: 'Signed up but not trading yet. In the directory and chats.',
  active: 'Trading now. In the directory, chats and rosters.',
  inactive: 'Taking a break. Stays in the directory but leaves the chats.',
  former: 'No longer with Lemon Fizz. Hidden everywhere; history is kept.',
};

export const BUSINESS_ROLE_LABELS: Record<BusinessMemberRole, string> = {
  primary: 'Main contact',
  member: 'Team member',
};

export interface BusinessSummaryDto {
  id: string;
  name: string;
  craft: string | null;
  status: BusinessStatus;
  shops: NamedRef[];
  /** Main contact first. */
  people: { id: string; name: string; role: BusinessMemberRole }[];
  createdAt: string;
}

export interface BusinessPersonDto {
  id: string;
  name: string;
  email: string;
  phone: string | null;
  role: BusinessMemberRole;
  /** invited: hasn't signed in yet; disabled: sign-in turned off. */
  status: 'invited' | 'active' | 'disabled';
  /** Admins and the owner are managed on Team & access, not here. */
  isAdmin: boolean;
  /** Other businesses this login belongs to. */
  otherBusinesses: NamedRef[];
  lastActiveAt: string | null;
}

export interface BusinessDetailDto {
  id: string;
  name: string;
  craft: string | null;
  status: BusinessStatus;
  marketplaceVendorId: string | null;
  shops: NamedRef[];
  people: BusinessPersonDto[];
  /** Hours at each shop in its current block. */
  hours: MyHoursDto[];
  /** Shifts ever worked or rostered for this business, and those still to come. */
  totalShifts: number;
  upcomingShifts: number;
  /** Only for admins who can see confidential records. */
  confidential?: { planTier: string | null; privateNotes: string | null };
  /** What the viewer may change. Shops outside their scope can't be added or removed. */
  can: { edit: boolean; editConfidential: boolean; delete: boolean };
  /** Shops the viewer may link the business to or unlink it from. */
  editableShopIds: string[];
  createdAt: string;
}

/** A published shift someone in the business is on. */
export interface BusinessShiftDto {
  id: string;
  date: string;
  start: string;
  end: string;
  roster: NamedRef;
  shop: NamedRef | null;
  person: UserRef;
  /** They've confirmed it. */
  acknowledged: boolean;
}

/**
 * A vendor's own business, as they see it: its people, the shops it trades at, its hours this
 * block and who in it is on which shift in the next fortnight. Contractual details are admin-only.
 */
export interface MyBusinessDto {
  id: string;
  name: string;
  craft: string | null;
  myRole: BusinessMemberRole;
  shops: NamedRef[];
  people: PersonContact[];
  hours: MyHoursDto[];
  /** Published shifts in the next two weeks that count for the business, whoever is on them. */
  upcoming: BusinessShiftDto[];
  /** The business's chat with the Lemon Fizz admins, when they're in it. */
  conversationId: string | null;
  /** Its agreements (not drafts), with their terms: the business's own to see. */
  agreements: AgreementDto[];
  /** Its rent at each shop this block: due, paid and still to pay. */
  rent: MyRentDto[];
  /** Its insurance, licences and certificates, with when they run out. */
  documents: BusinessDocumentDto[];
}

export interface RemoveBusinessResultDto {
  outcome: 'deleted';
}

const text = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .nullish()
    .transform((v) => (v ? v : null));

const nameSchema = z.string().trim().min(1, 'Enter a name').max(120);
const phoneSchema = z
  .string()
  .trim()
  .max(40)
  .nullish()
  .transform((v) => (v ? v : null));

export const createBusinessSchema = z.object({
  name: nameSchema,
  craft: text(120),
  status: z.enum(BUSINESS_STATUSES).default('active'),
  shopIds: z.array(z.uuid()).max(50).default([]),
  marketplaceVendorId: text(120),
  planTier: text(60),
  privateNotes: text(2000),
});
export type CreateBusinessRequest = z.input<typeof createBusinessSchema>;

export const updateBusinessSchema = z.object({
  name: nameSchema.optional(),
  craft: text(120).optional(),
  status: z.enum(BUSINESS_STATUSES).optional(),
  marketplaceVendorId: text(120).optional(),
  planTier: text(60).optional(),
  privateNotes: text(2000).optional(),
});
export type UpdateBusinessRequest = z.input<typeof updateBusinessSchema>;

export const setBusinessShopsSchema = z.object({ shopIds: z.array(z.uuid()).max(50) });
export type SetBusinessShopsRequest = z.input<typeof setBusinessShopsSchema>;

/** Links a login to a business, creating it if the email is new. */
export const addBusinessPersonSchema = z.object({
  email: emailSchema,
  /** Needed when the email has no login yet. */
  name: nameSchema.optional(),
  phone: phoneSchema.optional(),
  role: z.enum(BUSINESS_MEMBER_ROLES).default('member'),
  /** Email them a sign-in link (only for a new or never-signed-in login). */
  sendInvite: z.boolean().default(true),
});
export type AddBusinessPersonRequest = z.input<typeof addBusinessPersonSchema>;

export const updateBusinessPersonSchema = z.object({ role: z.enum(BUSINESS_MEMBER_ROLES) });
export type UpdateBusinessPersonRequest = z.input<typeof updateBusinessPersonSchema>;

/** A vendor login's contact details and whether they can sign in. */
export const updateVendorLoginSchema = z.object({
  name: nameSchema.optional(),
  email: emailSchema.optional(),
  phone: phoneSchema.optional(),
  /** false turns sign-in off and signs them out everywhere. */
  canSignIn: z.boolean().optional(),
});
export type UpdateVendorLoginRequest = z.input<typeof updateVendorLoginSchema>;
