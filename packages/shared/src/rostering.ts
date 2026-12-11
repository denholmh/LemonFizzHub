import { z } from 'zod';
import type {
  AssignmentSource,
  AvailabilityMode,
  CoverOfferStatus,
  CoverOption,
  CoverStatus,
  RosterKind,
  ShiftStatus,
} from './domain';
import { AVAILABILITY_MODES, COVER_OPTIONS, MAX_SHIFT_MINUTES, ROSTER_KINDS } from './domain';
import type { UserRef } from './dto';
import {
  addDays,
  DATE_RE,
  daysBetween,
  hoursLabel,
  minutesOf,
  shortTime,
  TIME_RE,
  timeOf,
  timeRangeLabel,
  WEEKDAY_NAMES,
  type Weekday,
} from './time';

// ─── Response shapes ─────────────────────────────────────────────────────────

export interface NamedRef {
  id: string;
  name: string;
}

export interface GroupDto {
  id: string;
  name: string;
  description: string | null;
  members: UserRef[];
}

export interface BlockDto {
  id: string;
  shopId: string;
  name: string;
  startsOn: string;
  endsOn: string;
  renewalDeadline: string | null;
}

export interface RosterAccessDto {
  id: string;
  groupId: string | null;
  businessId: string | null;
  /** Group or business name. */
  label: string;
  canClaim: boolean;
}

export interface RosterDto {
  id: string;
  name: string;
  kind: RosterKind;
  shop: NamedRef | null;
  venue: string | null;
  description: string | null;
  /** The zone shift times are shown in. */
  timezone: string;
  /** Who else can see and claim; admins only. */
  access?: RosterAccessDto[];
  /** The viewer can build and publish this roster. */
  canManage: boolean;
  /** The viewer can claim open shifts on this roster. */
  canClaim: boolean;
}

export interface OpeningDayDto {
  weekday: Weekday;
  opensAt: string;
  closesAt: string;
  staff: number;
}

export interface OpeningOverrideDto {
  id: string;
  date: string;
  closed: boolean;
  opensAt: string | null;
  closesAt: string | null;
  staff: number | null;
  note: string | null;
}

export interface OpeningHoursDto {
  shopId: string;
  timezone: string;
  /** Days the shop opens; a missing weekday is closed. */
  weekly: OpeningDayDto[];
  /** Upcoming one-off changes. */
  overrides: OpeningOverrideDto[];
}

export interface ShiftAssigneeDto {
  assignmentId: string;
  user: UserRef;
  business: NamedRef | null;
  /** Whose hours it counts towards; normally where it's worked. */
  creditedShop: NamedRef | null;
  creditNote: string | null;
  source: AssignmentSource;
  acknowledgedAt: string | null;
}

/** Something an admin should know about a shift's assignment. Not blocking. */
export interface ShiftWarning {
  /** Outside the person's availability, against one of their roster rules, or one of their preferences. */
  kind: 'unavailable' | 'outside_window' | 'rule' | 'preference';
  message: string;
}

/** Someone else on the same roster the same day. */
export interface CoworkerDto {
  user: UserRef;
  start: string;
  end: string;
}

/** "With Elise Moreau (1pm–4:30pm) and Bec Carmody (9:30am–1pm)", or null when on their own. */
export function coworkersWords(coworkers: CoworkerDto[] | undefined): string | null {
  if (!coworkers?.length) return null;
  const sorted = [...coworkers].sort((a, b) => a.start.localeCompare(b.start));
  const named = sorted.slice(0, 3).map((c) => `${c.user.name} (${timeRangeLabel(c.start, c.end)})`);
  const more = sorted.length - named.length;
  const list =
    more > 0
      ? `${named.join(', ')} and ${more} more`
      : named.length > 1
        ? `${named.slice(0, -1).join(', ')} and ${named.at(-1)}`
        : (named[0] ?? '');
  return `With ${list}`;
}

export interface ShiftDto {
  id: string;
  roster: NamedRef;
  shop: NamedRef | null;
  timezone: string;
  startsAt: string;
  endsAt: string;
  /** Local to the shift's time zone. */
  date: string;
  start: string;
  end: string;
  minutes: number;
  status: ShiftStatus;
  open: boolean;
  locked: boolean;
  notes: string | null;
  assignee: ShiftAssigneeDto | null;
  /** Admin views only. */
  warnings?: ShiftWarning[];
  /** My shifts only: who else is on that roster that day, for handovers. */
  coworkers?: CoworkerDto[];
}

export type AvailabilityFit = 'available' | 'outside_window' | 'unavailable';

