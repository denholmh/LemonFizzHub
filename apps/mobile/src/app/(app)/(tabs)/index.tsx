import { addDays, colors, hoursLabel, timeRangeLabel } from '@lemonfizz/shared';
import { useQuery } from '@tanstack/react-query';
import { router } from 'expo-router';
import { Pressable, RefreshControl, ScrollView, Text, View } from 'react-native';
import { Card, Heading, Muted } from '../../../components/ui';
import { api } from '../../../lib/api';
import { greeting, shortTime } from '../../../lib/format';
import { useConversations, useNotifications, useUnreadMessages } from '../../../lib/queries';
import {
  myShiftKeys,
  needsAcknowledging,
  relativeDay,
  rosterKeys,
  seesRosters,
  shiftPlace,
  today,
  useOpenShifts,
} from '../../../lib/rostering';
import { useMe } from '../../../lib/session';

export default function Home() {
  const me = useMe();
  const unread = useUnreadMessages();
  const conversations = useConversations();
  const notifications = useNotifications();
  const firstName = me.name.split(' ')[0];
  const refreshing = conversations.isRefetching || notifications.isRefetching;

  return (
    <ScrollView
      contentContainerStyle={{ padding: 16, gap: 16 }}
      refreshControl={
        <RefreshControl
          refreshing={refreshing}
          onRefresh={() => {
            conversations.refetch();
            notifications.refetch();
          }}
        />
      }
    >
      <View style={{ gap: 4 }}>
        <Heading>
          {greeting()}, {firstName}
        </Heading>
        <Muted>{me.shops.map((s) => s.name).join(' · ') || 'Lemon Fizz'}</Muted>
      </View>

      <ShiftsCard />

      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`Messages, ${unread} unread`}
        onPress={() => router.push('/messages')}
      >
        <Card>
          <Text style={{ fontSize: 17, fontWeight: '700', color: colors.ink }}>Messages</Text>
          <Muted>
            {unread === 0 ? "You're all caught up." : `${unread} unread message${unread === 1 ? '' : 's'}`}
          </Muted>
        </Card>
      </Pressable>

      <View style={{ gap: 8 }}>
        <Text accessibilityRole="header" style={{ fontSize: 17, fontWeight: '700', color: colors.ink }}>
          Updates
        </Text>
        {(notifications.data ?? []).length === 0 ? (
          <Muted>No updates yet.</Muted>
        ) : (
          notifications.data?.map((n) => (
            <Card key={n.id} style={{ opacity: n.readAt ? 0.7 : 1 }}>
              <Text style={{ fontSize: 16, fontWeight: '600', color: colors.ink }}>{n.title}</Text>
              <Text style={{ fontSize: 15, color: colors.ink }}>{n.body}</Text>
              <Muted>{shortTime(n.createdAt)}</Muted>
            </Card>
          ))
        )}
      </View>
    </ScrollView>
  );
}

const cardTitle = { fontSize: 17, fontWeight: '700', color: colors.ink } as const;

/** Vendors: their next shift and anything waiting. Admins: today's coverage. */
function ShiftsCard() {
  const me = useMe();
  const admin = seesRosters(me);
  const date = today();
  const mine = useQuery({
    queryKey: [...myShiftKeys.all, 'next'],
    queryFn: () => api.myShifts.list({ from: date, to: addDays(date, 28) }),
    enabled: !admin,
  });
  const open = useOpenShifts(!admin);
  const day = useQuery({
    queryKey: rosterKeys.day(date),
    queryFn: () => api.shifts.list({ from: date, to: date }),
    enabled: admin,
  });

  if (admin) {
    const list = day.data ?? [];
    const unfilled = list.filter((s) => !s.assignee).length;
    return (
      <Pressable
        accessibilityRole="button"
        accessibilityHint="Opens the roster"
        onPress={() => router.push('/shifts')}
      >
        <Card>
          <Text style={cardTitle}>On today</Text>
          {day.isPending ? (
            <Muted>Loading…</Muted>
          ) : list.length === 0 ? (
            <Muted>Nothing is rostered today.</Muted>
          ) : (
            <>
              <Text style={{ fontSize: 16, color: colors.ink }}>
                {list.length} shift{list.length === 1 ? '' : 's'} across {new Set(list.map(shiftPlace)).size}{' '}
                roster
                {new Set(list.map(shiftPlace)).size === 1 ? '' : 's'}
              </Text>
              <Text style={{ fontSize: 15, fontWeight: '600', color: unfilled ? colors.alert : colors.leaf }}>
                {unfilled ? `${unfilled} still to fill` : 'Every shift is filled'}
              </Text>
            </>
          )}
        </Card>
      </Pressable>
    );
  }

  const now = Date.now();
  const upcoming = (mine.data ?? []).filter((s) => new Date(s.endsAt).getTime() > now);
  const next = upcoming[0];
  const toAck = upcoming.filter((s) => needsAcknowledging(s, now)).length;
  const openCount = open.data?.length ?? 0;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityHint="Opens My shifts"
      onPress={() => router.push('/shifts')}
    >
      <Card>
        <Text style={cardTitle}>Your next shift</Text>
        {mine.isPending ? (
          <Muted>Loading…</Muted>
        ) : next ? (
          <>
            <Text style={{ fontSize: 20, fontWeight: '700', color: colors.ink }}>
              {relativeDay(next.date)}, {timeRangeLabel(next.start, next.end)}
            </Text>
            <Muted>
              {shiftPlace(next)} · {hoursLabel(next.minutes)}
            </Muted>
          </>
        ) : (
          <Muted>Nothing in the next four weeks.</Muted>
        )}
        {toAck || openCount ? (
          <Text style={{ fontSize: 15, fontWeight: '600', color: colors.leaf }}>
            {[
              toAck ? `${toAck} to acknowledge` : null,
              openCount ? `${openCount} open shift${openCount === 1 ? '' : 's'} to claim` : null,
            ]
              .filter(Boolean)
              .join(' · ')}
          </Text>
        ) : null}
      </Card>
    </Pressable>
  );
}
