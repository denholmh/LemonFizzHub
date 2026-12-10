import { colors, type ShiftDto } from '@lemonfizz/shared';
import * as Calendar from 'expo-calendar';
import { Platform } from 'react-native';
import { planCalendarChanges } from './calendarEvents';
import { secureStorage } from './secureStorage';

/**
 * Keeps a "Lemon Fizz shifts" calendar on the phone matching the person's published shifts.
 * The calendar belongs to the app: shifts are added, changed and removed in it, and nothing
 * else on the phone is touched.
 */

export const CALENDAR_TITLE = 'Lemon Fizz shifts';
const CALENDAR_ID_KEY = 'lf.calendar.id';
const ENABLED_KEY = 'lf.calendar.enabled';

export const calendarSyncSupported = true;

export type TurnOnResult = 'on' | 'denied' | 'blocked';

export async function isCalendarSyncOn(): Promise<boolean> {
  return (await secureStorage.get(ENABLED_KEY)) === '1';
}

/** Asks for calendar access and makes (or finds) the app's calendar. */
export async function turnOnCalendarSync(): Promise<TurnOnResult> {
  // Full access: write-only access on iOS can't make a calendar of our own.
  const permission = await Calendar.requestCalendarPermissions();
  if (!permission.granted) return permission.canAskAgain ? 'denied' : 'blocked';
  await ownCalendar();
  await secureStorage.set(ENABLED_KEY, '1');
  return 'on';
}

/** Stops syncing and removes the app's calendar and its shifts from the phone. */
export async function turnOffCalendarSync(): Promise<void> {
  await secureStorage.remove(ENABLED_KEY);
  const id = await secureStorage.get(CALENDAR_ID_KEY);
  await secureStorage.remove(CALENDAR_ID_KEY);
  const permission = await Calendar.getCalendarPermissions();
  if (!permission.granted) return;
  const calendars = await Calendar.getCalendars(Calendar.EntityTypes.EVENT);
  for (const c of calendars) {
    if (c.id === id || (c.title === CALENDAR_TITLE && c.allowsModifications)) await c.delete();
  }
}

let running: Promise<void> = Promise.resolve();

/**
 * Makes the calendar match `shifts` between `from` and `to`. Earlier events are left as a
 * record. Runs one at a time, so overlapping refreshes can't add a shift twice.
 */
export function syncShifts(shifts: ShiftDto[], from: Date, to: Date): Promise<void> {
  const next = running.then(async () => {
    if (!(await isCalendarSyncOn())) return;
    const permission = await Calendar.getCalendarPermissions();
    if (!permission.granted) return;
    const calendar = await ownCalendar();
    const existing = await calendar.listEvents(from, to);
    const { create, remove } = planCalendarChanges(shifts, existing);
    for (const id of remove) {
      const event = existing.find((e) => e.id === id);
      await event?.delete();
    }
    for (const event of create) await calendar.createEvent(event);
  });
  running = next.catch(() => undefined);
  return next;
}

async function ownCalendar(): Promise<Calendar.ExpoCalendar> {
  const saved = await secureStorage.get(CALENDAR_ID_KEY);
  const calendars = await Calendar.getCalendars(Calendar.EntityTypes.EVENT);
  const found =
    calendars.find((c) => c.id === saved) ??
    // After a reinstall: pick the earlier one up rather than making a second.
    calendars.find((c) => c.title === CALENDAR_TITLE && c.allowsModifications);
  const calendar = found ?? (await Calendar.createCalendar(newCalendarDetails()));
  if (calendar.id !== saved) await secureStorage.set(CALENDAR_ID_KEY, calendar.id);
  return calendar;
}

function newCalendarDetails(): NonNullable<Parameters<typeof Calendar.createCalendar>[0]> {
  const common = { title: CALENDAR_TITLE, color: colors.leaf, entityType: Calendar.EntityTypes.EVENT };
  if (Platform.OS === 'ios') {
    // Alongside the person's own calendars (usually iCloud), so it shows on their other devices.
    const fallback = Calendar.getSourcesSync().find((s) => s.type === Calendar.SourceType.LOCAL);
    let source = fallback;
    try {
      source = Calendar.getDefaultCalendarSync().source ?? fallback;
    } catch {
      // No default calendar: use the phone's local one.
    }
    if (!source) throw new Error('No calendar account on this phone');
    return { ...common, sourceId: source.id, source };
  }
  // Android: a calendar kept on this phone only.
  return {
    ...common,
    name: 'lemonfizz-shifts',
    source: { isLocalAccount: true, name: 'Lemon Fizz Hub', type: 'LOCAL' },
    ownerAccount: 'Lemon Fizz Hub',
    accessLevel: Calendar.CalendarAccessLevel.OWNER,
  };
}
