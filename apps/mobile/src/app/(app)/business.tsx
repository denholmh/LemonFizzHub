import {
  type AgreementDto,
  type BusinessShiftDto,
  colors,
  dayLabel,
  FREQUENCY_LABELS,
  hoursLabel,
  type MyBusinessDto,
  type MyRenewalDto,
  moneyLabel,
  RENEWAL_LABELS,
  RENT_STATUS_LABELS,
  type RenewalDecision,
  signatureWords,
  timeRangeLabel,
} from '@lemonfizz/shared';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { router } from 'expo-router';
import { useState } from 'react';
import { AccessibilityInfo, Alert, Linking, RefreshControl, ScrollView, Text, View } from 'react-native';
import { MessageFiles } from '../../components/attachments';
import { DocumentsSection } from '../../components/documents';
import {
  Button,
  Card,
  Choices,
  EmptyState,
  Field,
  Loading,
  Muted,
  Progress,
  SectionTitle,
  Tag,
  TOUCH,
  ToggleRow,
} from '../../components/ui';
import { api } from '../../lib/api';
import { errorMessage, percent, relativeDay } from '../../lib/rostering';
import { useMe } from '../../lib/session';

/**
 * My business: the people in it, the shops it trades at, its hours this block, and who's on
 * which shift in the next two weeks.
 */
export default function MyBusiness() {
  const list = useQuery({ queryKey: ['my-businesses'], queryFn: api.myBusinesses });
  if (list.isPending) return <Loading />;
  if (list.isError || !list.data.length) {
    return (
      <EmptyState
        title={list.isError ? 'Could not load your business' : "You're not part of a business"}
        body={list.isError ? 'Pull down to try again.' : 'Businesses are set up by Lemon Fizz. Ask an admin.'}
      />
    );
  }
  return (
    <ScrollView
      contentContainerStyle={{ padding: 16, gap: 16 }}
      refreshControl={<RefreshControl refreshing={list.isRefetching} onRefresh={() => void list.refetch()} />}
    >
      <NextBlock />
      {list.data.map((b) => (
        <Business key={b.id} business={b} />
      ))}
    </ScrollView>
  );
}

