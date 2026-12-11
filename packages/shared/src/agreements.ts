import { z } from 'zod';
import { DEFAULT_TIMEZONE } from './domain';
import type { AttachmentDto } from './files';
import type { NamedRef } from './rostering';
import { dayLabel, daysBetween, shortTime, utcToZoned } from './time';

/**
 * Spaces, agreement types and agreements: what a business rents, where, on what terms, and the
 * roster hours that come with it. Agreements are confidential; prices are financial.
 */

/** How often an agreement's price is charged. */
export const AGREEMENT_FREQUENCIES = ['week', 'month', 'block', 'once'] as const;
export type AgreementFrequency = (typeof AGREEMENT_FREQUENCIES)[number];
export const FREQUENCY_LABELS: Record<AgreementFrequency, string> = {
  week: 'a week',
  month: 'a month',
  block: 'a block',
  once: 'once',
};

/** draft: being prepared, counts for nothing. active: in force between its dates. ended: kept for history. */
export const AGREEMENT_STATUSES = ['draft', 'active', 'ended'] as const;
export type AgreementStatus = (typeof AGREEMENT_STATUSES)[number];
export const AGREEMENT_STATUS_LABELS: Record<AgreementStatus, string> = {
  draft: 'Draft',
  active: 'Active',
  ended: 'Ended',
};

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const date = z.string().regex(DATE_RE, 'Use a date like 2027-01-31');
const optionalText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .nullish()
    .transform((v) => v || null);
/** Money in cents, up to $100,000. */
const cents = z.number().int().min(0).max(10_000_000);
/** Roster hours a week, as minutes, up to 60 hours. */
const minutesPerWeek = z
  .number()
  .int()
  .min(0)
  .max(60 * 60);

// ─── Spaces ──────────────────────────────────────────────────────────────────

export interface SpaceDto {
  id: string;
  shopId: string;
  label: string;
  /** "Shelf", "Cabinet", "Window bay": whatever the shop calls it. */
  kind: string | null;
  size: string | null;
  notes: string | null;
  outOfUse: boolean;
  /** Who holds it today under an active agreement, if anyone. */
  heldBy: NamedRef | null;
}

export const spaceSchema = z.object({
  label: z.string().trim().min(1, 'Give the space a name').max(60),
  kind: optionalText(40),
  size: optionalText(60),
  notes: optionalText(500),
  outOfUse: z.boolean().default(false),
});
export type SpaceRequest = z.input<typeof spaceSchema>;

// ─── Agreement types ─────────────────────────────────────────────────────────

export interface AgreementTypeDto {
  id: string;
  name: string;
  description: string | null;
  /** Default price in cents, charged each `frequency`. */
  priceCents: number | null;
  frequency: AgreementFrequency;
  /** Roster hours owed a week, as minutes. */
  minutesPerWeek: number | null;
  active: boolean;
  /** Agreements of this type, of any status. */
  agreements: number;
}

export const agreementTypeSchema = z.object({
  name: z.string().trim().min(1, 'Give the type a name').max(80),
  description: optionalText(500),
  priceCents: cents.nullish().transform((v) => v ?? null),
  frequency: z.enum(AGREEMENT_FREQUENCIES).default('week'),
  minutesPerWeek: minutesPerWeek.nullish().transform((v) => v ?? null),
  active: z.boolean().default(true),
});
export type AgreementTypeRequest = z.input<typeof agreementTypeSchema>;

// ─── Agreements ──────────────────────────────────────────────────────────────

export interface AgreementDto {
  id: string;
  business: NamedRef;
  shop: NamedRef;
  space: NamedRef | null;
  type: NamedRef;
  startsOn: string;
  endsOn: string | null;
  status: AgreementStatus;
  /** Effective terms: the agreement's own, or its type's. */
  frequency: AgreementFrequency;
  minutesPerWeek: number;
  discountPercent: number;
  /** Price after discount, in cents. Null when the viewer can't see financial details. */
  priceCents: number | null;
  /** The agreement's own price before discount, when it overrides the type's (financial). */
  ownPriceCents?: number | null;
  ownMinutesPerWeek: number | null;
  ownFrequency: AgreementFrequency | null;
  signedOn: string | null;
  notes: string | null;
  updatedAt: string;
  /** The agreement itself, a signed copy, conditions: confidential, like the agreement. */
  documents: AttachmentDto[];
  signature: AgreementSignatureDto;
}

