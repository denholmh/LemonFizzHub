import {
  ASSIGNMENT_SOURCE_LABELS,
  addDays,
  type CoverRequestDto,
  colors,
  coverProgressWords,
  coworkersWords,
  dayLabel,
  describeCover,
  hoursLabel,
  longDayLabel,
  type OpenShiftDto,
  type ShiftDto,
  timeRangeLabel,
} from '@lemonfizz/shared';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { router } from 'expo-router';
import { useState } from 'react';
import { AccessibilityInfo, Pressable, RefreshControl, ScrollView, Switch, Text, View } from 'react-native';
import { CoverRequests, CoverSheet, useCover } from '../../../components/cover';
import { RosterDay } from '../../../components/rosterDay';
import {
  Button,
  Card,
  EmptyState,
  Loading,
  Muted,
  Progress,
  SectionTitle,
  Segmented,
  Tag,
} from '../../../components/ui';
import { api } from '../../../lib/api';
import { confirm, notify } from '../../../lib/confirm';
import {
  AHEAD_DAYS,
  byDate,
  errorMessage,
  myShiftKeys,
  needsAcknowledging,
  percent,
  relativeDay,
  seesRosters,
  shiftPlace,
  today,
  useAvailability,
  useOpenShifts,
} from '../../../lib/rostering';
import { useMe } from '../../../lib/session';

/** "My shifts" for vendors; the roster day view, with quick edits, for admins. */
export default function Shifts() {
  const me = useMe();
  return seesRosters(me) ? <RosterDay /> : <MyShifts />;
}

const spokenRange = (s: ShiftDto) => timeRangeLabel(s.start, s.end).replace('–', ' to ');

// ─── Vendors ─────────────────────────────────────────────────────────────────

type Section = 'shifts' | 'open' | 'cover' | 'hours';

function MyShifts() {
  const queryClient = useQueryClient();
  const [section, setSection] = useState<Section>('shifts');
  const [showPast, setShowPast] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const availability = useAvailability();
  const open = useOpenShifts();
  const cover = useCover();

  async function refresh() {
    setRefreshing(true);
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: myShiftKeys.all }),
      queryClient.invalidateQueries({ queryKey: ['cover'] }),
    ]);
    setRefreshing(false);
  }

  return (
    <ScrollView
      contentContainerStyle={{ padding: 16, gap: 16, paddingBottom: 32 }}
      refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => void refresh()} />}
    >
      {availability.data ? (
        availability.data.updatedAt ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Your availability"
            accessibilityHint="Opens your availability to change it"
            onPress={() => router.push('/availability')}
          >
            <Card style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
              <View style={{ flex: 1, gap: 2 }}>
                <Text style={{ fontSize: 16, fontWeight: '700', color: colors.ink }}>Your availability</Text>
                <Muted>Updated {dayLabel(availability.data.updatedAt.slice(0, 10))}</Muted>
              </View>
              <Text style={{ fontSize: 15, fontWeight: '600', color: colors.leaf }}>Update</Text>
            </Card>
          </Pressable>
        ) : (
          <Card style={{ backgroundColor: '#FFF2B8' }}>
            <Text style={{ fontSize: 17, fontWeight: '700', color: colors.ink }}>When can you work?</Text>
            <Muted>
              Tell us your usual week so you're rostered at times that suit you. It takes about a minute, one
              day at a time.
            </Muted>
            <Button label="Add your availability" onPress={() => router.push('/availability')} />
          </Card>
        )
      ) : null}

      <Segmented<Section>
        label="Section"
        value={section}
        onChange={setSection}
        options={[
          { value: 'shifts', label: 'My shifts' },
          { value: 'open', label: 'Open', count: open.data?.length },
          { value: 'cover', label: 'Cover', count: cover.data?.forMe.length },
          { value: 'hours', label: 'Hours' },
        ]}
      />

      {section === 'shifts' ? (
        <UpcomingShifts showPast={showPast} onShowPast={setShowPast} />
      ) : section === 'open' ? (
        <OpenShifts shifts={open.data} loading={open.isPending} />
      ) : section === 'cover' ? (
        <CoverRequests />
      ) : (
        <MyHours />
      )}
    </ScrollView>
  );
}