function Business({ business: b }: { business: MyBusinessDto }) {
  const me = useMe();
  const days = new Map<string, BusinessShiftDto[]>();
  for (const s of b.upcoming) days.set(s.date, [...(days.get(s.date) ?? []), s]);

  return (
    <View style={{ gap: 12 }}>
      <View accessible accessibilityRole="header">
        <Text style={{ fontSize: 22, fontWeight: '700', color: colors.ink }}>{b.name}</Text>
        <Muted>
          {[b.craft, b.shops.length ? `Trades at ${b.shops.map((s) => s.name).join(', ')}` : null]
            .filter(Boolean)
            .join(' · ')}
        </Muted>
      </View>
      {b.conversationId ? (
        <Button
          label="Chat with Lemon Fizz"
          variant="secondary"
          onPress={() => router.push(`/chat/${b.conversationId}`)}
        />
      ) : null}

      <SectionTitle>Next two weeks</SectionTitle>
      {b.upcoming.length === 0 ? (
        <Card>
          <Muted>No published shifts for your business in the next two weeks.</Muted>
        </Card>
      ) : (
        [...days.entries()].map(([date, shifts]) => (
          <Card key={date} style={{ gap: 10 }}>
            <Text accessibilityRole="header" style={{ fontSize: 16, fontWeight: '700', color: colors.ink }}>
              {relativeDay(date)}
            </Text>
            {shifts.map((s) => {
              const mine = s.person.id === me.id;
              const covering = !b.people.some((p) => p.id === s.person.id);
              const who = mine ? 'You' : covering ? `${s.person.name}, covering for you` : s.person.name;
              const place =
                s.shop && s.shop.name !== s.roster.name ? `${s.roster.name}, ${s.shop.name}` : s.roster.name;
              const state = s.acknowledged
                ? 'Confirmed'
                : mine
                  ? 'Not confirmed: confirm it in My shifts'
                  : 'Not confirmed yet';
              return (
                <View
                  key={s.id}
                  accessible
                  accessibilityLabel={`${timeRangeLabel(s.start, s.end)} at ${place}. ${who}. ${state}.`}
                  style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}
                >
                  <View style={{ flex: 1, gap: 2 }}>
                    <Text style={{ fontSize: 16, fontWeight: '600', color: colors.ink }}>
                      {timeRangeLabel(s.start, s.end)}
                    </Text>
                    <Muted>{place}</Muted>
                    <Text style={{ fontSize: 15, color: colors.ink }}>{who}</Text>
                  </View>
                  <Tag
                    tone={s.acknowledged ? 'leaf' : mine ? 'alert' : 'plain'}
                    label={s.acknowledged ? 'Confirmed' : mine ? 'Confirm it' : 'Not confirmed'}
                  />
                </View>
              );
            })}
          </Card>
        ))
      )}

      <SectionTitle>Hours this block</SectionTitle>
      <Card style={{ gap: 14 }}>
        {b.hours.length === 0 ? (
          <Muted>No blocks running at your shops right now.</Muted>
        ) : (
          b.hours.map((h) => {
            const done = percent(h.completedMinutes, h.requiredMinutes);
            const ahead = percent(h.completedMinutes + h.allocatedMinutes, h.requiredMinutes) - done;
            return (
              <View key={h.shop.id} style={{ gap: 6 }}>
                <Text style={{ fontSize: 16, fontWeight: '600', color: colors.ink }}>
                  {h.shop.name}{' '}
                  <Text style={{ fontWeight: '400', color: colors.muted }}>· {h.block.name}</Text>
                </Text>
                {h.requiredMinutes ? (
                  <>
                    <Progress
                      done={done}
                      ahead={ahead}
                      label={`${done}% worked, ${done + ahead}% including rostered shifts`}
                    />
                    <Muted>
                      {hoursLabel(h.completedMinutes)} worked and {hoursLabel(h.allocatedMinutes)} rostered,
                      of {hoursLabel(h.requiredMinutes)} required
                    </Muted>
                  </>
                ) : (
                  <Muted>
                    {hoursLabel(h.completedMinutes + h.allocatedMinutes)} so far; no required hours set
                  </Muted>
                )}
              </View>
            );
          })
        )}
      </Card>

      {b.rent.length ? (
        <>
          <SectionTitle>Rent this block</SectionTitle>
          <Card style={{ gap: 12 }}>
            {b.rent.map((r) => (
              <View
                key={r.block.id}
                accessible
                style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}
              >
                <View style={{ flex: 1, gap: 2 }}>
                  <Text style={{ fontSize: 16, fontWeight: '600', color: colors.ink }}>
                    {r.shop.name}
                    <Text style={{ fontWeight: '400', color: colors.muted }}> · {r.block.name}</Text>
                  </Text>
                  <Muted>
                    {[
                      `${moneyLabel(r.dueCents)} due`,
                      r.paidCents ? `${moneyLabel(r.paidCents)} paid` : null,
                      r.outstandingCents && r.paidCents ? `${moneyLabel(r.outstandingCents)} to pay` : null,
                      r.upliftPercent ? `includes a ${r.upliftPercent}% seasonal uplift` : null,
                    ]
                      .filter(Boolean)
                      .join(' · ')}
                  </Muted>
                </View>
                <Tag
                  label={RENT_STATUS_LABELS[r.status]}
                  tone={
                    r.status === 'paid'
                      ? 'leaf'
                      : r.status === 'unpaid'
                        ? 'alert'
                        : r.status === 'part'
                          ? 'lemon'
                          : 'plain'
                  }
                />
              </View>
            ))}
          </Card>
        </>
      ) : null}

      <DocumentsSection businessId={b.id} documents={b.documents} />

      {b.agreements.length ? (
        <>
          <SectionTitle>Agreements</SectionTitle>
          <Card style={{ gap: 12 }}>
            {b.agreements.map((a) => {
              const toSign = a.signature.requestedAt && !a.signature.signedAt && a.status !== 'ended';
              return (
                <View key={a.id} style={{ gap: 8 }}>
                  <View accessible style={{ gap: 2 }}>
                    <Text style={{ fontSize: 16, fontWeight: '600', color: colors.ink }}>
                      {a.type.name}
                      <Text style={{ fontWeight: '400', color: colors.muted }}>
                        {' '}
                        · {a.shop.name}
                        {a.space ? `, ${a.space.name}` : ''}
                        {a.status === 'ended' ? ' · ended' : ''}
                      </Text>
                    </Text>
                    <Muted>
                      {[
                        a.endsOn
                          ? `${dayLabel(a.startsOn)} – ${dayLabel(a.endsOn)}`
                          : `From ${dayLabel(a.startsOn)}`,
                        a.priceCents != null
                          ? `${moneyLabel(a.priceCents)} ${FREQUENCY_LABELS[a.frequency]}`
                          : null,
                        a.discountPercent ? `${a.discountPercent}% off` : null,
                        a.minutesPerWeek ? `${hoursLabel(a.minutesPerWeek)} a week on the roster` : null,
                      ]
                        .filter(Boolean)
                        .join(' · ')}
                    </Muted>
                    {a.signature.signedAt ? (
                      <Text style={{ fontSize: 14, fontWeight: '600', color: colors.leaf }}>
                        {signatureWords(a)}
                      </Text>
                    ) : null}
                  </View>
                  {a.documents.length ? <MessageFiles attachments={a.documents} /> : null}
                  {toSign ? <SignAgreement agreement={a} /> : null}
                </View>
              );
            })}
          </Card>
        </>
      ) : null}

      <SectionTitle>People</SectionTitle>
      <Card style={{ gap: 4 }}>
        {b.people.map((p) => (
          <View key={p.id} style={{ minHeight: TOUCH, paddingVertical: 8, gap: 4 }}>
            <Text style={{ fontSize: 16, fontWeight: '600', color: colors.ink }}>
              {p.name}
              {p.role === 'primary' ? (
                <Text style={{ fontWeight: '400', color: colors.muted }}> · main contact</Text>
              ) : null}
            </Text>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 16 }}>
              <Text
                accessibilityRole="link"
                accessibilityLabel={`Email ${p.name}`}
                onPress={() => void Linking.openURL(`mailto:${p.email}`)}
                style={{ fontSize: 15, color: colors.leaf, paddingVertical: 6 }}
              >
                {p.email}
              </Text>
              {p.phone ? (
                <Text
                  accessibilityRole="link"
                  accessibilityLabel={`Call ${p.name}`}
                  onPress={() => void Linking.openURL(`tel:${p.phone?.replace(/\s+/g, '')}`)}
                  style={{ fontSize: 15, color: colors.leaf, paddingVertical: 6 }}
                >
                  {p.phone}
                </Text>
              ) : null}
            </View>
          </View>
        ))}
      </Card>
    </View>
  );
}