/** An open shift the viewer could claim, with how it fits their availability. */
export interface OpenShiftDto extends ShiftDto {
  fit: AvailabilityFit;
  fitNote: string | null;
  /** They already hold a shift at an overlapping time, so claiming would fail. */
  clash: boolean;
  /** Limits the admins set for them that taking it would break ("shifts of 2h at most"), so they can't. */
  rules: string[];
}

/** Someone who could fill a shift, with what the builder needs to choose. */
export interface CandidateDto {
  user: UserRef;
  businesses: NamedRef[];
  /** Can see this roster (trades at the shop, or has access through a group or business). */
  hasAccess: boolean;
  fit: AvailabilityFit;
  /** Has never entered availability; treated as available. */
  availabilityMissing: boolean;
  fitNote: string | null;
  /** An overlapping shift they already hold, in any roster. */
  clash: { shiftId: string; roster: string; date: string; start: string; end: string } | null;
  /** Their personal rules this shift would break ("shifts of 2h at most"); needs Override allocations. */
  rules: string[];
  /** Their business's hours at this shop in the block covering the shift date, if there is one. */
  hours: { requiredMinutes: number | null; allocatedMinutes: number } | null;
}

export interface AvailabilityDayDto {
  weekday: Weekday;
  mode: AvailabilityMode;
  start: string | null;
  end: string | null;
}

export interface AvailabilityExceptionDto {
  id: string;
  date: string;
  mode: AvailabilityMode;
  start: string | null;
  end: string | null;
  note: string | null;
}

/** Someone asked to check their availability, and whether they have since. */
export interface AvailabilityRequestPersonDto {
  user: UserRef;
  businesses: NamedRef[];
  /** When they last saved their availability; null if never. */
  updatedAt: string | null;
  done: boolean;
}

/** A request to a shop's vendors to check their availability, with who has. */
export interface AvailabilityRequestDto {
  id: string;
  shop: NamedRef;
  dueOn: string;
  note: string | null;
  createdBy: UserRef | null;
  createdAt: string;
  done: number;
  total: number;
  /** Those still to check first. */
  people: AvailabilityRequestPersonDto[];
}

/** Before drafting: who at a shop has never entered availability, and the last request's progress. */
export interface AvailabilitySummaryDto {
  /** People in businesses that trade at the shop. */
  total: number;
  /** Never entered: the draft treats them as free any time. */
  neverEntered: AvailabilityRequestPersonDto[];
  lastRequest: { id: string; dueOn: string; createdAt: string; done: number; total: number } | null;
}

/** An open request for the signed-in person to check their availability. */
export interface MyAvailabilityRequestDto {
  id: string;
  shop: NamedRef;
  dueOn: string;
  note: string | null;
  askedBy: UserRef | null;
  createdAt: string;
}

export interface AvailabilityDto {
  userId: string;
  /** All seven days, Monday first. */
  weekly: AvailabilityDayDto[];
  exceptions: AvailabilityExceptionDto[];
  note: string | null;
  /** When it was last saved; null if never entered. */
  updatedAt: string | null;
}

export interface HoursRowDto {
  business: NamedRef;
  /** Null when no requirement has been entered for this block. */
  requiredMinutes: number | null;
  note: string | null;
  /** Published shifts still to come. */
  allocatedMinutes: number;
  /** Published shifts already worked. */
  completedMinutes: number;
  /** Shifts in unpublished drafts. */
  draftMinutes: number;
}

export interface HoursReportDto {
  block: BlockDto;
  shop: NamedRef;
  rows: HoursRowDto[];
}

/** A person's private calendar link for their published shifts. */
export interface CalendarFeedDto {
  /** https address, for "add by URL" in Google Calendar and Outlook. */
  url: string;
  /** The same address as webcal://, which opens the subscribe screen in Apple Calendar and Outlook. */
  webcalUrl: string;
  /** Opens Google Calendar's "add this calendar" screen. */
  googleUrl: string;
  createdAt: string;
  /** When a calendar app last fetched it. */
  lastFetchedAt: string | null;
}

export interface CalendarFeedStateDto {
  /** Null until they make one. */
  feed: CalendarFeedDto | null;
}

export interface MyHoursDto {
  business: NamedRef;
  shop: NamedRef;
  block: BlockDto;
  requiredMinutes: number | null;
  allocatedMinutes: number;
  completedMinutes: number;
}

/** A shop as the Locations screen shows it, closed ones included. */
export interface LocationDto {
  id: string;
  name: string;
  slug: string;
  address: string | null;
  timezone: string;
  active: boolean;
  /** Businesses currently trading there. */
  businessCount: number;
  /** Shifts not yet started (drafts and published). */
  upcomingShifts: number;
  /** Shifts ever rostered there; a location with none can be deleted outright. */
  totalShifts: number;
  createdAt: string;
}