/** Signing in the app: when the business was asked, and who signed as whom, when. */
export interface AgreementSignatureDto {
  requestedAt: string | null;
  signedBy: NamedRef | null;
  signedName: string | null;
  signedAt: string | null;
}

export const signAgreementSchema = z.object({
  name: z.string().trim().min(3, 'Type your full name').max(120),
  agree: z.literal(true, { message: 'Tick to say you agree' }),
});
export type SignAgreementRequest = z.input<typeof signAgreementSchema>;

export const agreementSchema = z
  .object({
    shopId: z.uuid(),
    spaceId: z
      .uuid()
      .nullish()
      .transform((v) => v ?? null),
    typeId: z.uuid(),
    startsOn: date,
    endsOn: date.nullish().transform((v) => v ?? null),
    status: z.enum(AGREEMENT_STATUSES).default('active'),
    /** Leave out to use the type's. */
    priceCents: cents.nullish().transform((v) => v ?? null),
    frequency: z
      .enum(AGREEMENT_FREQUENCIES)
      .nullish()
      .transform((v) => v ?? null),
    minutesPerWeek: minutesPerWeek.nullish().transform((v) => v ?? null),
    discountPercent: z.number().int().min(0).max(100).default(0),
    signedOn: date.nullish().transform((v) => v ?? null),
    notes: optionalText(2000),
    /** Documents uploaded with POST /files. */
    attachmentIds: z.array(z.uuid()).max(10).default([]),
  })
  .refine((a) => !a.endsOn || a.endsOn >= a.startsOn, {
    message: 'The end date must be on or after the start date',
    path: ['endsOn'],
  });
export type AgreementRequest = z.input<typeof agreementSchema>;

/** Agreements Lemon Fizz has asked the business to sign that nobody has signed yet. */
export const awaitingSignature = (list: AgreementDto[]) =>
  list.filter((a) => a.signature.requestedAt && !a.signature.signedAt && a.status !== 'ended');

/** "Sat 12 Dec, 3:04pm" in Lemon Fizz's time zone. */
const momentLabel = (iso: string) => {
  const z = utcToZoned(iso, DEFAULT_TIMEZONE);
  return `${dayLabel(z.date)}, ${shortTime(z.time)}`;
};

/**
 * The agreement's signing, in words: "Signed in the app by Maya Chen, Sat 12 Dec, 3:04pm",
 * "Waiting for Wattle & Clay to sign (asked Fri 11 Dec, 9am)", or null when it wasn't signed in the app.
 */
export function signatureWords(a: AgreementDto): string | null {
  const s = a.signature;
  if (s.signedAt) {
    const who = s.signedBy?.name ?? 'someone who has since left';
    const as = s.signedName && s.signedName !== s.signedBy?.name ? ` as “${s.signedName}”` : '';
    return `Signed in the app by ${who}${as}, ${momentLabel(s.signedAt)}`;
  }
  if (s.requestedAt) return `Waiting for ${a.business.name} to sign (asked ${momentLabel(s.requestedAt)})`;
  return null;
}

// ─── Working things out ──────────────────────────────────────────────────────

/** Days an agreement is in force within a date range (inclusive), counting only active ones. */
export function daysInForce(
  a: { startsOn: string; endsOn: string | null; status: AgreementStatus },
  from: string,
  to: string,
): number {
  if (a.status !== 'active') return 0;
  const start = a.startsOn > from ? a.startsOn : from;
  const end = a.endsOn && a.endsOn < to ? a.endsOn : to;
  return end < start ? 0 : daysBetween(start, end) + 1;
}

/** Roster minutes an agreement owes in a block: its hours a week over the days it covers, to the half hour. */
export function minutesOwed(
  a: { startsOn: string; endsOn: string | null; status: AgreementStatus; minutesPerWeek: number },
  from: string,
  to: string,
): number {
  const days = daysInForce(a, from, to);
  return Math.round((a.minutesPerWeek * days) / 7 / 30) * 30;
}

/**
 * Rent an agreement brings in for a block, in cents: weekly and monthly prices pro rata by the days
 * in force, a block price pro rata by the share of the block, a one-off price in the block it starts.
 */