/** Renewal deadlines coming up: stay, leave or change, for each agreement. No answer means staying. */
function NextBlock() {
  const renewals = useQuery({
    queryKey: ['agreements', 'renewals', 'mine'],
    queryFn: api.agreements.myRenewals,
  });
  if (!renewals.data?.length) return null;
  return (
    <>
      {renewals.data.map((r) => (
        <Card key={r.block.id} style={{ gap: 12, borderLeftWidth: 5, borderLeftColor: colors.zest }}>
          <Text accessibilityRole="header" style={{ fontSize: 18, fontWeight: '700', color: colors.ink }}>
            Staying at {r.shop.name} after {r.block.name}?
          </Text>
          <Muted>
            Tell us by {dayLabel(r.deadline)} for each of your agreements there. If we don't hear, you stay on
            the same terms.
          </Muted>
          {r.agreements.map((a) => (
            <RenewalAnswer key={a.id} blockId={r.block.id} agreement={a} />
          ))}
        </Card>
      ))}
    </>
  );
}

/** Signing in the app: switch on "I agree" and type your name. Lemon Fizz is told. */
function SignAgreement({ agreement: a }: { agreement: AgreementDto }) {
  const queryClient = useQueryClient();
  const [agree, setAgree] = useState(false);
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const ready = agree && name.trim().length >= 3;

  async function sign() {
    setBusy(true);
    try {
      await api.agreements.sign(a.id, { name: name.trim(), agree: true });
      await queryClient.invalidateQueries({ queryKey: ['my-businesses'] });
      AccessibilityInfo.announceForAccessibility('Signed. Lemon Fizz has been told.');
    } catch (err) {
      Alert.alert('Could not sign it', errorMessage(err, 'Please try again.'));
    } finally {
      setBusy(false);
    }
  }

  return (
    <View
      style={{
        gap: 8,
        padding: 12,
        borderRadius: 12,
        backgroundColor: '#FFF8DC',
        borderWidth: 1,
        borderColor: '#F0E3A8',
      }}
    >
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
        <Tag label="To sign" tone="lemon" />
        <Text accessibilityRole="header" style={{ fontSize: 16, fontWeight: '600', color: colors.ink }}>
          Lemon Fizz has asked you to sign this
        </Text>
      </View>
      <Muted>
        {a.documents.length
          ? 'Read the terms and the documents first.'
          : 'Read the terms first. Ask in your chat with Lemon Fizz if anything’s unclear.'}{' '}
        Signing here is the same as signing on paper.
      </Muted>
      <ToggleRow
        label={`I’ve read it and agree on behalf of ${a.business.name}`}
        value={agree}
        onChange={setAgree}
      />
      <Field
        label="Type your full name to sign"
        value={name}
        onChangeText={setName}
        autoComplete="name"
        maxLength={120}
      />
      <Button label="Sign agreement" busy={busy} disabled={!ready} onPress={() => void sign()} />
    </View>
  );
}

