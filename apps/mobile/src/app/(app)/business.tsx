import {
  type BusinessShiftDto,
  colors,
  dayLabel,
  FREQUENCY_LABELS,
  hoursLabel,
  type MyBusinessDto,
  moneyLabel,
  timeRangeLabel,
} from '@lemonfizz/shared';
import { useQuery } from '@tanstack/react-query';
import { router } from 'expo-router';
import { Linking, RefreshControl, ScrollView, Text, View } from 'react-native';
import {
  Button,
  Card,
  EmptyState,
  Loading,
  Muted,
  Progress,
  SectionTitle,
  Tag,
  TOUCH,
} from '../../components/ui';
import { api } from '../../lib/api';
import { percent, relativeDay } from '../../lib/rostering';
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

      {b.agreements.length ? (
        <>
          <SectionTitle>Agreements</SectionTitle>
          <Card style={{ gap: 12 }}>
            {b.agreements.map((a) => (
              <View key={a.id} accessible style={{ gap: 2 }}>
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
                    a.minutesPerWeek ? `${hoursLabel(a.minutesPerWeek)} a week on the roster` : null,
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                </Muted>
              </View>
            ))}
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
