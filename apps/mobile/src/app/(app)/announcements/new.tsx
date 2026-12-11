import { colors } from '@lemonfizz/shared';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { router } from 'expo-router';
import { useState } from 'react';
import {
  AccessibilityInfo,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { Button, Field, Loading, Muted, ToggleRow } from '../../../components/ui';
import { api } from '../../../lib/api';
import { announcementsKey } from '../../../lib/queries';
import { can, errorMessage } from '../../../lib/rostering';
import { useMe } from '../../../lib/session';

/**
 * Sending an announcement from the phone: words, who it's for (everyone, or particular shops),
 * and whether to ask people to confirm they've read it. Drafts, scheduling, groups, businesses,
 * people and pictures are on the web.
 */
export default function NewAnnouncement() {
  const me = useMe();
  const queryClient = useQueryClient();
  const shops = useQuery({ queryKey: ['shops'], queryFn: api.shops });
  const everywhere = can(me, 'announcements.publish', null);
  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');
  const [everyone, setEveryone] = useState(false);
  const [chosen, setChosen] = useState<Set<string>>(new Set());
  const [requiresAck, setRequiresAck] = useState(false);
  const [pinned, setPinned] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (shops.isPending) return <Loading />;
  const mine = (shops.data ?? []).filter((s) => can(me, 'announcements.publish', s.id));

  async function send() {
    if (!title.trim() || !body.trim()) return setError('Give it a title and a message.');
    if (!everyone && chosen.size === 0) return setError('Choose who it goes to.');
    setBusy(true);
    setError(null);
    try {
      await api.announcements.create({
        title,
        body,
        audience: everyone
          ? [{ kind: 'everyone', id: null }]
          : [...chosen].map((id) => ({ kind: 'shop' as const, id })),
        requiresAck,
        pinned,
        send: 'now',
      });
      await queryClient.invalidateQueries({ queryKey: announcementsKey });
      await queryClient.invalidateQueries({ queryKey: ['announcements'] });
      AccessibilityInfo.announceForAccessibility('Announcement sent');
      router.back();
    } catch (err) {
      setError(errorMessage(err, 'Could not send the announcement.'));
      AccessibilityInfo.announceForAccessibility('Could not send the announcement');
    } finally {
      setBusy(false);
    }
  }

  const toggle = (id: string) => {
    const next = new Set(chosen);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    setChosen(next);
  };

  return (
    <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      <ScrollView contentContainerStyle={{ padding: 16, gap: 16, paddingBottom: 48 }}>
        {error ? (
          <Text accessibilityRole="alert" style={{ fontSize: 15, fontWeight: '700', color: colors.alert }}>
            {error}
          </Text>
        ) : null}
        <Field label="Title" value={title} onChangeText={setTitle} maxLength={120} />
        <Field label="Message" value={body} onChangeText={setBody} multiline maxLength={5000} />

        <View style={{ gap: 8 }}>
          <Text accessibilityRole="header" style={s.heading}>
            Who it goes to
          </Text>
          {everywhere ? (
            <ToggleRow
              label="Everyone"
              hint="Every vendor and admin"
              value={everyone}
              onChange={setEveryone}
            />
          ) : null}
          {everyone
            ? null
            : mine.map((shop) => {
                const on = chosen.has(shop.id);
                return (
                  <Pressable
                    key={shop.id}
                    accessibilityRole="checkbox"
                    accessibilityLabel={`Everyone at ${shop.name}`}
                    accessibilityState={{ checked: on }}
                    aria-checked={on}
                    onPress={() => toggle(shop.id)}
                    style={[s.option, on && s.optionOn]}
                  >
                    <View style={[s.box, on && s.boxOn]}>{on ? <Text style={s.tick}>✓</Text> : null}</View>
                    <Text style={s.optionText}>Everyone at {shop.name}</Text>
                  </Pressable>
                );
              })}
          <Muted>Groups, businesses and particular people: send from the web.</Muted>
        </View>

        <View style={{ gap: 8 }}>
          <ToggleRow
            label="Ask people to confirm they've read it"
            value={requiresAck}
            onChange={setRequiresAck}
          />
          <ToggleRow label="Pin it to the top" value={pinned} onChange={setPinned} />
        </View>

        <Button label="Send now" busy={busy} onPress={() => void send()} />
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

const s = StyleSheet.create({
  heading: { fontSize: 17, fontWeight: '700', color: colors.ink },
  option: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    minHeight: 52,
    paddingHorizontal: 14,
    borderRadius: 14,
    borderWidth: 1,
    borderColor: '#E4DCC2',
    backgroundColor: colors.white,
  },
  optionOn: { borderColor: colors.leaf, borderWidth: 2 },
  optionText: { fontSize: 17, color: colors.ink, flexShrink: 1 },
  box: {
    width: 26,
    height: 26,
    borderRadius: 7,
    borderWidth: 2,
    borderColor: colors.muted,
    alignItems: 'center',
    justifyContent: 'center',
  },
  boxOn: { borderColor: colors.leaf, backgroundColor: colors.leaf },
  tick: { color: colors.white, fontSize: 16, fontWeight: '800', lineHeight: 19 },
});