/** Locations with history are closed rather than deleted. */
export interface RemoveLocationResultDto {
  outcome: 'deleted' | 'closed';
  /** Future draft shifts removed when closing. */
  draftsRemoved: number;
}

export interface PublishResultDto {
  published: number;
  notified: number;
}

export interface FillResultDto {
  created: number;
  skippedDates: string[];
}

// ─── Automatic rostering ─────────────────────────────────────────────────────

/** Why a business's share of a generated draft is what it is. */
export const RUN_FLAGS = ['low_demand', 'limited_availability', 'coverage_tradeoff', 'no_target'] as const;
export type RunFlag = (typeof RUN_FLAGS)[number];

export const RUN_FLAG_LABELS: Record<RunFlag, string> = {
  low_demand: 'Low demand',
  limited_availability: 'Limited availability',
  coverage_tradeoff: 'Coverage trade-off',
  no_target: 'No required hours',
};

export const RUN_FLAG_HINTS: Record<RunFlag, string> = {
  low_demand:
    "Fewer hours are needed than everyone's obligations add up to, so everyone gets proportionally less.",
  limited_availability: 'Its people offered fewer workable hours than its share.',
  coverage_tradeoff:
    "Its people could have done more, but covering the roster needed the hours elsewhere, or its share didn't divide into whole shifts.",
  no_target: 'No required hours are set for this block, so it was only used to cover what nobody else could.',
};

export interface RunBusinessDto {
  business: NamedRef;
  /** Required hours for the block the dates fall in; null if none are set. */
  requiredMinutes: number | null;
  /** Its fair share of the block once the demand ratio is applied. */
  blockTargetMinutes: number | null;
  /** Credited in the block before this draft: worked, published and kept shifts. */
  priorMinutes: number;
  /** Its share for these dates. */
  targetMinutes: number;
  assignedMinutes: number;
  /** The most it could have had, given its people's availability and other shifts. */
  capacityMinutes: number;
  flags: RunFlag[];
}

/** Time nobody could cover. */
export interface RunGapDto {
  date: string;
  start: string;
  end: string;
  missing: number;
}

/** optimal: the best possible draft. feasible: the best found in the time allowed. */
export type RunStatus = 'optimal' | 'feasible';

/** A draft made by the rostering engine, with how it went. */
export interface RunPreferenceDto {
  person: UserRef;
  date: string;
  start: string;
  end: string;
  /** "Would rather not work on Saturdays". */
  preference: string;
}

export interface RosterRunDto {
  id: string;
  rosterId: string;
  from: string;
  to: string;
  status: RunStatus;
  seconds: number;
  minShiftMinutes: number;
  maxShiftMinutes: number;
  /** Draft shifts made with someone on them. */
  filled: number;
  /** Empty draft shifts made where nobody could work. */
  empty: number;
  /** Unlocked drafts replaced. */
  replaced: number;
  /** Published and locked shifts left as they were. */
  kept: number;
  /**
   * Drafting dates again: of the people on the drafts replaced, how many are on the same day in
   * the new draft. The engine keeps the last draft where nothing needs to change.
   */
  sameAsBefore?: { shifts: number; of: number };
  /** Staffed minutes the opening hours need, and how many are covered now. */
  neededMinutes: number;
  coveredMinutes: number;
  /**
   * Hours the block needs ÷ hours businesses are required to do. Below 1, every share is that
   * much less than the requirement; above 1, every share includes that much extra.
   */
  demandRatio: number | null;
  gaps: RunGapDto[];
  businesses: RunBusinessDto[];
  /** Shifts in the draft that go against someone's preference, because nobody else could do them. */
  preferencesMissed?: RunPreferenceDto[];
  /** Stopped early by the admin: the best draft found by then. */
  stoppedEarly?: boolean;
  /** A plain-English summary by the AI assistant, once asked for. */
  explanation: string | null;
  createdBy: UserRef | null;
  createdAt: string;
}

/**
 * Where a draft being made in the background has got to: gathering who can work, waiting for
 * the engine (busy with other drafts), drafting, or saving.
 */
export type DraftPhase = 'preparing' | 'waiting' | 'drafting' | 'saving';

export interface DraftProgressDto {
  /** The run's id: the finished draft is saved under it. */
  id: string;
  rosterId: string;
  from: string;
  to: string;
  phase: DraftPhase;
  startedAt: string;
  startedBy: UserRef;
  /** Seconds the engine has been drafting, and the most it takes. */
  seconds: number;
  limitSeconds: number;
  /** Staffed minutes the opening hours need, once known. */
  neededMinutes: number | null;
  /** What the best draft so far leaves unfilled; null until there is one. */
  unfilledMinutes: number | null;
  /** Someone asked it to stop: it keeps the best draft so far, if there is one. */
  stopping: boolean;
  /** Drafting a whole block goes in parts of up to four weeks: which one this is, of how many. */
  part: number;
  parts: number;
  partFrom: string;
  partTo: string;
}

