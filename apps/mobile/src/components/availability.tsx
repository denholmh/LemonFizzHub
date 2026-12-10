import {
  type AvailabilityDto,
  type AvailabilityMode,
  type AvailabilityRequest,
  minutesOf,
  shortTime,
  timeOf,
  timeRangeLabel,
  WEEKDAYS,
  type Weekday,
} from '@lemonfizz/shared';
import { View } from 'react-native';
import { today } from '../lib/rostering';
import { Stepper } from './ui';

export type Window = { mode: AvailabilityMode; start: string; end: string };
export type DateWindow = Window & { date: string; note: string };
export type WeeklyDraft = Record<Weekday, Window>;

const STEP = 30;
const LAST = 23 * 60 + 30;

export function toWeekly(a: AvailabilityDto): WeeklyDraft {
  return Object.fromEntries(
    WEEKDAYS.map((d) => {
      const w = a.weekly.find((x) => x.weekday === d);
      return [d, { mode: w?.mode ?? 'any', start: w?.start ?? '09:00', end: w?.end ?? '13:00' }];
    }),
  ) as WeeklyDraft;
}

export function toDates(a: AvailabilityDto): DateWindow[] {
  return a.exceptions
    .filter((x) => x.date >= today())
    .map((x) => ({
      date: x.date,
      mode: x.mode,
      start: x.start ?? '09:00',
      end: x.end ?? '13:00',
      note: x.note ?? '',
    }));
}

/** The whole availability as the API saves it: "Any time" weekdays aren't stored. */
export function toRequest(weekly: WeeklyDraft, dates: DateWindow[], note: string): AvailabilityRequest {
  return {
    weekly: WEEKDAYS.filter((d) => weekly[d].mode !== 'any').map((d) => ({
      weekday: d,
      mode: weekly[d].mode,
      start: weekly[d].mode === 'between' ? weekly[d].start : null,
      end: weekly[d].mode === 'between' ? weekly[d].end : null,
    })),
    exceptions: [...dates]
      .sort((a, b) => a.date.localeCompare(b.date))
      .map((x) => ({
        date: x.date,
        mode: x.mode,
        start: x.mode === 'between' ? x.start : null,
        end: x.mode === 'between' ? x.end : null,
        note: x.note.trim() || null,
      })),
    note: note.trim() || null,
  };
}

export function describe(w: Window): string {
  return w.mode === 'any'
    ? 'Any time'
    : w.mode === 'none'
      ? 'Not available'
      : `Between ${timeRangeLabel(w.start, w.end)}`;
}

/** Spoken times read better as "9:00 am" than "9am–1pm". */
const spoken = (time: string) => shortTime(time).replace(/(am|pm)$/, ' $1');

const later = (m: number) => Math.min(LAST, Math.floor(m / STEP) * STEP + STEP);
const earlier = (m: number) => Math.max(0, Math.ceil(m / STEP) * STEP - STEP);

/** From and until, half an hour at a time. The end always stays after the start. */
export function TimeWindow({ window: w, onChange }: { window: Window; onChange: (w: Window) => void }) {
  const start = minutesOf(w.start);
  const end = minutesOf(w.end);
  return (
    <View style={{ gap: 12 }}>
      <Stepper
        label="From"
        valueLabel={spoken(w.start)}
        canDecrement={start > 0}
        canIncrement={start < LAST - STEP}
        onDecrement={() => onChange({ ...w, start: timeOf(earlier(start)) })}
        onIncrement={() => {
          const next = later(start);
          onChange({
            ...w,
            start: timeOf(next),
            end: end <= next ? timeOf(Math.min(LAST, next + STEP)) : w.end,
          });
        }}
      />
      <Stepper
        label="Until"
        valueLabel={spoken(w.end)}
        canDecrement={end > start + STEP}
        canIncrement={end < LAST}
        onDecrement={() => onChange({ ...w, end: timeOf(Math.max(start + STEP, earlier(end))) })}
        onIncrement={() => onChange({ ...w, end: timeOf(later(end)) })}
      />
    </View>
  );
}
