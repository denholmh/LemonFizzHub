import { colors } from '@lemonfizz/shared';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import Constants from 'expo-constants';
import { router } from 'expo-router';
import { useState } from 'react';
import { AccessibilityInfo, Linking, Pressable, ScrollView, StyleSheet, Text } from 'react-native';
import { Button, Card, Muted, TOUCH, ToggleRow } from '../../../components/ui';
import { api } from '../../../lib/api';
import {
  CALENDAR_TITLE,
  calendarSyncSupported,
  turnOffCalendarSync,
  turnOnCalendarSync,
} from '../../../lib/calendarSync';
import { confirm, notify } from '../../../lib/confirm';
import { useMe, useSession } from '../../../lib/session';
import { calendarSyncKey, useCalendarSyncOn } from '../../../lib/useCalendarSync';

function Row({ label, hint, onPress }: { label: string; hint?: string; onPress: () => void }) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityHint={hint}
      onPress={onPress}
      style={({ pressed }) => [s.row, pressed && { opacity: 0.6 }]}
    >
      <Text style={s.rowText}>{label}</Text>
      <Text importantForAccessibility="no" style={s.chevron}>
        ›
      </Text>
    </Pressable>
  );
}

export default function More() {
  const features = useQuery({ queryKey: ['features'], queryFn: api.features, staleTime: 600_000 });
  const me = useMe();
  const { signOut } = useSession();

  return (
    <ScrollView contentContainerStyle={{ padding: 16, gap: 16 }}>
      <Card>
        <Text style={{ fontSize: 20, fontWeight: '700', color: colors.ink }}>{me.name}</Text>
        <Muted>{me.email}</Muted>
        {me.phone ? <Muted>{me.phone}</Muted> : null}
        {me.businesses.length ? <Muted>{me.businesses.map((b) => b.name).join(', ')}</Muted> : null}
      </Card>

      <Card style={{ paddingVertical: 10, gap: 10 }}>
        <CalendarSyncRow />
        <ShiftRemindersRow />
        <EmailRow />
      </Card>

      <Card style={{ paddingVertical: 4 }}>
        {me.businesses.length ? (
          <Row
            label={me.businesses.length > 1 ? 'My businesses' : 'My business'}
            hint="Your people, hours and who's on which shift"
            onPress={() => router.push('/business')}
          />
        ) : null}
        {features.data?.fizz && me.businesses.length ? (
          <Row
            label="Ask Fizz"
            hint="Your shifts, hours and availability, in plain words"
            onPress={() => router.push('/fizz')}
          />
        ) : null}
        <Row label="Announcements" onPress={() => router.push('/announcements')} />
        <Row label="Knowledge Hub" onPress={() => router.push('/knowledge')} />
        <Row label="Forms" onPress={() => router.push('/forms')} />
        <Row label="Tasks" onPress={() => router.push('/tasks')} />
        <Row label="Vendor directory" onPress={() => router.push('/directory')} />
        <Row
          label="Notification settings"
          hint="Opens this app's settings on your phone"
          onPress={() => Linking.openSettings()}
        />
      </Card>

      <Button label="Sign out" variant="secondary" onPress={() => void signOut()} />
      <Muted>Version {Constants.expoConfig?.version ?? 'dev'}</Muted>
    </ScrollView>
  );
}

/** Keeps a calendar of the person's shifts on this phone. */
function CalendarSyncRow() {
  const queryClient = useQueryClient();
  const on = useCalendarSyncOn();
  const [busy, setBusy] = useState(false);
  const label = 'Add shifts to my calendar';

  if (!calendarSyncSupported) {
    return (
      <Text style={{ paddingVertical: 12, color: colors.muted }}>
        {label} works in the iPhone and Android app. On a computer, use "Add to my calendar" on My shifts in
        the web app.
      </Text>
    );
  }

  async function change(value: boolean) {
    setBusy(true);
    try {
      if (value) {
        const result = await turnOnCalendarSync();
        if (result === 'on') {
          queryClient.setQueryData(calendarSyncKey, true);
          AccessibilityInfo.announceForAccessibility(
            `Your shifts are being added to the ${CALENDAR_TITLE} calendar`,
          );
        } else if (result === 'blocked') {
          const open = await confirm(
            'Calendar access is off',
            'To add your shifts, allow Lemon Fizz Hub to use your calendars in Settings.',
            'Open Settings',
          );
          if (open) await Linking.openSettings();
        } else {
          notify('Shifts not added', 'Lemon Fizz Hub needs access to your calendars to add your shifts.');
        }
      } else {
        const ok = await confirm(
          'Remove your shifts from this phone?',
          `The ${CALENDAR_TITLE} calendar and the shifts in it are deleted from this phone. Your shifts in the app aren't affected.`,
          'Remove',
          { destructive: true },
        );
        if (!ok) return;
        await turnOffCalendarSync();
        queryClient.setQueryData(calendarSyncKey, false);
        AccessibilityInfo.announceForAccessibility('Shifts removed from your calendar');
      }
    } catch (err) {
      console.warn('Calendar sync change failed', err);
      notify('Something went wrong', 'Your calendar could not be changed. Please try again.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <ToggleRow
      label={label}
      hint={
        on.data
          ? `In the ${CALENDAR_TITLE} calendar. Roster changes follow automatically.`
          : `Keeps your shifts in a ${CALENDAR_TITLE} calendar on this phone.`
      }
      value={on.data === true}
      onChange={(v) => void change(v)}
      disabled={busy || on.isPending}
    />
  );
}

const s = StyleSheet.create({
  row: { minHeight: TOUCH, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  rowText: { fontSize: 17, color: colors.ink },
  chevron: { fontSize: 24, color: colors.muted },
});

/** A reminder the afternoon before each shift: on unless they turn it off. */
function ShiftRemindersRow() {
  const me = useMe();
  const { setUser } = useSession();
  // Changes at once; put back if it can't be saved.
  const [on, setOn] = useState(me.shiftReminders);
  const [busy, setBusy] = useState(false);

  async function change(next: boolean) {
    setOn(next);
    setBusy(true);
    try {
      setUser(await api.updateMe({ shiftReminders: next }));
      AccessibilityInfo.announceForAccessibility(next ? 'Shift reminders on' : 'Shift reminders off');
    } catch {
      setOn(!next);
      notify('Something went wrong', 'Your reminders could not be changed. Please try again.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <ToggleRow
      label="Shift reminders"
      hint="A notification from 5pm the day before each shift"
      value={on}
      disabled={busy}
      onChange={(next) => void change(next)}
    />
  );
}

/** Notifications by email as well as in the app. Off here means only when there's no app. */
function EmailRow() {
  const me = useMe();
  const { setUser } = useSession();
  const [on, setOn] = useState(me.emailNotifications === 'always');
  const [busy, setBusy] = useState(false);

  async function change(next: boolean) {
    setOn(next);
    setBusy(true);
    try {
      setUser(await api.updateMe({ emailNotifications: next ? 'always' : 'auto' }));
      AccessibilityInfo.announceForAccessibility(next ? 'Emails on' : 'Emails off');
    } catch {
      setOn(!next);
      notify('Something went wrong', 'Your email setting could not be changed. Please try again.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <ToggleRow
      label="Email me as well"
      hint={`Notifications also go to ${me.email}. Not chat messages.`}
      value={on}
      disabled={busy}
      onChange={(next) => void change(next)}
    />
  );
}