function UpcomingShifts({ showPast, onShowPast }: { showPast: boolean; onShowPast: (v: boolean) => void }) {
  const queryClient = useQueryClient();
  const from = addDays(today(), showPast ? -14 : 0);
  const to = addDays(today(), AHEAD_DAYS);
  const shifts = useQuery({
    queryKey: myShiftKeys.list(from, to),
    queryFn: () => api.myShifts.list({ from, to }),
  });
  const [busy, setBusy] = useState<string | null>(null);
  const [coverFor, setCoverFor] = useState<ShiftDto | null>(null);
  const cover = useCover();
  const openCover = new Map(
    (cover.data?.mine ?? [])
      .filter((r) => r.status === 'pending' || r.status === 'escalated')
      .map((r) => [r.shift.id, r]),
  );

  async function acknowledge(ids: string[]) {
    setBusy(ids.length === 1 ? (ids[0] ?? null) : 'all');
    try {
      await api.myShifts.acknowledge(ids);
      await queryClient.invalidateQueries({ queryKey: myShiftKeys.all });
      AccessibilityInfo.announceForAccessibility(
        ids.length === 1 ? 'Shift acknowledged' : `${ids.length} shifts acknowledged`,
      );
    } catch (err) {
      notify('Could not acknowledge', errorMessage(err, 'Please try again.'));
    } finally {
      setBusy(null);
    }
  }

  if (shifts.isPending) return <Loading />;
  const list = shifts.data ?? [];
  const now = Date.now();
  const toAck = list.filter((s) => needsAcknowledging(s, now));
  const ahead = list
    .filter((s) => new Date(s.startsAt).getTime() > now)
    .reduce((sum, s) => sum + s.minutes, 0);

  return (
    <View style={{ gap: 16 }}>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
        <Tag label={`${hoursLabel(ahead)} coming up`} />
        {toAck.length ? <Tag tone="lemon" label={`${toAck.length} to acknowledge`} /> : null}
      </View>
      {toAck.length > 1 ? (
        <Button
          label={`Acknowledge all ${toAck.length}`}
          busy={busy === 'all'}
          onPress={() => void acknowledge(toAck.map((s) => s.id))}
        />
      ) : null}
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 44 }}>
        <Text style={{ flex: 1, fontSize: 16, color: colors.ink }}>Show the last fortnight</Text>
        <Switch
          accessibilityLabel="Show the last fortnight"
          value={showPast}
          onValueChange={onShowPast}
          trackColor={{ true: colors.leaf }}
        />
      </View>

      {list.length === 0 ? (
        <EmptyState
          title="No shifts yet"
          body="When a roster with you on it is published, your shifts show up here and you'll get a notification."
        />
      ) : (
        byDate(list).map(([date, day]) => (
          <View key={date} style={{ gap: 8 }}>
            <SectionTitle>{relativeDay(date)}</SectionTitle>
            {day.map((s) => (
              <MyShiftCard
                key={s.id}
                shift={s}
                busy={busy === s.id}
                cover={openCover.get(s.id) ?? null}
                onAcknowledge={() => void acknowledge([s.id])}
                onCantWork={() => setCoverFor(s)}
              />
            ))}
          </View>
        ))
      )}
      <CoverSheet shift={coverFor} onClose={() => setCoverFor(null)} />
    </View>
  );
}