/** How a background draft is going, or how it ended. */
export type DraftStatusDto =
  | { state: 'running'; progress: DraftProgressDto }
  /** For a block drafted in parts, `runs` has each part's draft and `note` says if any were left. */
  | { state: 'done'; run: RosterRunDto; runs?: RosterRunDto[]; note?: string }
  | { state: 'cancelled' }
  | { state: 'failed'; error: string; message: string };

// ─── Roster rules ────────────────────────────────────────────────────────────

/**
 * Personal rules. The first seven are restrictions the rostering engine never breaks; the soft
 * ones are preferences it keeps when it can, after covering the shop and keeping shares fair.
 * Values: minutes for lengths and weekly hours, a count for shifts a week, days for rest, minutes
 * after midnight for times, and 1 (Monday) to 7 (Sunday) for days of the week.
 */
export const RULE_KINDS = [
  'max_shift',
  'min_shift',
  'max_shifts_per_week',
  'max_hours_per_week',
  'rest_days',
  'earliest_start',
  'latest_finish',
  'avoid_day',
  'prefer_day',
  'avoid_start_before',
  'avoid_finish_after',
  'prefer_hours_per_week',
] as const;
export type RuleKind = (typeof RULE_KINDS)[number];

/** Preferences: kept when possible, never at the cost of an uncovered shop. */
export const SOFT_RULE_KINDS: readonly RuleKind[] = [
  'avoid_day',
  'prefer_day',
  'avoid_start_before',
  'avoid_finish_after',
  'prefer_hours_per_week',
];
export const isSoftRule = (kind: RuleKind) => SOFT_RULE_KINDS.includes(kind);

export const RULE_KIND_LABELS: Record<RuleKind, string> = {
  max_shift: 'Longest shift',
  min_shift: 'Shortest shift',
  max_shifts_per_week: 'Most shifts a week',
  max_hours_per_week: 'Most hours a week',
  rest_days: 'Clear days between shifts',
  earliest_start: 'Earliest start',
  latest_finish: 'Latest finish',
  avoid_day: 'Rather not work on a day',
  prefer_day: 'Likes working on a day',
  avoid_start_before: 'Rather not start before',
  avoid_finish_after: 'Rather not finish after',
  prefer_hours_per_week: 'Hours they would like a week',
};

/** Allowed values per kind: [min, max, step]. */
export const RULE_LIMITS: Record<RuleKind, [number, number, number]> = {
  max_shift: [30, 720, 30],
  min_shift: [30, 720, 30],
  max_shifts_per_week: [0, 14, 1],
  max_hours_per_week: [0, 7 * 24 * 60, 30],
  rest_days: [1, 6, 1],
  earliest_start: [0, 23 * 60 + 45, 15],
  latest_finish: [15, 24 * 60, 15],
  avoid_day: [1, 7, 1],
  prefer_day: [1, 7, 1],
  avoid_start_before: [0, 23 * 60 + 45, 15],
  avoid_finish_after: [15, 24 * 60, 15],
  prefer_hours_per_week: [30, 7 * 24 * 60, 30],
};

/** "Shifts of 2h at most", "At least 1 clear day between shifts", "Starts 10am or later". */
export function describeRule(kind: RuleKind, value: number): string {
  const clock = (m: number) => (m >= 24 * 60 ? 'midnight' : shortTime(timeOf(m)));
  switch (kind) {
    case 'max_shift':
      return `Shifts of ${hoursLabel(value)} at most`;
    case 'min_shift':
      return `Shifts of ${hoursLabel(value)} or more`;
    case 'max_shifts_per_week':
      return value === 0 ? 'No shifts' : `${value} shift${value === 1 ? '' : 's'} a week at most`;
    case 'max_hours_per_week':
      return `${hoursLabel(value)} a week at most`;
    case 'rest_days':
      return `At least ${value} clear day${value === 1 ? '' : 's'} between shifts, at any shop`;
    case 'earliest_start':
      return `Starts ${clock(value)} or later`;
    case 'latest_finish':
      return `Finishes by ${clock(value)}`;
    case 'avoid_day':
      return `Would rather not work on ${dayName(value)}s`;
    case 'prefer_day':
      return `Likes working on ${dayName(value)}s`;
    case 'avoid_start_before':
      return `Would rather not start before ${clock(value)}`;
    case 'avoid_finish_after':
      return `Would rather not finish after ${clock(value)}`;
    case 'prefer_hours_per_week':
      return `Would like about ${hoursLabel(value)} a week`;
  }
}

