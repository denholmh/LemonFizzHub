import { addDays, DEFAULT_TIMEZONE, zonedToUtc } from '@lemonfizz/shared';
import { useQuery } from '@tanstack/react-query';
import { useEffect } from 'react';
import { AppState } from 'react-native';
import { api } from './api';
import { calendarSyncSupported, isCalendarSyncOn, syncShifts } from './calendarSync';
import { AHEAD_DAYS, myShiftKeys, today } from './rostering';

export const calendarSyncKey = ['calendar-sync'] as const;

/** Whether "Add shifts to my calendar" is on for this phone. */
export const useCalendarSyncOn = () =>
  useQuery({
    queryKey: calendarSyncKey,
    queryFn: isCalendarSyncOn,
    enabled: calendarSyncSupported,
    staleTime: Number.POSITIVE_INFINITY,
  });

/**
 * While it's on, keeps the phone's calendar in step with the person's shifts: after every
 * refresh of the list (roster changes arrive in real time) and whenever the app is reopened.
 */
export function useCalendarSync() {
  const on = useCalendarSyncOn().data === true;
  // The same list the Shifts tab shows, so they share one request.
  const from = today();
  const to = addDays(from, AHEAD_DAYS);
  const shifts = useQuery({
    queryKey: myShiftKeys.list(from, to),
    queryFn: () => api.myShifts.list({ from, to }),
    enabled: on,
  });
  const { data, dataUpdatedAt, refetch } = shifts;

  // dataUpdatedAt changes on every fetch, so an unchanged list still puts back a shift
  // someone deleted from the calendar by hand.
  useEffect(() => {
    if (!on || !data || !dataUpdatedAt) return;
    const start = zonedToUtc(from, '00:00', DEFAULT_TIMEZONE);
    const end = zonedToUtc(addDays(to, 1), '00:00', DEFAULT_TIMEZONE);
    syncShifts(data, start, end).catch((err) => console.warn('Calendar sync failed', err));
  }, [on, data, dataUpdatedAt, from, to]);

  useEffect(() => {
    if (!on) return;
    const sub = AppState.addEventListener('change', (state) => {
      if (state === 'active') void refetch();
    });
    return () => sub.remove();
  }, [on, refetch]);
}