function MyShiftCard({
  shift,
  busy,
  cover,
  onAcknowledge,
  onCantWork,
}: {
  shift: ShiftDto;
  busy: boolean;
  cover: CoverRequestDto | null;
  onAcknowledge: () => void;
  onCantWork: () => void;
}) {
  const past = new Date(shift.endsAt).getTime() < Date.now();
  const started = new Date(shift.startsAt).getTime() <= Date.now();
  const needsAck = needsAcknowledging(shift);
  const details = [
    shift.assignee?.business ? `For ${shift.assignee.business.name}` : null,
    shift.assignee && shift.assignee.source !== 'allocated'
      ? ASSIGNMENT_SOURCE_LABELS[shift.assignee.source]
      : null,
  ].filter(Boolean);
  const credited =
    shift.assignee?.creditedShop && shift.assignee.creditedShop.id !== shift.shop?.id
      ? `Hours count towards ${shift.assignee.creditedShop.name}`
      : null;
  const status = past ? 'Done' : needsAck ? 'Not acknowledged yet' : 'Acknowledged';

  return (
    <Card
      style={[
        { gap: 10 },
        needsAck ? { borderLeftWidth: 5, borderLeftColor: colors.zest } : null,
        past ? { opacity: 0.7 } : null,
      ]}
    >
      <View
        accessible
        accessibilityLabel={[
          `${longDayLabel(shift.date)}, ${spokenRange(shift)}, ${hoursLabel(shift.minutes).replace('h', ' hours')}`,
          shiftPlace(shift),
          ...details,
          shift.notes,
          coworkersWords(shift.coworkers),
          credited,
          status,
        ]
          .filter(Boolean)
          .join('. ')}
        style={{ gap: 4 }}
      >
        <View style={{ flexDirection: 'row', alignItems: 'baseline', gap: 8 }}>
          <Text style={{ fontSize: 20, fontWeight: '700', color: colors.ink }}>
            {timeRangeLabel(shift.start, shift.end)}
          </Text>
          <Muted>{hoursLabel(shift.minutes)}</Muted>
        </View>
        <Text style={{ fontSize: 16, fontWeight: '600', color: colors.ink }}>{shiftPlace(shift)}</Text>
        {details.length ? <Muted>{details.join(' · ')}</Muted> : null}
        {shift.notes ? <Text style={{ fontSize: 15, color: colors.ink }}>{shift.notes}</Text> : null}
        {coworkersWords(shift.coworkers) ? <Muted>{coworkersWords(shift.coworkers)}</Muted> : null}
        {credited ? <Muted>{credited}</Muted> : null}
        {cover ? <Muted>{`${describeCover(cover, 'requester')} ${coverProgressWords(cover)}`}</Muted> : null}
      </View>
      {past ? (
        <Tag label="Done" />
      ) : needsAck ? (
        <Button label="Acknowledge" busy={busy} onPress={onAcknowledge} />
      ) : (
        <Tag tone="leaf" label="✓ Acknowledged" />
      )}
      {!started && !cover ? <Button label="Can't work it?" variant="secondary" onPress={onCantWork} /> : null}
    </Card>
  );
}

function OpenShifts({ shifts, loading }: { shifts: OpenShiftDto[] | undefined; loading: boolean }) {
  const queryClient = useQueryClient();
  const [busy, setBusy] = useState<string | null>(null);

  async function claim(s: OpenShiftDto) {
    setBusy(s.id);
    try {
      await api.shifts.claim(s.id);
      await queryClient.invalidateQueries({ queryKey: myShiftKeys.all });
      AccessibilityInfo.announceForAccessibility(`You're on ${longDayLabel(s.date)}, ${spokenRange(s)}`);
      notify("You're on", `${longDayLabel(s.date)}, ${timeRangeLabel(s.start, s.end)} at ${shiftPlace(s)}.`);
    } catch (err) {
      notify('Could not claim that shift', errorMessage(err, 'Please try again.'));
      await queryClient.invalidateQueries({ queryKey: myShiftKeys.open() });
    } finally {
      setBusy(null);
    }
  }

  const confirmClaim = async (s: OpenShiftDto) => {
    const ok = await confirm(
      'Claim this shift?',
      `${longDayLabel(s.date)}, ${timeRangeLabel(s.start, s.end)} at ${shiftPlace(s)}.${
        s.fit === 'available' ? '' : `\n\n${s.fitNote ?? 'This is outside your availability.'}`
      }`,
      'Claim',
    );
    if (ok) await claim(s);
  };

  if (loading) return <Loading />;
  if (!shifts?.length) {
    return (
      <EmptyState
        title="No open shifts right now"
        body="When a shift on a roster you can work needs someone, it appears here for you to claim."
      />
    );
  }
  return (
    <View style={{ gap: 12 }}>
      <Muted>First in gets the shift. Claiming it puts you on straight away.</Muted>
      {shifts.map((s) => {
        const fit = s.clash
          ? "You're already on at this time"
          : s.rules.length
            ? `Goes against a limit set for you: ${s.rules.join('; ')}`
            : s.fit === 'available'
              ? 'Fits your availability'
              : (s.fitNote ?? 'Outside your availability');
        return (
          <Card key={s.id} style={{ gap: 10 }}>
            <View
              accessible
              accessibilityLabel={[`${longDayLabel(s.date)}, ${spokenRange(s)}`, shiftPlace(s), s.notes, fit]
                .filter(Boolean)
                .join('. ')}
              style={{ gap: 4 }}
            >
              <Text style={{ fontSize: 17, fontWeight: '700', color: colors.ink }}>
                {relativeDay(s.date)}
              </Text>
              <Text style={{ fontSize: 20, fontWeight: '700', color: colors.ink }}>
                {timeRangeLabel(s.start, s.end)}{' '}
                <Text style={{ fontSize: 15, color: colors.muted }}>{hoursLabel(s.minutes)}</Text>
              </Text>
              <Text style={{ fontSize: 16, fontWeight: '600', color: colors.ink }}>{shiftPlace(s)}</Text>
              {s.notes ? <Text style={{ fontSize: 15, color: colors.ink }}>{s.notes}</Text> : null}
              <Tag tone={s.clash || s.rules.length || s.fit !== 'available' ? 'alert' : 'leaf'} label={fit} />
            </View>
            <Button
              label="Claim"
              accessibilityLabel={`Claim ${dayLabel(s.date)}, ${spokenRange(s)}`}
              busy={busy === s.id}
              disabled={s.clash || s.rules.length > 0 || !!busy}
              onPress={() => void confirmClaim(s)}
            />
          </Card>
        );
      })}
    </View>
  );
}

