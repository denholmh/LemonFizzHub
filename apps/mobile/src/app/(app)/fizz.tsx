import {
  colors,
  FIZZ_SUGGESTIONS,
  type FizzActionDto,
  type FizzCardDto,
  type FizzMessage,
  type FizzReplyDto,
} from '@lemonfizz/shared';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { router } from 'expo-router';
import { useRef, useState } from 'react';
import {
  AccessibilityInfo,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  type ScrollViewInstance,
  Text,
  TextInput,
  View,
} from 'react-native';
import { Button, EmptyState, Loading, Muted } from '../../components/ui';
import { api } from '../../lib/api';
import { errorMessage } from '../../lib/rostering';

type Turn = FizzMessage & Partial<Pick<FizzReplyDto, 'actions' | 'cards'>>;
type ActionState = 'busy' | 'done' | { error: string };
const FIT_WORDS = { available: 'free then', outside_window: 'partly free', unavailable: 'not free' } as const;

/**
 * Fizz on the phone: ask about shifts, hours and things to do. Anything that changes something
 * comes back as a button to confirm.
 */
export default function Fizz() {
  const features = useQuery({ queryKey: ['features'], queryFn: api.features, staleTime: 600_000 });
  const queryClient = useQueryClient();
  const [turns, setTurns] = useState<Turn[]>([]);
  const [draft, setDraft] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [states, setStates] = useState<Record<string, ActionState>>({});
  const scroll = useRef<ScrollViewInstance>(null);

  async function send(text: string) {
    const message = text.trim();
    if (!message || busy) return;
    const next: Turn[] = [...turns, { role: 'user', text: message }];
    setTurns(next);
    setDraft('');
    setBusy(true);
    setError(null);
    try {
      const reply = await api.fizz({
        messages: next.slice(-20).map(({ role, text: t }) => ({ role, text: t })),
      });
      setTurns([
        ...next,
        { role: 'assistant', text: reply.text, actions: reply.actions, cards: reply.cards },
      ]);
      AccessibilityInfo.announceForAccessibility(reply.text);
    } catch (err) {
      setError(errorMessage(err, 'Fizz couldn’t answer just now. Try again in a minute.'));
    } finally {
      setBusy(false);
    }
  }

  async function act(key: string, action: FizzActionDto) {
    if (action.kind === 'cant_work') {
      router.push('/shifts');
      return;
    }
    setStates((s) => ({ ...s, [key]: 'busy' }));
    try {
      if (action.kind === 'block_out')
        await api.availability.blockOut({ dates: action.dates, note: action.note });
      else await api.shifts.claim(action.shiftId);
      await queryClient.invalidateQueries({ queryKey: ['my-shifts'] });
      setStates((s) => ({ ...s, [key]: 'done' }));
      AccessibilityInfo.announceForAccessibility('Done');
    } catch (err) {
      setStates((s) => ({ ...s, [key]: { error: errorMessage(err, 'That didn’t work.') } }));
    }
  }

  if (features.isPending) return <Loading />;
  if (!features.data?.fizz) {
    return (
      <EmptyState
        title="Fizz isn't switched on"
        body="Lemon Fizz hasn't turned on the assistant yet. Everything it does is in the app as well."
      />
    );
  }

  return (
    <KeyboardAvoidingView
      style={{ flex: 1, backgroundColor: colors.cream }}
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      keyboardVerticalOffset={90}
    >
      <ScrollView
        ref={scroll}
        contentContainerStyle={{ padding: 16, gap: 12 }}
        onContentSizeChange={() => scroll.current?.scrollToEnd({ animated: true })}
        keyboardShouldPersistTaps="handled"
      >
        {turns.length === 0 ? (
          <View style={{ gap: 12 }}>
            <Muted>
              Hi! I can check your shifts and hours, find open shifts, and block out days you can't work. I
              suggest changes for you to confirm; I never make them on my own.
            </Muted>
            {FIZZ_SUGGESTIONS.map((s) => (
              <Button key={s} label={s} variant="secondary" onPress={() => void send(s)} />
            ))}
          </View>
        ) : null}
        {turns.map((t, i) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: turns are only ever appended
          <View key={i} style={{ gap: 8, alignItems: t.role === 'user' ? 'flex-end' : 'flex-start' }}>
            <View
              accessible
              accessibilityLabel={`${t.role === 'user' ? 'You' : 'Fizz'}: ${t.text}`}
              style={{
                maxWidth: '88%',
                borderRadius: 16,
                paddingVertical: 10,
                paddingHorizontal: 14,
                backgroundColor: t.role === 'user' ? '#FFF4C7' : '#FFFFFF',
                borderWidth: 1,
                borderColor: '#EFE8D2',
              }}
            >
              <Text style={{ fontSize: 16, color: colors.ink, lineHeight: 22 }}>{t.text}</Text>
            </View>
            {(t.cards ?? []).map((card, c) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: cards don't change
              <CoverCard key={c} card={card} />
            ))}
            {(t.actions ?? []).map((a, n) => {
              const key = `${i}:${n}`;
              const state = states[key];
              return (
                <View key={key} style={{ alignSelf: 'stretch', gap: 4 }}>
                  {state === 'done' ? (
                    <Text style={{ fontSize: 15, fontWeight: '600', color: colors.leaf }}>✓ Done</Text>
                  ) : (
                    <Button
                      label={a.kind === 'cant_work' ? `${a.label}: choose how` : a.label}
                      busy={state === 'busy'}
                      onPress={() => void act(key, a)}
                    />
                  )}
                  {state && typeof state === 'object' ? (
                    <Text style={{ color: colors.alert, fontSize: 15 }}>{state.error}</Text>
                  ) : null}
                </View>
              );
            })}
          </View>
        ))}
        {busy ? <Muted>Fizz is looking…</Muted> : null}
        {error ? (
          <Text accessibilityLiveRegion="polite" style={{ color: colors.alert, fontSize: 15 }}>
            {error}
          </Text>
        ) : null}
        <Muted>
          Fizz uses Claude, an AI. It sees your own shifts, hours and availability, and the chat isn't kept.
        </Muted>
      </ScrollView>
      <View
        style={{
          flexDirection: 'row',
          gap: 8,
          padding: 12,
          borderTopWidth: 1,
          borderTopColor: '#EFE8D2',
          backgroundColor: colors.cream,
          alignItems: 'flex-end',
        }}
      >
        <TextInput
          accessibilityLabel="Ask Fizz"
          placeholder="Ask Fizz something…"
          placeholderTextColor={colors.muted}
          value={draft}
          onChangeText={setDraft}
          multiline
          maxLength={2000}
          style={{
            flex: 1,
            minHeight: 48,
            maxHeight: 120,
            borderWidth: 1,
            borderColor: '#E3DABD',
            borderRadius: 12,
            paddingHorizontal: 12,
            paddingVertical: 10,
            fontSize: 16,
            backgroundColor: '#FFFFFF',
            color: colors.ink,
          }}
        />
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Send"
          accessibilityState={{ disabled: !draft.trim() || busy }}
          disabled={!draft.trim() || busy}
          onPress={() => void send(draft)}
          style={({ pressed }) => ({
            minHeight: 48,
            minWidth: 64,
            borderRadius: 12,
            alignItems: 'center',
            justifyContent: 'center',
            backgroundColor: colors.lemon,
            opacity: !draft.trim() || busy ? 0.5 : pressed ? 0.7 : 1,
          })}
        >
          <Text style={{ fontSize: 16, fontWeight: '700', color: colors.ink }}>Send</Text>
        </Pressable>
      </View>
    </KeyboardAvoidingView>
  );
}

function CoverCard({ card }: { card: FizzCardDto }) {
  return (
    <View
      style={{
        alignSelf: 'stretch',
        gap: 4,
        padding: 12,
        borderRadius: 12,
        borderWidth: 1,
        borderColor: '#EFE8D2',
        backgroundColor: '#FFFFFF',
      }}
    >
      <Text style={{ fontSize: 15, fontWeight: '700', color: colors.ink }}>Who could cover {card.shift}</Text>
      {card.people.length === 0 ? (
        <Muted>Nobody else can work that roster then.</Muted>
      ) : (
        card.people.slice(0, 12).map((p) => (
          <Text key={`${p.name}:${p.businesses.join()}`} style={{ fontSize: 15, color: colors.ink }}>
            {p.name}
            <Text style={{ color: colors.muted }}>
              {p.businesses.length ? ` · ${p.businesses.join(', ')}` : ''} · {FIT_WORDS[p.fit]}
            </Text>
          </Text>
        ))
      )}
    </View>
  );
}