const dayName = (weekday: number) => WEEKDAY_NAMES[weekday - 1] ?? 'that day';

/** A rule Claude read from an admin's description, for them to check before saving. */
export interface RuleSuggestionDto {
  rule: {
    kind: RuleKind;
    value: number;
    userId: string | null;
    businessId: string | null;
    shopId: string | null;
    reason: string | null;
  };
  /** "Maya Thompson", "Hills Honey Co (business)" or "Everyone". */
  who: string;
  /** A shop's name, or "Every shop". */
  where: string;
  description: string;
}

export interface RuleInterpretationDto {
  suggestions: RuleSuggestionDto[];
  /** Things to clear up, such as which days count as school days. */
  questions: string[];
  /** Parts that aren't one of the rule kinds yet, such as preferred shops. */
  notCovered: string[];
}

/** What's switched on for this installation. */
export interface FeaturesDto {
  /** The AI assistant: rules in plain English and draft explanations. Needs a Claude API key. */
  ai: boolean;
  /** Fizz, the assistant in the app. */
  fizz: boolean;
}

export interface RosterRuleDto {
  id: string;
  kind: RuleKind;
  value: number;
  /** Who it applies to: one person, everyone in a business, or (both null) everyone. */
  user: UserRef | null;
  business: NamedRef | null;
  /** Where: one shop, or (null) every shop. */
  shop: NamedRef | null;
  reason: string | null;
  updatedBy: UserRef | null;
  updatedAt: string;
  /** Set by the person themselves, on their availability: only they change it. */
  self: boolean;
}

/**
 * What someone says about themselves on their availability: firm limits the roster never goes
 * past, and the hours they'd like, which drafts aim for. Null for none.
 */
export interface MyLimitsDto {
  maxShiftMinutes: number | null;
  maxWeeklyMinutes: number | null;
  preferredWeeklyMinutes: number | null;
  /** Limits Lemon Fizz has set for them as well, in words: the strictest of each applies. */
  fromLemonFizz: string[];
}

const limitMinutes = (max: number) =>
  z
    .number()
    .int()
    .min(30)
    .max(max)
    .refine((n) => n % 30 === 0, { message: 'Use half hours' })
    .nullable();
export const myLimitsSchema = z
  .object({
    maxShiftMinutes: limitMinutes(12 * 60),
    maxWeeklyMinutes: limitMinutes(7 * 24 * 60),
    preferredWeeklyMinutes: limitMinutes(7 * 24 * 60),
  })
  .refine(
    (l) =>
      l.preferredWeeklyMinutes === null ||
      l.maxWeeklyMinutes === null ||
      l.preferredWeeklyMinutes <= l.maxWeeklyMinutes,
    { message: 'The hours you’d like can’t be more than your most', path: ['preferredWeeklyMinutes'] },
  );
export type MyLimitsRequest = z.input<typeof myLimitsSchema>;

// ─── Cover ───────────────────────────────────────────────────────────────────

/** Someone the vendor could hand a shift to, with how it fits them. */
export interface CoverCandidateDto {
  user: UserRef;
  businesses: NamedRef[];
  fit: AvailabilityFit;
  fitNote: string | null;
}

/** _Unable to work this shift_: a request and where it's got to. */
export interface CoverRequestDto {
  id: string;
  option: CoverOption;
  status: CoverStatus;
  /** The shift the vendor can't work, as it stands now. */
  shift: ShiftDto;
  requester: UserRef;
  /** Who's asked: the swap partner or the arranged replacement. */
  target: UserRef | null;
  /** For a swap: the shift offered in exchange. */
  targetShift: ShiftDto | null;
  note: string | null;
  /** Paid cover: what the vendor will pay, in cents. Settled between vendors. */
  offerCents: number | null;
  /** Paid cover: offers to take it. The vendor and admins see all; others see only their own. */
  offers: CoverOfferDto[];
  /** Unanswered by then, it goes to the admins. */
  deadline: string;
  createdAt: string;
  resolvedAt: string | null;
  resolvedBy: UserRef | null;
  /** What happened, in a few words. */
  resolution: string | null;
}

export interface CoverOfferDto {
  id: string;
  user: UserRef;
  note: string | null;
  status: CoverOfferStatus;
  createdAt: string;
}

export interface CoverListDto {
  /** Requests the viewer made. Open ones, and closed ones from the last month. */
  mine: CoverRequestDto[];
  /** Open requests waiting for the viewer's answer. */
  forMe: CoverRequestDto[];
  /** Open requests at shops where the viewer manages rosters. */
  toManage: CoverRequestDto[];
  /** Paid cover the viewer could take: they can work on the roster and are free then. */
  advertised: CoverRequestDto[];
}

