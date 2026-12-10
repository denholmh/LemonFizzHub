import type { CoverStatus } from './domain';
import type { CoverRequestDto, ShiftDto } from './rostering';
import { dayLabel, shortTime, timeRangeLabel, utcToZoned } from './time';

/** Plain words for cover requests, shared by the web and phone apps. */

/** "Fri, 11 Dec, 1pm–5pm at Mount Barker" */
export const coverShiftWords = (s: ShiftDto) =>
  `${dayLabel(s.date)}, ${timeRangeLabel(s.start, s.end)} at ${s.shop?.name ?? s.roster.name}`;

/** "9am Fri, 11 Dec", in the shop's time zone. */
export function coverDeadlineWords(r: Pick<CoverRequestDto, 'deadline' | 'shift'>): string {
  const local = utcToZoned(r.deadline, r.shift.timezone);
  return `${shortTime(local.time)} ${dayLabel(local.date)}`;
}

export const COVER_STATUS_LABELS: Record<CoverStatus, string> = {
  pending: 'Waiting',
  escalated: 'With the admins',
  accepted: 'Done',
  declined: 'Declined',
  withdrawn: 'Withdrawn',
  resolved: 'Settled',
};

/** One sentence for a request, from the point of view of the person asking, the person asked or an admin. */
export function describeCover(r: CoverRequestDto, viewer: 'requester' | 'target' | 'admin'): string {
  const target = r.target?.name ?? 'someone';
  if (r.option === 'swap' && r.targetShift) {
    return viewer === 'target'
      ? `${r.requester.name} would like to swap: you'd take their ${coverShiftWords(r.shift)}, and they'd take your ${coverShiftWords(r.targetShift)}.`
      : viewer === 'requester'
        ? `Swap with ${target}: you'd take their ${coverShiftWords(r.targetShift)}.`
        : `${r.requester.name} asked ${target} to swap ${coverShiftWords(r.shift)} for ${coverShiftWords(r.targetShift)}.`;
  }
  if (r.option === 'replacement') {
    return viewer === 'target'
      ? `${r.requester.name} asked you to cover ${coverShiftWords(r.shift)}.`
      : viewer === 'requester'
        ? `Asked ${target} to cover it.`
        : `${r.requester.name} asked ${target} to cover ${coverShiftWords(r.shift)}.`;
  }
  if (r.option === 'paid') {
    const amount = r.offerCents ? moneyLabel(r.offerCents) : 'a fee';
    return viewer === 'requester'
      ? `Advertised for ${amount}.`
      : `${r.requester.name} will pay ${amount} for someone to take ${coverShiftWords(r.shift)}.`;
  }
  return viewer === 'requester'
    ? 'Asked Lemon Fizz to arrange cover.'
    : `${r.requester.name} needs cover for ${coverShiftWords(r.shift)}.`;
}

/** Where an open request stands, for the person who asked. */
export function coverProgressWords(r: CoverRequestDto): string {
  if (r.status === 'escalated') {
    return 'Past its deadline, so the admins have it. The shift is still yours until someone takes it.';
  }
  if (r.option === 'lfc')
    return "The Lemon Fizz admins have it. The shift is still yours until it's covered.";
  if (r.option === 'paid') {
    const offers = r.offers.filter((o) => o.status === 'offered').length;
    return offers
      ? `${offers} offer${offers === 1 ? '' : 's'} to take it: choose one. Open until ${coverDeadlineWords(r)}.`
      : `No offers yet. Open until ${coverDeadlineWords(r)}.`;
  }
  return `Waiting for an answer, until ${coverDeadlineWords(r)}.`;
}

/** "$45" or "$45.50" */
export const moneyLabel = (cents: number) => `$${cents % 100 === 0 ? cents / 100 : (cents / 100).toFixed(2)}`;
