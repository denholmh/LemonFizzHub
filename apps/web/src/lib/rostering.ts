import { ApiError } from '@lemonfizz/client';
import {
  addDays,
  DEFAULT_TIMEZONE,
  hasPermission,
  type MeDto,
  type Permission,
  type ShiftDto,
  startOfWeek,
  todayIn,
} from '@lemonfizz/shared';
import { useQuery } from '@tanstack/react-query';
import { api } from './api';

export const errorMessage = (err: unknown, fallback: string) =>
  err instanceof ApiError ? err.body.message || fallback : fallback;

/** Mirrors the API: no shop means "anywhere"; a null shop (e.g. a venue roster) needs all shops. */
export const can = (me: MeDto, permission: Permission, shopId?: string | null) =>
  hasPermission(me.permissions, me.isOwner, permission, shopId);

/** Today's date at Lemon Fizz (all shops are in one timezone for now). */
export const today = () => todayIn(DEFAULT_TIMEZONE);
export const thisWeek = () => startOfWeek(today());
export const weekEnd = (weekStart: string) => addDays(weekStart, 6);

// ─── Query keys and hooks ──────────────────────────────────────────────────

export const rosterKeys = {
  all: ['rosters'] as const,
  list: () => ['rosters', 'list'] as const,
  shifts: (rosterId: string, from: string) => ['rosters', 'shifts', rosterId, from] as const,
  candidates: (shiftId: string) => ['rosters', 'candidates', shiftId] as const,
  hours: (blockId: string) => ['rosters', 'hours', blockId] as const,
  blocks: (shopId?: string) => ['rosters', 'blocks', shopId ?? 'all'] as const,
  openingHours: (shopId: string) => ['rosters', 'opening-hours', shopId] as const,
  groups: () => ['rosters', 'groups'] as const,
  runs: (rosterId: string) => ['rosters', 'runs', rosterId] as const,
  drafting: (rosterId: string) => ['rosters', 'drafting', rosterId] as const,
  rules: (shopId: string) => ['rosters', 'rules', shopId] as const,
};

/** Open requests for me to check my availability. */
export const availabilityRequestKey = ['availability-requests', 'mine'] as const;

export const myShiftKeys = {
  all: ['my-shifts'] as const,
  list: (from: string, to: string) => ['my-shifts', 'list', from, to] as const,
  open: () => ['my-shifts', 'open'] as const,
  hours: () => ['my-shifts', 'hours'] as const,
  availability: () => ['my-shifts', 'availability'] as const,
};

export const useRosters = () => useQuery({ queryKey: rosterKeys.list(), queryFn: api.rosters.list });

/** What's switched on, such as the AI assistant. Rarely changes. */
export const useFeatures = () =>
  useQuery({ queryKey: ['features'], queryFn: api.features, staleTime: 10 * 60_000 });

export const useRosterShifts = (rosterId: string | undefined, from: string) =>
  useQuery({
    queryKey: rosterKeys.shifts(rosterId ?? '', from),
    queryFn: () => api.rosters.shifts(rosterId ?? '', from, weekEnd(from)),
    enabled: !!rosterId,
  });

export const useBlocks = (shopId: string | undefined) =>
  useQuery({
    queryKey: rosterKeys.blocks(shopId),
    queryFn: () => api.settings.blocks(shopId),
    enabled: !!shopId,
  });

export const useGroups = (enabled = true) =>
  useQuery({ queryKey: rosterKeys.groups(), queryFn: api.settings.groups, enabled });

// ─── Presentation ──────────────────────────────────────────────────────────

/** Groups shifts by date, keeping each day's shifts in start order. */
export function byDate(shifts: ShiftDto[]): Map<string, ShiftDto[]> {
  const out = new Map<string, ShiftDto[]>();
  for (const s of [...shifts].sort((a, b) => a.startsAt.localeCompare(b.startsAt))) {
    const list = out.get(s.date) ?? [];
    list.push(s);
    out.set(s.date, list);
  }
  return out;
}

export type ShiftState = 'open' | 'unfilled' | 'filled';
export const shiftState = (s: ShiftDto): ShiftState => (s.assignee ? 'filled' : s.open ? 'open' : 'unfilled');

/** 0–100, for progress bars. */
/** Rounded, but never 100 until it's all there: 191.5h of 192h is 99%. */
export const percent = (part: number, whole: number | null) =>
  whole && whole > 0 ? Math.min(part < whole ? 99 : 100, Math.round((part / whole) * 100)) : 0;