// ─── Request schemas ─────────────────────────────────────────────────────────

const dateSchema = z.string().regex(DATE_RE, 'Use a date like 2026-12-14');
const timeSchema = z.string().regex(TIME_RE, 'Use a time like 09:30');
const optionalText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .nullish()
    .transform((v) => (v ? v : null));

export const dateRangeQuerySchema = z
  .object({ from: dateSchema, to: dateSchema })
  .refine((r) => r.to >= r.from, { message: 'The end date must be on or after the start date' })
  .refine((r) => daysBetween(r.from, r.to) <= 92, { message: 'Choose a range of three months or less' });
export type DateRangeQuery = z.infer<typeof dateRangeQuerySchema>;

export const groupSchema = z.object({
  name: z.string().trim().min(1).max(80),
  description: optionalText(500),
  memberIds: z.array(z.uuid()).max(1000).default([]),
});
export type GroupRequest = z.input<typeof groupSchema>;

export const createShopSchema = z.object({
  name: z.string().trim().min(1).max(80),
  address: optionalText(300),
  timezone: z.string().trim().min(1).max(64).default('Australia/Adelaide'),
});
export type CreateShopRequest = z.input<typeof createShopSchema>;

export const updateShopSchema = z.object({
  name: z.string().trim().min(1).max(80).optional(),
  address: optionalText(300).optional(),
  timezone: z.string().trim().min(1).max(64).optional(),
  /** true reopens a closed location. Closing goes through DELETE so its checks run. */
  active: z.literal(true).optional(),
});
export type UpdateShopRequest = z.input<typeof updateShopSchema>;

export const blockSchema = z
  .object({
    shopId: z.uuid(),
    name: z.string().trim().min(1).max(80),
    startsOn: dateSchema,
    endsOn: dateSchema,
    renewalDeadline: dateSchema.nullish().transform((v) => v ?? null),
  })
  .refine((b) => b.endsOn >= b.startsOn, { message: 'The block must end on or after it starts' });
export type BlockRequest = z.input<typeof blockSchema>;

export const rosterSchema = z
  .object({
    name: z.string().trim().min(1).max(80),
    kind: z.enum(ROSTER_KINDS).default('custom'),
    shopId: z
      .uuid()
      .nullish()
      .transform((v) => v ?? null),
    venue: optionalText(200),
    description: optionalText(500),
  })
  .refine((r) => r.kind !== 'shop' || r.shopId, { message: 'A shop roster needs a shop' });
export type RosterRequest = z.input<typeof rosterSchema>;

export const rosterAccessSchema = z.object({
  entries: z
    .array(
      z
        .object({
          groupId: z
            .uuid()
            .nullish()
            .transform((v) => v ?? null),
          businessId: z
            .uuid()
            .nullish()
            .transform((v) => v ?? null),
          canClaim: z.boolean().default(true),
        })
        .refine((e) => (e.groupId === null) !== (e.businessId === null), {
          message: 'Each entry needs a group or a business',
        }),
    )
    .max(500),
});
export type RosterAccessRequest = z.input<typeof rosterAccessSchema>;

const windowRefine = <T extends { start?: string | null; end?: string | null; mode?: AvailabilityMode }>(
  v: T,
) => v.mode !== 'between' || (!!v.start && !!v.end && minutesOf(v.end) > minutesOf(v.start));

export const openingHoursSchema = z.object({
  weekly: z
    .array(
      z
        .object({
          weekday: z.number().int().min(1).max(7),
          opensAt: timeSchema,
          closesAt: timeSchema,
          staff: z.number().int().min(1).max(20).default(1),
        })
        .refine((d) => d.closesAt > d.opensAt, { message: 'Closing time must be after opening time' }),
    )
    .max(7)
    .refine((days) => new Set(days.map((d) => d.weekday)).size === days.length, {
      message: 'Each weekday can appear once',
    }),
});
export type OpeningHoursRequest = z.input<typeof openingHoursSchema>;

export const openingOverrideSchema = z
  .object({
    date: dateSchema,
    closed: z.boolean().default(false),
    opensAt: timeSchema.nullish().transform((v) => v ?? null),
    closesAt: timeSchema.nullish().transform((v) => v ?? null),
    staff: z
      .number()
      .int()
      .min(1)
      .max(20)
      .nullish()
      .transform((v) => v ?? null),
    note: optionalText(200),
  })
  .refine((o) => o.closed || (o.opensAt && o.closesAt && o.closesAt > o.opensAt), {
    message: 'Give opening and closing times, or mark the day closed',
  });
export type OpeningOverrideRequest = z.input<typeof openingOverrideSchema>;

