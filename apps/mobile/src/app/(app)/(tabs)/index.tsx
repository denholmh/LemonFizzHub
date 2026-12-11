import {
  addDays,
  awaitingSignature,
  buildTodo,
  colors,
  hoursLabel,
  type TodoKind,
  timeRangeLabel,
} from '@lemonfizz/shared';
import { useQuery } from '@tanstack/react-query';
import { type Href, router } from 'expo-router';
import { Pressable, RefreshControl, ScrollView, Text, View } from 'react-native';
import { Card, Heading, Muted } from '../../../components/ui';
import { api } from '../../../lib/api';
import { greeting, shortTime } from '../../../lib/format';
import {
  useAnnouncements,
  useConversations,
  useMyForms,
  useMyTasks,
  useNotifications,
  useUnreadMessages,
} from '../../../lib/queries';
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

      <AnnouncementsCard />

      <TodoCard />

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

/** New announcements, and any waiting to be acknowledged. Hidden when there's nothing new. */
function AnnouncementsCard() {
  const list = useAnnouncements();
  const unread = (list.data ?? []).filter((a) => !a.readAt);
  const toAck = (list.data ?? []).filter((a) => a.requiresAck && !a.acknowledgedAt);
  if (unread.length === 0 && toAck.length === 0) return null;
  const first = toAck[0] ?? unread[0];
  const summary = [
    unread.length ? `${unread.length} new` : null,
    toAck.length ? `${toAck.length} to acknowledge` : null,
  ]
    .filter(Boolean)
    .join(' · ');
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`Announcements, ${summary}`}
      accessibilityHint="Opens your announcements"
      onPress={() => router.push('/announcements')}
    >
      <Card style={{ borderLeftWidth: 5, borderLeftColor: colors.zest }}>
        <Text style={cardTitle}>Announcements</Text>
        <Muted>{summary}</Muted>
        {first ? (
          <Text style={{ fontSize: 16, fontWeight: '600', color: colors.ink }}>{first.title}</Text>
        ) : null}
      </Card>
    </Pressable>
  );
}

const TODO_ROUTES: Record<TodoKind, (id: string | null) => Href> = {
  shifts: () => '/shifts',
  cover: () => '/shifts',
  availability: () => '/availability',
  renewal: () => '/business',
  sign: () => '/business',
  document: () => '/business',
  form: (id) => `/forms/${id}`,
  task: () => '/tasks',
  announcement: () => '/announcements',
};

/** Everything waiting on the person, most pressing first. Hidden when there's nothing. */
function TodoCard() {
  const me = useMe();
  const isVendor = me.businesses.length > 0;
  const shifts = useQuery({
    queryKey: [...myShiftKeys.all, 'next'],
    queryFn: () => api.myShifts.list(),
    enabled: isVendor,
  });
  const cover = useQuery({ queryKey: ['cover'], queryFn: api.cover.list });
  const availability = useQuery({
    queryKey: ['availability-requests', 'mine'],
    queryFn: api.availabilityRequests.mine,
    enabled: isVendor,
  });
  const renewals = useQuery({
    queryKey: ['agreements', 'renewals', 'mine'],
    queryFn: api.agreements.myRenewals,
    enabled: isVendor,
  });
  const businesses = useQuery({
    queryKey: ['my-businesses'],
    queryFn: api.myBusinesses,
    enabled: isVendor,
  });
  const items = buildTodo({
    availability: availability.data,
    renewals: renewals.data,
    toSign: awaitingSignature(businesses.data?.flatMap((b) => b.agreements) ?? []),
    documents: businesses.data?.flatMap((b) => b.documents),
    shifts: shifts.data,
    cover: cover.data,
    forms: useMyForms().data,
    tasks: useMyTasks().data,
    announcements: useAnnouncements().data,
  });
  if (items.length === 0) return null;
  return (
    <Card style={{ gap: 4, borderLeftWidth: 5, borderLeftColor: colors.leaf }}>
      <Text accessibilityRole="header" style={cardTitle}>
        Things to do
      </Text>
      <Muted>{items.length === 1 ? '1 thing' : `${items.length} things`}</Muted>
      {items.slice(0, 6).map((item) => (
        <Pressable
          key={item.key}
          accessibilityRole="button"
          accessibilityLabel={`${item.title}. ${item.detail}${item.dueAt && item.kind !== 'shifts' ? `. Due ${shortTime(item.dueAt)}` : ''}${item.urgent ? '. Soon' : ''}`}
          onPress={() => router.push(TODO_ROUTES[item.kind](item.id))}
          style={({ pressed }) => [
            {
              minHeight: 56,
              justifyContent: 'center',
              paddingVertical: 8,
              borderTopWidth: 1,
              borderTopColor: '#F0E9D2',
            },
            pressed && { opacity: 0.6 },
          ]}
        >
          <Text style={{ fontSize: 16, fontWeight: '600', color: colors.ink }}>{item.title}</Text>
          <Text style={{ fontSize: 14, color: item.urgent ? colors.alert : colors.muted }}>
            {item.detail}
            {item.dueAt && item.kind !== 'shifts' ? ` · due ${shortTime(item.dueAt)}` : ''}
          </Text>
        </Pressable>
      ))}
    </Card>
  );
}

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
