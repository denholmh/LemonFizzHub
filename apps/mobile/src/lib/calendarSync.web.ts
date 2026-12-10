import type { ShiftDto } from '@lemonfizz/shared';

/**
 * The web preview of the phone app can't reach a calendar. People on a computer use the
 * calendar link in the web app instead.
 */
export const CALENDAR_TITLE = 'Lemon Fizz shifts';
export const calendarSyncSupported = false;
export type TurnOnResult = 'on' | 'denied' | 'blocked';
export const isCalendarSyncOn = async () => false;
export const turnOnCalendarSync = async (): Promise<TurnOnResult> => 'denied';
export const turnOffCalendarSync = async () => undefined;
export const syncShifts = async (_shifts: ShiftDto[], _from: Date, _to: Date) => undefined;