const shiftTimes = {
  date: dateSchema,
  start: timeSchema,
  end: timeSchema,
};
const shiftLengthOk = (s: { start?: string; end?: string }) =>
  !s.start ||
  !s.end ||
  (minutesOf(s.end) > minutesOf(s.start) && minutesOf(s.end) - minutesOf(s.start) <= MAX_SHIFT_MINUTES);
const SHIFT_LENGTH_MESSAGE = 'A shift must end after it starts, on the same day';

export const assignSchema = z.object({
  userId: z.uuid(),
  /** Whose obligation the shift meets; defaults to the person's business at that shop. */
  businessId: z
    .uuid()
    .nullish()
    .transform((v) => v ?? null),
  /** Assign despite an availability conflict (needs Override allocations). */
  override: z.boolean().default(false),
});
export type AssignRequest = z.input<typeof assignSchema>;

export const createShiftSchema = z
  .object({
    ...shiftTimes,
    /** Defaults to the roster's shop. */
    shopId: z.uuid().nullish(),
    notes: optionalText(500),
    open: z.boolean().default(false),
    assignee: assignSchema.nullish(),
  })
  .refine(shiftLengthOk, { message: SHIFT_LENGTH_MESSAGE });
export type CreateShiftRequest = z.input<typeof createShiftSchema>;

export const updateShiftSchema = z
  .object({
    date: dateSchema.optional(),
    start: timeSchema.optional(),
    end: timeSchema.optional(),
    shopId: z.uuid().nullish(),
    notes: optionalText(500).optional(),
    open: z.boolean().optional(),
    locked: z.boolean().optional(),
  })
  .refine(shiftLengthOk, { message: SHIFT_LENGTH_MESSAGE });
export type UpdateShiftRequest = z.input<typeof updateShiftSchema>;

export const publishSchema = dateRangeQuerySchema;

export const ruleSchema = z
  .object({
    kind: z.enum(RULE_KINDS),
    value: z.number().int(),
    userId: z
      .uuid()
      .nullish()
      .transform((v) => v ?? null),
    businessId: z
      .uuid()
      .nullish()
      .transform((v) => v ?? null),
    shopId: z
      .uuid()
      .nullish()
      .transform((v) => v ?? null),
    reason: optionalText(300),
  })
  .refine((r) => !(r.userId && r.businessId), {
    message: 'A rule is for one person, one business or everyone',
  })
  .refine(
    (r) => {
      const [min, max, step] = RULE_LIMITS[r.kind];
      return r.value >= min && r.value <= max && r.value % step === 0;
    },
    { message: "That value isn't allowed for this rule", path: ['value'] },
  );
export type RuleRequest = z.input<typeof ruleSchema>;

export const interpretRuleSchema = z.object({
  shopId: z.uuid(),
  text: z.string().trim().min(3, 'Describe the rule').max(1000),
});
export type InterpretRuleRequest = z.input<typeof interpretRuleSchema>;

export const coverRequestSchema = z
  .object({
    option: z.enum(COVER_OPTIONS),
    targetUserId: z
      .uuid()
      .nullish()
      .transform((v) => v ?? null),
    targetShiftId: z
      .uuid()
      .nullish()
      .transform((v) => v ?? null),
    note: optionalText(500),
    /** Paid cover: what the vendor will pay, in cents. */
    offerCents: z
      .number()
      .int()
      .min(100)
      .max(100_000)
      .nullish()
      .transform((v) => v ?? null),
  })
  .refine((r) => r.option !== 'paid' || r.offerCents, {
    message: "Say what you'll pay for the shift",
    path: ['offerCents'],
  })
  .refine((r) => r.option !== 'swap' || (r.targetUserId && r.targetShiftId), {
    message: 'Choose the shift to swap with',
    path: ['targetShiftId'],
  })
  .refine((r) => r.option !== 'replacement' || r.targetUserId, {
    message: 'Choose who is taking the shift',
    path: ['targetUserId'],
  });
export type CoverRequestBody = z.input<typeof coverRequestSchema>;

export const coverOfferSchema = z.object({ note: optionalText(300) });
export const chooseOfferSchema = z.object({ offerId: z.uuid() });

export const resolveCoverSchema = z.object({
  /** Who works the shift now; null to close the request and leave the shift as it is. */
  userId: z
    .uuid()
    .nullish()
    .transform((v) => v ?? null),
  note: optionalText(300),
});
export type ResolveCoverRequest = z.input<typeof resolveCoverSchema>;

/** Longest range the engine drafts in one go. */
export const GENERATE_MAX_DAYS = 28;

/** Asking a shop's vendors to check their availability by a date. */
export const availabilityRequestSchema = z.object({
  dueOn: dateSchema,
  note: z
    .string()
    .trim()
    .max(500)
    .nullish()
    .transform((v) => v || null),
});
export type AvailabilityRequestInput = z.input<typeof availabilityRequestSchema>;

