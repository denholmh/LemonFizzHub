import { colors } from '@lemonfizz/shared';
import { router } from 'expo-router';
import { Pressable, RefreshControl, ScrollView, Text, View } from 'react-native';
import { Card, Heading, Muted } from '../../../components/ui';
import { greeting, shortTime } from '../../../lib/format';
import { useConversations, useNotifications, useUnreadMessages } from '../../../lib/queries';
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

      <Card>
        <Text style={{ fontSize: 17, fontWeight: '700', color: colors.ink }}>
          {me.isAdmin ? "Today's roster" : 'Your next shift'}
        </Text>
        <Muted>Rostering is coming in the next release. Your shifts will show here.</Muted>
      </Card>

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