export function rentDue(
  a: {
    startsOn: string;
    endsOn: string | null;
    status: AgreementStatus;
    frequency: AgreementFrequency;
    priceCents: number;
  },
  from: string,
  to: string,
): number {
  const days = daysInForce(a, from, to);
  if (days === 0) return 0;
  switch (a.frequency) {
    case 'week':
      return Math.round((a.priceCents * days) / 7);
    case 'month':
      return Math.round((a.priceCents * days * 12) / 365);
    case 'block':
      return Math.round((a.priceCents * days) / (daysBetween(from, to) + 1));
    case 'once':
      return a.startsOn >= from && a.startsOn <= to ? a.priceCents : 0;
  }
}

// ─── Working out a block ─────────────────────────────────────────────────────

/** A business's required hours for a block, now and as its agreements would make them. */
export interface AgreementHoursRowDto {
  business: NamedRef;
  /** What's set now, if anything. */
  currentMinutes: number | null;
  /** From its active agreements at the shop over the block. */
  calculatedMinutes: number;
  agreements: number;
}

export interface AgreementHoursDto {
  block: NamedRef & { startsOn: string; endsOn: string };
  shop: NamedRef;
  rows: AgreementHoursRowDto[];
}

export const applyAgreementHoursSchema = z.object({
  /** Only these businesses; all that differ when left out. */
  businessIds: z.array(z.uuid()).max(500).optional(),
});

/** Rent a charge adds for a block's uplift: weekly, monthly and block rent, not one-off charges. */
export const upliftOn = (cents: number, frequency: AgreementFrequency, percent: number) =>
  frequency === 'once' || percent === 0 ? 0 : Math.round((cents * percent) / 100);

export const RENT_STATUSES = ['nothing', 'unpaid', 'part', 'paid'] as const;
export type RentStatus = (typeof RENT_STATUSES)[number];
export const RENT_STATUS_LABELS: Record<RentStatus, string> = {
  nothing: 'Nothing due',
  unpaid: 'Not paid',
  part: 'Part paid',
  paid: 'Paid',
};
export function rentStatus(dueCents: number, paidCents: number): RentStatus {
  if (dueCents <= 0) return 'nothing';
  if (paidCents >= dueCents) return 'paid';
  return paidCents > 0 ? 'part' : 'unpaid';
}

export interface RentRowDto {
  business: NamedRef;
  agreements: {
    id: string;
    type: string;
    space: string | null;
    frequency: AgreementFrequency;
    /** With the block's uplift. */
    dueCents: number;
    upliftCents: number;
  }[];
  /** What the agreements come to, with the uplift. */
  calculatedCents: number;
  /** A change made by hand, and why. */
  adjustmentCents: number;
  adjustmentNote: string | null;
  /** Calculated plus the adjustment, never below nothing. */
  dueCents: number;
  paidCents: number;
  paidOn: string | null;
  paymentNote: string | null;
  outstandingCents: number;
  status: RentStatus;
}

export interface RentDto {
  block: NamedRef & { startsOn: string; endsOn: string };
  shop: NamedRef;
  upliftPercent: number;
  rows: RentRowDto[];
  totalCents: number;
  paidCents: number;
  outstandingCents: number;
}

export const rentUpliftSchema = z.object({ percent: z.number().int().min(0).max(200) });
export type RentUpliftRequest = z.input<typeof rentUpliftSchema>;

const signedCents = z.number().int().min(-100_000_000).max(100_000_000);
export const rentRecordSchema = z
  .object({
    adjustmentCents: signedCents.default(0),
    adjustmentNote: optionalText(500),
    paidCents: z.number().int().min(0).max(100_000_000).default(0),
    paidOn: date.nullish().transform((v) => v ?? null),
    paymentNote: optionalText(500),
  })
  .refine((r) => r.adjustmentCents === 0 || r.adjustmentNote, {
    message: 'Say why the rent was changed',
    path: ['adjustmentNote'],
  })
  .refine((r) => r.paidCents === 0 || r.paidOn, {
    message: 'Add the date it was paid',
    path: ['paidOn'],
  });
export type RentRecordRequest = z.input<typeof rentRecordSchema>;

/** A business's rent this block, as it sees it. */
export interface MyRentDto {
  business: NamedRef;
  shop: NamedRef;
  block: NamedRef & { startsOn: string; endsOn: string };
  upliftPercent: number;
  dueCents: number;
  paidCents: number;
  outstandingCents: number;
  status: RentStatus;
}

// ─── Spaces at a shop, for a block ───────────────────────────────────────────

