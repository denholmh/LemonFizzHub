import { ApiError } from '@lemonfizz/client';
import {
  addDays,
  DEFAULT_TIMEZONE,
  hasPermission,
  longDayLabel,
  type MeDto,
  type Permission,
  type ShiftDto,
  shortTime,
  todayIn,
} from '@lemonfizz/shared';
import { useQuery } from '@tanstack/react-query';
import { api } from './api';

/** The query keys match the web app's, so realtime invalidation is the same everywhere. */
export const myShiftKeys = {
  all: ['my-shifts'] as const,
  list: (from: string, to: string) => ['my-shifts', 'list', from, to] as const,
  open: () => ['my-shifts', 'open'] as const,
  hours: () => ['my-shifts', 'hours'] as const,
  availability: () => ['my-shifts', 'availability'] as const,
};

export const rosterKeys = {
  all: ['rosters'] as const,
  list: () => ['rosters', 'list'] as const,
  day: (date: string) => ['rosters', 'day', date] as const,
  range: (from: string, to: string) => ['rosters', 'range', from, to] as const,
  candidates: (shiftId: string) => ['rosters', 'candidates', shiftId] as const,
};

/** Today's date at Lemon Fizz (all shops are in one timezone for now). */
export const today = () => todayIn(DEFAULT_TIMEZONE);

/** How far ahead "my shifts" looks; the API caps a range at 92 days. */
export const AHEAD_DAYS = 76;

export const errorMessage = (err: unknown, fallback: string) =>
  err instanceof ApiError ? err.body.message || fallback : fallback;

/** The viewer holds a permission, at a shop or (with no shop) anywhere. */
export const can = (me: MeDto, permission: Permission, shopId?: string | null) =>
  hasPermission(me.permissions, me.isOwner, permission, shopId);

/** Admins who can see rosters get the roster view; everyone else gets their own shifts. */
export const seesRosters = (me: MeDto) =>
  me.isAdmin && hasPermission(me.permissions, me.isOwner, 'roster.view');

export const useAvailability = () =>
  useQuery({ queryKey: myShiftKeys.availability(), queryFn: api.availability.mine });

export const useOpenShifts = (enabled = true) =>
  useQuery({ queryKey: myShiftKeys.open(), queryFn: api.myShifts.open, enabled });

/** Groups shifts by date, keeping each day's shifts in start order. */
export function byDate<T extends ShiftDto>(shifts: T[]): [string, T[]][] {
  const out = new Map<string, T[]>();
  for (const s of [...shifts].sort((a, b) => a.startsAt.localeCompare(b.startsAt))) {
    const list = out.get(s.date) ?? [];
    list.push(s);
    out.set(s.date, list);
  }
  return [...out.entries()];
}

/** "Today", "Tomorrow" or "Saturday 14 December". */
export function relativeDay(date: string): string {
  const now = today();
  if (date === now) return 'Today';
  if (date === addDays(now, 1)) return 'Tomorrow';
  return longDayLabel(date);
}

/** Where a shift is, without repeating the shop when the roster is named after it. */
export function shiftPlace(s: ShiftDto): string {
  return s.shop && s.shop.name !== s.roster.name ? `${s.roster.name} · ${s.shop.name}` : s.roster.name;
}

export const percent = (part: number, whole: number | null) =>
  whole && whole > 0 ? Math.min(100, Math.round((part / whole) * 100)) : 0;

export const needsAcknowledging = (s: ShiftDto, now = Date.now()) =>
  !s.assignee?.acknowledgedAt && new Date(s.endsAt).getTime() > now;

// ─── Times chosen with steppers ─────────────────────────────────────────────

/** Steppers move times in half hours. */
export const STEP = 30;
/** The latest time a stepper reaches (11:30pm). */
export const LAST_MINUTE = 23 * 60 + 30;
export const stepLater = (m: number) => Math.min(LAST_MINUTE, Math.floor(m / STEP) * STEP + STEP);
export const stepEarlier = (m: number) => Math.max(0, Math.ceil(m / STEP) * STEP - STEP);
/** "9:30 am", read naturally by screen readers. */
export const spokenTime = (time: string) => shortTime(time).replace(/(am|pm)$/, ' $1');
