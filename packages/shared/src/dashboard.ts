import type { NamedRef } from './rostering';

/** A shift with nobody on it yet, in the shop's own time. */
export interface UnfilledShiftDto {
  id: string;
  roster: NamedRef;
  shop: NamedRef | null;
  date: string;
  start: string;
  end: string;
}

export interface HoursShortDto {
  business: NamedRef;
  shop: NamedRef;
  block: NamedRef;
  requiredMinutes: number;
  /** Worked, rostered ahead and in drafts. */
  bookedMinutes: number;
  shortMinutes: number;
}

/** A business booked well past its required hours in a block where others are short. */
export interface HoursOverDto {
  business: NamedRef;
  shop: NamedRef;
  block: NamedRef;
  requiredMinutes: number;
  bookedMinutes: number;
  overMinutes: number;
}

/**
 * What needs an admin's attention, across the shops they can see. A section is null when the
 * admin has no permission for it, so the page can leave it out.
 */
export interface DashboardDto {
  /** Shops the admin looks after, to narrow the dashboard to one (forms and tasks aren't per shop). */
  shops: NamedRef[];
  cover: { open: number; overdue: number } | null;
  /** Shifts in the next fortnight with nobody on them. */
  unfilled: { count: number; shifts: UnfilledShiftDto[] } | null;
  /** People on published shifts in the next week who haven't confirmed them. */
  unconfirmed: { shifts: number; people: number } | null;
  /** Businesses whose booked hours in the current block fall short, most short first. */
  hoursShort: HoursShortDto[] | null;
  /** Uneven shares: businesses well past their hours in a block where others are short. */
  hoursOver: HoursOverDto[] | null;
  /** Agreements the business has been asked to sign and hasn't yet, oldest request first. */
  unsigned: { id: string; business: NamedRef; type: string; shop: NamedRef; requestedAt: string }[] | null;
  /** Blocks whose renewal deadline is coming up, with the answers so far. */
  renewals:
    | {
        shop: NamedRef;
        block: NamedRef;
        deadline: string;
        leaving: number;
        change: number;
        waiting: number;
      }[]
    | null;
  /** Spaces nobody holds today, per shop. */
  vacancies: { shop: NamedRef; spaces: string[] }[] | null;
  /** Insurance and other documents running out within a month, or run out. */
  documents:
    | { id: string; business: NamedRef; name: string; expiresOn: string; status: 'expiring' | 'expired' }[]
    | null;
  /** Announcements asking to be acknowledged that not everyone has, from the last month. */
  unacknowledged: { id: string; title: string; acknowledged: number; recipients: number }[] | null;
  /** Applications waiting for a decision, for admins who manage people. */
  applications: number | null;
  /** Rent still to pay in each shop's current block, for admins who see money. */
  rent: { shop: NamedRef; block: NamedRef; outstandingCents: number; businesses: number }[] | null;
  /** Open forms, the least answered first. */
  forms: { id: string; title: string; answered: number; expected: number; closesAt: string | null }[] | null;
  /** Tasks not everyone has finished, overdue first. */
  tasks:
    | {
        id: string;
        title: string;
        completed: number;
        assigned: number;
        dueAt: string | null;
        overdue: boolean;
      }[]
    | null;
}