/** A space's place on the floor plan, in hundredths of a percent of the picture (0 to 10000). */
export interface SpaceBox {
  x: number;
  y: number;
  w: number;
  h: number;
}
const coord = z.number().int().min(0).max(10_000);
export const spaceBoxSchema = z.object({
  box: z
    .object({ x: coord, y: coord, w: coord.min(100), h: coord.min(100) })
    .refine((b) => b.x + b.w <= 10_000 && b.y + b.h <= 10_000, { message: 'Keep it inside the plan' })
    .nullable(),
});
export type SpaceBoxRequest = z.input<typeof spaceBoxSchema>;
export const floorPlanSchema = z.object({ attachmentId: z.uuid().nullable() });
export type FloorPlanRequest = z.input<typeof floorPlanSchema>;

export const SPACE_STATES = ['free', 'held', 'leaving', 'booked', 'out_of_use'] as const;
export type SpaceState = (typeof SPACE_STATES)[number];
export const SPACE_STATE_LABELS: Record<SpaceState, string> = {
  free: 'Free',
  held: 'Held',
  leaving: 'Leaving',
  booked: 'Booked',
  out_of_use: 'Out of use',
};

/**
 * A shop's spaces as they stand, and who comes and goes in a block: who's starting (bump-in), who's
 * finishing or leaving (bump-out), who asked to change, and who's waiting for a space.
 */
export interface SpaceBoardDto {
  shop: NamedRef;
  block: (NamedRef & { startsOn: string; endsOn: string; renewalDeadline: string | null }) | null;
  blocks: (NamedRef & { startsOn: string; endsOn: string })[];
  /** The shop's floor plan picture, if it has one. */
  plan: AttachmentDto | null;
  spaces: {
    id: string;
    label: string;
    /** Where it sits on the plan, if placed. */
    box: SpaceBox | null;
    kind: string | null;
    size: string | null;
    state: SpaceState;
    /** Who holds it today. */
    holder: { business: NamedRef; endsOn: string | null } | null;
    /** Who has it booked from a later date. */
    next: { business: NamedRef; startsOn: string } | null;
  }[];
  bumpIn: { business: NamedRef; type: string; space: string | null; startsOn: string; signed: boolean }[];
  bumpOut: { business: NamedRef; type: string; space: string | null; endsOn: string; leaving: boolean }[];
  changes: { business: NamedRef; type: string; space: string | null; note: string | null }[];
  waiting: {
    id: string;
    businessName: string;
    contactName: string;
    email: string;
    type: string | null;
    since: string;
  }[];
}

// ─── Renewals ────────────────────────────────────────────────────────────────

/** Staying for the next block, leaving at the end of this one, or wanting a change. No answer: staying. */
export const RENEWAL_DECISIONS = ['stay', 'leave', 'change'] as const;
export type RenewalDecision = (typeof RENEWAL_DECISIONS)[number];
export const RENEWAL_LABELS: Record<RenewalDecision, string> = {
  stay: 'Staying',
  leave: 'Leaving',
  change: 'Wants a change',
};

export const renewalSchema = z
  .object({
    decision: z.enum(RENEWAL_DECISIONS),
    note: optionalText(500),
  })
  .refine((r) => r.decision !== 'change' || !!r.note, {
    message: 'Say what you’d like to change',
    path: ['note'],
  });
export type RenewalRequest = z.input<typeof renewalSchema>;

/** One agreement's answer for the next block, if there is one. */
export interface RenewalAnswerDto {
  decision: RenewalDecision;
  note: string | null;
  decidedBy: NamedRef | null;
  decidedAt: string;
}

/** For a vendor: a shop's block whose renewal deadline is coming up, with their agreements there. */
export interface MyRenewalDto {
  block: NamedRef & { startsOn: string; endsOn: string };
  shop: NamedRef;
  deadline: string;
  agreements: { id: string; type: string; space: string | null; answer: RenewalAnswerDto | null }[];
}

/** For admins: every agreement running to the end of the block, and its answer. */
export interface RenewalsDto {
  block: NamedRef & { startsOn: string; endsOn: string };
  shop: NamedRef;
  deadline: string | null;
  rows: {
    agreementId: string;
    business: NamedRef;
    type: string;
    space: string | null;
    endsOn: string | null;
    answer: RenewalAnswerDto | null;
  }[];
}
