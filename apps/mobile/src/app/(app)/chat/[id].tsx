import { newClientId } from '@lemonfizz/client';
import {
  type AttachmentDto,
  colors,
  MAX_ATTACHMENTS_PER_MESSAGE,
  MESSAGE_MAX_LENGTH,
  type MessageDto,
  type MessagePage,
  messagePreview,
  radii,
} from '@lemonfizz/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Stack, useFocusEffect, useLocalSearchParams } from 'expo-router';
import { useHeaderHeight } from 'expo-router/react-navigation';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Alert,
  FlatList,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { AttachSheet, MessageFiles, PendingTray, usePendingFiles } from '../../../components/attachments';
import { EmptyState, Loading, TOUCH } from '../../../components/ui';
import { api } from '../../../lib/api';
import { timeOfDay } from '../../../lib/format';
import { KIND_LABEL, useConversations } from '../../../lib/queries';
import { useRealtime } from '../../../lib/realtime';
import { useMe } from '../../../lib/session';

export default function Chat() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const conversations = useConversations();
  const conversation = conversations.data?.find((c) => c.id === id);

  if (!conversation) {
    return conversations.isPending ? <Loading /> : <EmptyState title="Conversation not found" />;
  }
  return <Thread conversationId={conversation.id} />;
}

function Thread({ conversationId }: { conversationId: string }) {
  const me = useMe();
  const socket = useRealtime();
  const queryClient = useQueryClient();
  const headerHeight = useHeaderHeight();
  const conversation = useConversations().data?.find((c) => c.id === conversationId);
  const [draft, setDraft] = useState('');
  const [typing, setTyping] = useState<string | null>(null);
  const [attaching, setAttaching] = useState(false);
  const tray = usePendingFiles();
  const lastTypingSent = useRef(0);
  const key = useMemo(() => ['messages', conversationId], [conversationId]);

  const page = useQuery({ queryKey: key, queryFn: () => api.conversations.messages(conversationId) });
  const messages = page.data?.messages ?? [];
  const newestFirst = useMemo(() => [...messages].reverse(), [messages]);
  const lastId = messages.at(-1)?.id;

  // While this screen is focused the server skips pushes for this chat. Re-announce on reconnect.
  useFocusEffect(
    useCallback(() => {
      if (!socket) return;
      const announce = () => socket.emit('conversation.focus', { conversationId });
      announce();
      socket.on('connect', announce);
      return () => {
        socket.off('connect', announce);
        socket.emit('conversation.focus', { conversationId: null });
      };
    }, [socket, conversationId]),
  );

  useEffect(() => {
    if (!socket) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const onTyping = (p: { conversationId: string; user: { name: string } }) => {
      if (p.conversationId !== conversationId) return;
      setTyping(p.user.name);
      clearTimeout(timer);
      timer = setTimeout(() => setTyping(null), 4000);
    };
    socket.on('typing', onTyping);
    return () => {
      socket.off('typing', onTyping);
      clearTimeout(timer);
    };
  }, [socket, conversationId]);

  useEffect(() => {
    if (!lastId || lastId.startsWith('pending-') || lastId === conversation?.lastReadMessageId) return;
    api.conversations
      .markRead(conversationId, lastId)
      .then(() => queryClient.invalidateQueries({ queryKey: ['conversations'] }))
      .catch(() => undefined);
  }, [lastId, conversationId, conversation?.lastReadMessageId, queryClient]);

  const send = useMutation({
    mutationFn: (m: { body: string; clientId: string; attachments: AttachmentDto[] }) =>
      api.conversations.send(
        conversationId,
        m.body,
        m.clientId,
        m.attachments.map((a) => a.id),
      ),
    onMutate: async (m) => {
      await queryClient.cancelQueries({ queryKey: key });
      const optimistic: MessageDto = {
        id: `pending-${m.clientId}`,
        conversationId,
        sender: { id: me.id, name: me.name },
        body: m.body,
        attachments: m.attachments,
        clientId: m.clientId,
        createdAt: new Date().toISOString(),
        editedAt: null,
      };
      queryClient.setQueryData<MessagePage>(key, (p) =>
        p ? { ...p, messages: [...p.messages, optimistic] } : { messages: [optimistic], nextBefore: null },
      );
    },
    onSuccess: (saved) => {
      queryClient.setQueryData<MessagePage>(key, (p) => {
        if (!p) return p;
        const withoutDupes = p.messages.filter((m) => m.id !== saved.id);
        return { ...p, messages: withoutDupes.map((m) => (m.clientId === saved.clientId ? saved : m)) };
      });
    },
    onError: (err, m) => {
      queryClient.setQueryData<MessagePage>(key, (p) =>
        p ? { ...p, messages: p.messages.filter((x) => x.clientId !== m.clientId) } : p,
      );
      setDraft(m.body);
      tray.restore(m.attachments);
      Alert.alert("Couldn't send", err instanceof Error ? err.message : 'Try again.');
    },
  });

  const loadingOlder = useRef(false);
  async function loadOlder() {
    const before = page.data?.nextBefore;
    if (!before || loadingOlder.current) return;
    loadingOlder.current = true;
    try {
      const older = await api.conversations.messages(conversationId, { before });
      queryClient.setQueryData<MessagePage>(key, (p) =>
        p ? { messages: [...older.messages, ...p.messages], nextBefore: older.nextBefore } : older,
      );
    } finally {
      loadingOlder.current = false;
    }
  }

  const canSend = (draft.trim() !== '' || tray.ready > 0) && !tray.uploading && !tray.failed;

  function submit() {
    if (!canSend) return;
    const body = draft.trim();
    setDraft('');
    send.mutate({ body, clientId: newClientId(), attachments: tray.take() });
  }

  function onChangeText(text: string) {
    setDraft(text);
    const now = Date.now();
    if (text && now - lastTypingSent.current > 3000) {
      lastTypingSent.current = now;
      socket?.emit('typing', { conversationId });
    }
  }

  if (!conversation) return null;
  const showSender = conversation.kind !== 'direct';

  return (
    <SafeAreaView edges={['bottom']} style={{ flex: 1, backgroundColor: colors.cream }}>
      <Stack.Screen
        options={{
          title: conversation.title,
          headerTitle: () => (
            <View accessible accessibilityRole="header">
              <Text style={{ fontSize: 17, fontWeight: '700', color: colors.ink }}>{conversation.title}</Text>
              <Text style={{ fontSize: 12, color: colors.muted }}>
                {KIND_LABEL[conversation.kind]} · {conversation.memberCount} people
              </Text>
            </View>
          ),
        }}
      />
      <KeyboardAvoidingView
        style={{ flex: 1 }}
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
        keyboardVerticalOffset={headerHeight}
      >
        {page.isPending ? (
          <Loading />
        ) : (
          <FlatList
            inverted
            data={newestFirst}
            keyExtractor={(m) => m.id}
            contentContainerStyle={{ padding: 12, gap: 6 }}
            onEndReached={() => void loadOlder()}
            onEndReachedThreshold={0.3}
            renderItem={({ item, index }) => {
              const mine = item.sender.id === me.id;
              const older = newestFirst[index + 1];
              const firstOfRun = !older || older.sender.id !== item.sender.id;
              const pending = item.id.startsWith('pending-');
              const label = `${mine ? 'You' : item.sender.name}, ${timeOfDay(item.createdAt)}${
                pending ? ', sending' : ''
              }: ${messagePreview(item)}`;
              // A message with files can't be one grouped element, or its photos couldn't be opened
              // with VoiceOver or TalkBack: the words carry the summary and each file is its own button.
              const grouped = item.attachments.length === 0;
              const hidden = grouped
                ? {}
                : ({ accessibilityElementsHidden: true, importantForAccessibility: 'no' } as const);
              return (
                <View
                  accessible={grouped}
                  accessibilityLabel={grouped ? label : undefined}
                  style={[s.bubbleWrap, mine ? s.mineWrap : s.theirsWrap]}
                >
                  {showSender && !mine && firstOfRun ? (
                    <Text style={s.sender} {...hidden}>
                      {item.sender.name}
                    </Text>
                  ) : null}
                  <View style={[s.bubble, mine ? s.mine : s.theirs, pending && { opacity: 0.6 }]}>
                    {item.body ? (
                      <Text
                        accessible={!grouped}
                        accessibilityLabel={grouped ? undefined : label}
                        style={s.body}
                      >
                        {item.body}
                      </Text>
                    ) : null}
                    <MessageFiles attachments={item.attachments} />
                    {grouped || item.body ? (
                      <Text style={s.time} {...hidden}>
                        {pending ? 'Sending…' : timeOfDay(item.createdAt)}
                      </Text>
                    ) : (
                      // Files with no words: the time line says who sent what.
                      <Text accessible accessibilityLabel={label} style={s.time}>
                        {pending ? 'Sending…' : timeOfDay(item.createdAt)}
                      </Text>
                    )}
                  </View>
                </View>
              );
            }}
            ListEmptyComponent={
              <View style={{ transform: [{ scaleY: -1 }] }}>
                <EmptyState title="No messages yet" body="Say hello 👋" />
              </View>
            }
          />
        )}

        <Text accessibilityLiveRegion="polite" style={s.typing}>
          {typing ? `${typing} is typing…` : ' '}
        </Text>

        {conversation.canPost ? <PendingTray files={tray.files} onRemove={tray.remove} /> : null}
        {conversation.canPost ? (
          <View style={s.composer}>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Add photos or files"
              accessibilityState={{ disabled: tray.room <= 0 }}
              disabled={tray.room <= 0}
              onPress={() => setAttaching(true)}
              style={({ pressed }) => [s.attach, (tray.room <= 0 || pressed) && { opacity: 0.5 }]}
            >
              <Text style={{ fontSize: 26, lineHeight: 28, color: colors.ink }}>+</Text>
            </Pressable>
            <TextInput
              accessibilityLabel={`Message ${conversation.title}`}
              placeholder="Message"
              placeholderTextColor={colors.muted}
              value={draft}
              onChangeText={onChangeText}
              multiline
              maxLength={MESSAGE_MAX_LENGTH}
              style={s.input}
            />
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Send"
              accessibilityState={{ disabled: !canSend }}
              disabled={!canSend}
              onPress={submit}
              style={({ pressed }) => [s.send, (!canSend || pressed) && { opacity: 0.5 }]}
            >
              <Text style={{ fontSize: 16, fontWeight: '700', color: colors.ink }}>Send</Text>
            </Pressable>
          </View>
        ) : (
          <Text style={[s.typing, { padding: 16, textAlign: 'center' }]}>Only admins can post here.</Text>
        )}
        <AttachSheet
          visible={attaching}
          room={tray.room}
          onClose={() => setAttaching(false)}
          onPicked={(files) => {
            if (tray.add(files) > 0) {
              Alert.alert('That’s a lot of files', `Up to ${MAX_ATTACHMENTS_PER_MESSAGE} in one message.`);
            }
          }}
        />
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

const s = StyleSheet.create({
  bubbleWrap: { maxWidth: '82%', gap: 2 },
  mineWrap: { alignSelf: 'flex-end' },
  theirsWrap: { alignSelf: 'flex-start' },
  sender: { fontSize: 13, fontWeight: '600', color: colors.muted, marginLeft: 8 },
  bubble: { borderRadius: radii.bubble, paddingHorizontal: 14, paddingVertical: 8, gap: 2 },
  mine: { backgroundColor: colors.lemon },
  theirs: { backgroundColor: colors.white },
  body: { fontSize: 17, color: colors.ink },
  time: { fontSize: 12, color: colors.muted, alignSelf: 'flex-end' },
  typing: { fontSize: 13, color: colors.muted, paddingHorizontal: 16 },
  composer: {
    flexDirection: 'row',
    alignItems: 'flex-end',
    gap: 8,
    padding: 8,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: '#E4DCC2',
    backgroundColor: colors.cream,
  },
  input: {
    flex: 1,
    minHeight: TOUCH,
    maxHeight: 140,
    borderRadius: 22,
    paddingHorizontal: 16,
    paddingTop: 12,
    paddingBottom: 12,
    fontSize: 17,
    color: colors.ink,
    backgroundColor: colors.white,
  },
  attach: {
    width: TOUCH,
    height: TOUCH,
    borderRadius: TOUCH / 2,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.white,
  },
  send: {
    minHeight: TOUCH,
    minWidth: 64,
    borderRadius: 22,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.lemon,
  },
});