export const generateSchema = z
  .object({
    from: dateSchema,
    to: dateSchema,
    minShiftMinutes: z.number().int().min(60).max(720).default(180),
    maxShiftMinutes: z.number().int().min(60).max(720).default(270),
  })
  .refine((r) => r.to >= r.from, { message: 'The end date must be on or after the start date' })
  .refine((r) => daysBetween(r.from, r.to) < GENERATE_MAX_DAYS, {
    message: `Draft up to ${GENERATE_MAX_DAYS / 7} weeks at a time`,
  })
  .refine((r) => r.minShiftMinutes <= r.maxShiftMinutes, {
    message: 'The shortest shift must be no longer than the longest',
  })
  .refine((r) => r.minShiftMinutes % 30 === 0 && r.maxShiftMinutes % 30 === 0, {
    message: 'Shift lengths go in half hours',
  });
export type GenerateRequest = z.input<typeof generateSchema>;

/** Drafting the rest of a block: from today (or its start) to its end, in parts of four weeks or less. */
export const generateBlockSchema = z
  .object({
    blockId: z.uuid(),
    minShiftMinutes: z.number().int().min(60).max(720).default(180),
    maxShiftMinutes: z.number().int().min(60).max(720).default(270),
  })
  .refine((r) => r.minShiftMinutes <= r.maxShiftMinutes, {
    message: 'The shortest shift must be no longer than the longest',
  })
  .refine((r) => r.minShiftMinutes % 30 === 0 && r.maxShiftMinutes % 30 === 0, {
    message: 'Shift lengths go in half hours',
  });
export type GenerateBlockRequest = z.input<typeof generateBlockSchema>;

/**
 * Splits days into as few parts as the engine allows, of even length: 30 days is two parts of
 * 15, not 28 and 2, so no part is left with too few days to share fairly.
 */
export function draftParts(from: string, to: string): { from: string; to: string }[] {
  if (to < from) return [];
  const days = daysBetween(from, to) + 1;
  const count = Math.ceil(days / GENERATE_MAX_DAYS);
  const size = Math.ceil(days / count);
  const parts: { from: string; to: string }[] = [];
  for (let start = from; start <= to; start = addDays(start, size)) {
    const end = addDays(start, size - 1);
    parts.push({ from: start, to: end < to ? end : to });
  }
  return parts;
}
export const fillSchema = dateRangeQuerySchema;

export const acknowledgeSchema = z.object({ shiftIds: z.array(z.uuid()).min(1).max(200) });

const availabilityWindow = {
  mode: z.enum(AVAILABILITY_MODES),
  start: timeSchema.nullish().transform((v) => v ?? null),
  end: timeSchema.nullish().transform((v) => v ?? null),
};
const WINDOW_MESSAGE = 'Give a start and end time, with the end after the start';

export const availabilitySchema = z.object({
  weekly: z
    .array(
      z
        .object({ weekday: z.number().int().min(1).max(7), ...availabilityWindow })
        .refine(windowRefine, { message: WINDOW_MESSAGE }),
    )
    .max(7)
    .refine((days) => new Set(days.map((d) => d.weekday)).size === days.length, {
      message: 'Each weekday can appear once',
    }),
  exceptions: z
    .array(
      z
        .object({ date: dateSchema, ...availabilityWindow, note: optionalText(200) })
        .refine(windowRefine, { message: WINDOW_MESSAGE }),
    )
    .max(366)
    .refine((ex) => new Set(ex.map((e) => e.date)).size === ex.length, {
      message: 'Each date can appear once',
    }),
  note: optionalText(500),
});
export type AvailabilityRequest = z.input<typeof availabilitySchema>;

export const creditSchema = z.object({
  /** Null puts it back to where the shift is worked. */
  creditedShopId: z.uuid().nullable(),
  note: z.string().trim().min(1, 'Say why the hours are credited elsewhere').max(300),
});
export type CreditRequest = z.input<typeof creditSchema>;

export const commitmentSchema = z.object({
  blockId: z.uuid(),
  businessId: z.uuid(),
  /** Hours, to the nearest quarter hour. */
  requiredHours: z.number().min(0).max(2000),
  note: optionalText(300),
});
export type CommitmentRequest = z.input<typeof commitmentSchema>;

/** Where a shift is, without repeating the shop when the roster is named after it. */
export const shiftPlace = (s: Pick<ShiftDto, 'roster' | 'shop'>): string =>
  s.shop && s.shop.name !== s.roster.name ? `${s.roster.name} · ${s.shop.name}` : s.roster.name;
