import {
  COVER_STATUS_LABELS,
  type CoverOption,
  type CoverRequestDto,
  colors,
  coverDeadlineWords,
  coverProgressWords,
  coverShiftWords,
  describeCover,
  longDayLabel,
  type ShiftDto,
  timeRangeLabel,
} from '@lemonfizz/shared';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { AccessibilityInfo, Modal, Pressable, ScrollView, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { api } from '../lib/api';
import { confirm, notify } from '../lib/confirm';
import { errorMessage, myShiftKeys } from '../lib/rostering';
import { Button, Card, Choices, EmptyState, Field, Loading, Muted, SectionTitle, Tag } from './ui';

export const coverKey = ['cover'] as const;
export const useCover = () => useQuery({ queryKey: coverKey, queryFn: api.cover.list });

const isOpen = (r: CoverRequestDto) => r.status === 'pending' || r.status === 'escalated';

/** Unable to work this shift, on the phone. The shift stays theirs until someone takes it. */
export function CoverSheet({ shift, onClose }: { shift: ShiftDto | null; onClose: () => void }) {
  const insets = useSafeAreaInsets();
  const queryClient = useQueryClient();
  const [option, setOption] = useState<CoverOption>('replacement');
  const [personId, setPersonId] = useState('');
  const [swapId, setSwapId] = useState('');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const candidates = useQuery({
    queryKey: ['cover-candidates', shift?.id],
    queryFn: () => api.cover.candidates(shift?.id ?? ''),
    enabled: !!shift && option === 'replacement',
  });
  const swaps = useQuery({
    queryKey: ['swap-options', shift?.id],
    queryFn: () => api.cover.swapOptions(shift?.id ?? ''),
    enabled: !!shift && option === 'swap',
  });

  useEffect(() => {
    if (!shift) return;
    setOption('replacement');
    setPersonId('');
    setSwapId('');
    setNote('');
    setError(null);
  }, [shift]);

  async function send() {
    if (!shift) return;
    const swapWith = swaps.data?.find((s) => s.id === swapId);
    if (option === 'replacement' && !personId) return setError('Choose who is taking the shift.');
    if (option === 'swap' && !swapWith) return setError('Choose the shift to swap with.');
    setBusy(true);
    setError(null);
    try {
      await api.cover.request(shift.id, {
        option,
        targetUserId:
          option === 'swap' ? swapWith?.assignee?.user.id : option === 'replacement' ? personId : null,
        targetShiftId: option === 'swap' ? swapId : null,
        note: note || null,
      });
      await queryClient.invalidateQueries({ queryKey: coverKey });
      const who =
        option === 'swap'
          ? swapWith?.assignee?.user.name
          : option === 'replacement'
            ? candidates.data?.find((c) => c.user.id === personId)?.user.name
            : 'the Lemon Fizz admins';
      AccessibilityInfo.announceForAccessibility(`Request sent to ${who}`);
      notify('Request sent', `Sent to ${who}. The shift stays yours until it's taken.`);
      onClose();
    } catch (err) {
      setError(errorMessage(err, 'Could not send the request.'));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal visible={!!shift} animationType="slide" presentationStyle="pageSheet" onRequestClose={onClose}>
      <View style={{ flex: 1, backgroundColor: colors.cream }}>
        <View
          style={{
            flexDirection: 'row',
            alignItems: 'center',
            gap: 8,
            paddingHorizontal: 8,
            paddingTop: Math.max(insets.top, 8),
            paddingBottom: 4,
            borderBottomWidth: 1,
            borderBottomColor: '#EFE8D2',
          }}
        >
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Close"
            onPress={onClose}
            style={{ minHeight: 48, minWidth: 72, justifyContent: 'center', paddingHorizontal: 8 }}
          >
            <Text style={{ fontSize: 17, fontWeight: '600', color: colors.leaf }}>Close</Text>
          </Pressable>
          <Text
            accessibilityRole="header"
            numberOfLines={1}
            style={{ flex: 1, textAlign: 'center', fontSize: 17, fontWeight: '700', color: colors.ink }}
          >
            Can't work it?
          </Text>
          <View style={{ minWidth: 72 }} />
        </View>
        <ScrollView
          keyboardShouldPersistTaps="handled"
          contentContainerStyle={{ padding: 16, gap: 16, paddingBottom: 32 + insets.bottom }}
        >
          {shift ? (
            <>
              <Text style={{ fontSize: 17, color: colors.ink }}>
                <Text style={{ fontWeight: '700' }}>{longDayLabel(shift.date)}</Text>,{' '}
                {timeRangeLabel(shift.start, shift.end)} at {shift.shop?.name ?? shift.roster.name}. It stays
                yours until someone takes it.
              </Text>
              <Choices<CoverOption>
                label="How would you like it covered?"
                value={option}
                onChange={(v) => {
                  setOption(v);
                  setError(null);
                }}
                options={[
                  {
                    value: 'replacement',
                    label: "Someone I've arranged",
                    hint: 'They accept in the app; the hours still count for your business.',
                  },
                  {
                    value: 'swap',
                    label: 'Swap with someone',
                    hint: 'Trade for one of their shifts; each of you is credited for the shift you work.',
                  },
                  {
                    value: 'lfc',
                    label: 'Ask Lemon Fizz to cover',
                    hint: 'The admins find someone. Charges, if any, are settled separately.',
                  },
                ]}
              />
              <Muted>Advertising paid cover is coming soon.</Muted>

              {option === 'replacement' ? (
                <View style={{ gap: 8 }}>
                  <SectionTitle>Who's taking it?</SectionTitle>
                  {candidates.isPending ? (
                    <Loading />
                  ) : candidates.data?.length ? (
                    <Choices<string>
                      label="Who's taking it?"
                      value={personId}
                      onChange={setPersonId}
                      options={candidates.data.map((c) => ({
                        value: c.user.id,
                        label: c.user.name,
                        hint:
                          [c.businesses[0]?.name, c.fit === 'available' ? null : c.fitNote]
                            .filter(Boolean)
                            .join(' · ') || undefined,
                      }))}
                    />
                  ) : (
                    <Muted>Nobody else who can work on this roster is free then.</Muted>
                  )}
                </View>
              ) : option === 'swap' ? (
                <View style={{ gap: 8 }}>
                  <SectionTitle>Swap for</SectionTitle>
                  {swaps.isPending ? (
                    <Loading />
                  ) : swaps.data?.length ? (
                    <Choices<string>
                      label="Swap for"
                      value={swapId}
                      onChange={setSwapId}
                      options={swaps.data.map((s) => ({
                        value: s.id,
                        label: s.assignee?.user.name ?? '',
                        hint: coverShiftWords(s),
                      }))}
                    />
                  ) : (
                    <Muted>No shifts in the next four weeks can be swapped for this one.</Muted>
                  )}
                </View>
              ) : null}

              <Field
                label="Note (optional)"
                value={note}
                onChangeText={setNote}
                maxLength={500}
                multiline
                placeholder="e.g. Family wedding interstate"
              />
              {error ? (
                <Text accessibilityLiveRegion="polite" style={{ color: colors.alert, fontSize: 15 }}>
                  {error}
                </Text>
              ) : null}
              <Button label="Send request" busy={busy} onPress={() => void send()} />
            </>
          ) : null}
        </ScrollView>
      </View>
    </Modal>
  );
}

/** Requests waiting for the person's answer, and the ones they've made. */
export function CoverRequests() {
  const cover = useCover();
  const queryClient = useQueryClient();
  const [busy, setBusy] = useState<string | null>(null);

  async function act(r: CoverRequestDto, action: 'accept' | 'decline' | 'withdraw') {
    if (action === 'withdraw') {
      const ok = await confirm('Withdraw this request?', 'The shift stays yours.', 'Withdraw');
      if (!ok) return;
    }
    setBusy(`${r.id}:${action}`);
    try {
      await api.cover[action](r.id);
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: coverKey }),
        queryClient.invalidateQueries({ queryKey: myShiftKeys.all }),
      ]);
      AccessibilityInfo.announceForAccessibility(
        action === 'accept'
          ? r.option === 'swap'
            ? 'Swapped. Both shifts are updated.'
            : "You're on it. It's in your shifts."
          : action === 'decline'
            ? 'Declined'
            : 'Request withdrawn',
      );
    } catch (err) {
      notify('Could not do that', errorMessage(err, 'Please try again.'));
      await queryClient.invalidateQueries({ queryKey: coverKey });
    } finally {
      setBusy(null);
    }
  }

  if (cover.isPending) return <Loading />;
  const forMe = cover.data?.forMe ?? [];
  const mine = cover.data?.mine ?? [];
  return (
    <View style={{ gap: 12 }}>
      <SectionTitle>Asked of you</SectionTitle>
      {forMe.length ? (
        forMe.map((r) => (
          <Card key={r.id} style={{ gap: 10, borderLeftWidth: 5, borderLeftColor: colors.zest }}>
            <Text style={{ fontSize: 17, fontWeight: '600', color: colors.ink }}>
              {describeCover(r, 'target')}
            </Text>
            {r.note ? <Text style={{ fontSize: 15, color: colors.ink }}>"{r.note}"</Text> : null}
            <Muted>Please answer by {coverDeadlineWords(r)}.</Muted>
            <View style={{ flexDirection: 'row', gap: 8 }}>
              <View style={{ flex: 1 }}>
                <Button
                  label="Decline"
                  variant="secondary"
                  busy={busy === `${r.id}:decline`}
                  disabled={!!busy}
                  onPress={() => void act(r, 'decline')}
                />
              </View>
              <View style={{ flex: 1 }}>
                <Button
                  label={r.option === 'swap' ? 'Swap' : 'Take it'}
                  busy={busy === `${r.id}:accept`}
                  disabled={!!busy}
                  onPress={() => void act(r, 'accept')}
                />
              </View>
            </View>
          </Card>
        ))
      ) : (
        <EmptyState title="Nobody's asking you" body="Requests to cover or swap a shift show up here." />
      )}

      <SectionTitle>Your requests</SectionTitle>
      {mine.length ? (
        mine.map((r) => (
          <Card key={r.id} style={{ gap: 8 }}>
            <Text style={{ fontSize: 17, fontWeight: '600', color: colors.ink }}>
              {coverShiftWords(r.shift)}
            </Text>
            <Text style={{ fontSize: 15, color: colors.ink }}>{describeCover(r, 'requester')}</Text>
            <Muted>
              {isOpen(r) ? coverProgressWords(r) : (r.resolution ?? COVER_STATUS_LABELS[r.status])}
            </Muted>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
              <Tag tone={isOpen(r) ? 'lemon' : undefined} label={COVER_STATUS_LABELS[r.status]} />
              <View style={{ flex: 1 }} />
              {isOpen(r) ? (
                <Button
                  label="Withdraw"
                  variant="secondary"
                  busy={busy === `${r.id}:withdraw`}
                  disabled={!!busy}
                  onPress={() => void act(r, 'withdraw')}
                />
              ) : null}
            </View>
          </Card>
        ))
      ) : (
        <Muted>If you can't work a shift, tap "Can't work it?" on it under My shifts.</Muted>
      )}
    </View>
  );
}