function MyHours() {
  const hours = useQuery({ queryKey: myShiftKeys.hours(), queryFn: api.myShifts.hours });
  if (hours.isPending) return <Loading />;
  if (!hours.data?.length) {
    return (
      <EmptyState
        title="No hours to show yet"
        body="Your required and rostered hours appear here once a block is set up at your shops."
      />
    );
  }
  return (
    <View style={{ gap: 12 }}>
      {hours.data.map((h) => {
        const done = percent(h.completedMinutes, h.requiredMinutes);
        const ahead = percent(h.completedMinutes + h.allocatedMinutes, h.requiredMinutes) - done;
        const remaining = h.requiredMinutes
          ? Math.max(0, h.requiredMinutes - h.completedMinutes - h.allocatedMinutes)
          : 0;
        return (
          <Card key={`${h.business.id}:${h.shop.id}`} style={{ gap: 10 }}>
            <View style={{ gap: 2 }}>
              <Text accessibilityRole="header" style={{ fontSize: 18, fontWeight: '700', color: colors.ink }}>
                {h.shop.name}
              </Text>
              <Muted>
                {h.business.name} · {h.block.name}, {dayLabel(h.block.startsOn)} to {dayLabel(h.block.endsOn)}
              </Muted>
            </View>
            {h.requiredMinutes ? (
              <>
                <Progress
                  done={done}
                  ahead={ahead}
                  label={`${done}% worked, ${done + ahead}% including rostered shifts`}
                />
                <HoursLine label="Required" value={hoursLabel(h.requiredMinutes)} />
                <HoursLine label="Worked" value={hoursLabel(h.completedMinutes)} />
                <HoursLine label="Rostered ahead" value={hoursLabel(h.allocatedMinutes)} />
                <HoursLine
                  label="Still to roster"
                  value={remaining ? hoursLabel(remaining) : 'All covered'}
                  good={!remaining}
                />
              </>
            ) : (
              <Muted>
                Required hours haven't been set for this block yet. {hoursLabel(h.completedMinutes)} worked so
                far.
              </Muted>
            )}
          </Card>
        );
      })}
    </View>
  );
}

function HoursLine({ label, value, good }: { label: string; value: string; good?: boolean }) {
  return (
    <View
      accessible
      accessibilityLabel={`${label}: ${value.replace(/(\d)h$/, '$1 hours')}`}
      style={{ flexDirection: 'row', justifyContent: 'space-between', minHeight: 24 }}
    >
      <Text style={{ fontSize: 16, color: colors.muted }}>{label}</Text>
      <Text style={{ fontSize: 16, fontWeight: '600', color: good ? colors.leaf : colors.ink }}>{value}</Text>
    </View>
  );
}