function RenewalAnswer({
  blockId,
  agreement: a,
}: {
  blockId: string;
  agreement: MyRenewalDto['agreements'][number];
}) {
  const queryClient = useQueryClient();
  const [decision, setDecision] = useState<RenewalDecision>(a.answer?.decision ?? 'stay');
  const [note, setNote] = useState(a.answer?.note ?? '');
  const [busy, setBusy] = useState(false);

  async function save() {
    setBusy(true);
    try {
      await api.agreements.answerRenewal(a.id, blockId, { decision, note });
      await queryClient.invalidateQueries({ queryKey: ['agreements', 'renewals', 'mine'] });
      AccessibilityInfo.announceForAccessibility('Answer sent');
    } catch (err) {
      Alert.alert('Could not send', errorMessage(err, 'Please try again.'));
    } finally {
      setBusy(false);
    }
  }

  return (
    <View style={{ gap: 8 }}>
      <Text style={{ fontSize: 16, fontWeight: '600', color: colors.ink }}>
        {a.type}
        {a.space ? `, ${a.space}` : ''}
        {a.answer ? (
          <Text style={{ fontWeight: '400', color: colors.muted }}>
            {' '}
            · {RENEWAL_LABELS[a.answer.decision].toLowerCase()}
          </Text>
        ) : null}
      </Text>
      <Choices
        label={`${a.type}: after this block`}
        value={decision}
        onChange={setDecision}
        options={[
          { value: 'stay', label: 'Staying' },
          { value: 'leave', label: 'Leaving' },
          { value: 'change', label: 'I’d like a change' },
        ]}
      />
      {decision !== 'stay' ? (
        <Field
          label={decision === 'change' ? 'What would you like to change?' : 'Anything to add? (optional)'}
          value={note}
          onChangeText={setNote}
          maxLength={500}
          multiline
        />
      ) : null}
      <Button
        label={a.answer ? 'Change answer' : 'Send answer'}
        busy={busy}
        disabled={decision === 'change' && !note.trim()}
        onPress={() => void save()}
      />
    </View>
  );
}
