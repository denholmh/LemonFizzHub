import { type ShiftDto, shiftPlace } from '@lemonfizz/shared';

/** What we put on the phone's calendar for one shift. */
export interface ShiftEvent {
  title: string;
  location: string;
  notes: string;
  startDate: Date;
  endDate: Date;
  timeZone: string;
}

/** An event already in the Lemon Fizz calendar on the phone. */
export interface ExistingEvent {
  id: string;
  title: string;
  location: string | null;
  notes: string | null;
  startDate: string | Date;
  endDate: string | Date;
}

export function shiftEvent(s: ShiftDto): ShiftEvent {
  return {
    title: `Shift at ${shiftPlace(s)}`,
    location: s.shop?.name ?? s.roster.name,
    notes: [
      s.assignee?.business ? `For ${s.assignee.business.name}` : null,
      s.notes,
      'Acknowledge it or ask for cover in the Lemon Fizz Hub app.',
    ]
      .filter(Boolean)
      .join('\n'),
    startDate: new Date(s.startsAt),
    endDate: new Date(s.endsAt),
    timeZone: s.timezone,
  };
}

/** Same shift, same details. Times compared to the minute, as calendars store them. */
const signature = (e: Pick<ExistingEvent, 'title' | 'location' | 'notes' | 'startDate' | 'endDate'>) =>
  [
    e.title,
    e.location ?? '',
    (e.notes ?? '').trim(),
    Math.floor(new Date(e.startDate).getTime() / 60_000),
    Math.floor(new Date(e.endDate).getTime() / 60_000),
  ].join('|');

/**
 * What to change so the calendar matches the shifts. The calendar is ours alone, so anything in
 * the window that isn't a current shift is removed, and a changed shift is replaced.
 */
export function planCalendarChanges(shifts: ShiftDto[], existing: ExistingEvent[]) {
  const wanted = new Map<string, ShiftEvent>();
  for (const s of shifts) {
    const event = shiftEvent(s);
    wanted.set(signature(event), event);
  }
  const remove: string[] = [];
  const kept = new Set<string>();
  for (const e of existing) {
    const key = signature(e);
    if (wanted.has(key) && !kept.has(key)) kept.add(key);
    else remove.push(e.id);
  }
  const create = [...wanted.entries()].filter(([key]) => !kept.has(key)).map(([, event]) => event);
  return { create, remove };
}
