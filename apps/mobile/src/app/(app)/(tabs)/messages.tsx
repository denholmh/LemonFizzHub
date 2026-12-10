import { colors, messagePreview } from '@lemonfizz/shared';
import { router } from 'expo-router';
import { FlatList, Pressable, RefreshControl, StyleSheet, Text, View } from 'react-native';
import { Avatar, Badge, EmptyState, Loading, TOUCH } from '../../../components/ui';
import { initials, shortTime } from '../../../lib/format';
import { KIND_LABEL, useConversations } from '../../../lib/queries';

export default function Messages() {
  const conversations = useConversations();
  if (conversations.isPending) return <Loading />;

  return (
    <FlatList
      data={conversations.data ?? []}
      keyExtractor={(c) => c.id}
      refreshControl={
        <RefreshControl
          refreshing={conversations.isRefetching}
          onRefresh={() => {
            void conversations.refetch();
          }}
        />
      }
      ListEmptyComponent={<EmptyState title="No conversations yet" />}
      ItemSeparatorComponent={() => <View style={s.separator} />}
      renderItem={({ item: c }) => {
        const preview = c.lastMessage
          ? `${c.kind === 'direct' ? '' : `${c.lastMessage.sender.name.split(' ')[0]}: `}${messagePreview(c.lastMessage)}`
          : 'No messages yet';
        const a11y = [
          c.title,
          KIND_LABEL[c.kind],
          c.unreadCount ? `${c.unreadCount} unread` : null,
          c.lastMessage ? `Last message ${preview}, ${shortTime(c.lastMessage.createdAt)}` : null,
        ]
          .filter(Boolean)
          .join('. ');
        return (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={a11y}
            onPress={() => router.push(`/chat/${c.id}`)}
            style={({ pressed }) => [s.row, pressed && { backgroundColor: '#F4EDD3' }]}
          >
            <Avatar label={initials(c.title)} />
            <View style={{ flex: 1, gap: 2 }}>
              <View style={s.titleRow}>
                <Text numberOfLines={1} style={[s.title, c.unreadCount > 0 && { fontWeight: '800' }]}>
                  {c.title}
                </Text>
                {c.lastMessage ? <Text style={s.time}>{shortTime(c.lastMessage.createdAt)}</Text> : null}
              </View>
              <View style={s.titleRow}>
                <Text numberOfLines={1} style={s.preview}>
                  {preview}
                </Text>
                <Badge count={c.unreadCount} />
              </View>
            </View>
          </Pressable>
        );
      }}
    />
  );
}

const s = StyleSheet.create({
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingHorizontal: 16,
    paddingVertical: 12,
    minHeight: TOUCH + 16,
  },
  titleRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
  title: { flex: 1, fontSize: 17, fontWeight: '600', color: colors.ink },
  time: { fontSize: 13, color: colors.muted },
  preview: { flex: 1, fontSize: 15, color: colors.muted },
  separator: { height: StyleSheet.hairlineWidth, backgroundColor: '#E4DCC2', marginLeft: 72 },
});
