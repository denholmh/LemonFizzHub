import {
  addDays,
  colors,
  dateRange,
  dayLabel,
  longDayLabel,
  type RosterDto,
  type ShiftDto,
  timeRangeLabel,
} from '@lemonfizz/shared';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import {
  AccessibilityInfo,
  Pressable,
  RefreshControl,
  ScrollView,
  type ScrollViewInstance,
  Text,
  View,
} from 'react-native';
import { api } from '../lib/api';
import { confirm, notify } from '../lib/confirm';
import { can, errorMessage, relativeDay, rosterKeys, shiftPlace, today } from '../lib/rostering';
import { useMe } from '../lib/session';
import { type SheetTarget, ShiftSheet } from './shiftSheet';
import { Button, Card, Chips, EmptyState, Heading, Loading, Muted, SectionTitle, Tag } from './ui';

/** The day strip runs from a week back to four weeks ahead. */
const BACK = 7;
const AHEAD = 27;
const CHIP_WIDTH = 58;
const CHIP_GAP = 8;

const weekdayFormat = new Intl.DateTimeFormat('en-AU', { weekday: 'short', timeZone: 'UTC' });
const weekdayShort = (date: string) => weekdayFormat.format(new Date(`${date}T00:00:00Z`));
const spokenRange = (s: ShiftDto) => timeRangeLabel(s.start, s.end).replace('–', ' to ');
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;
/** "today", "tomorrow" or "Sat 19 Dec", for button labels. */
function dayPhrase(date: string) {
  if (date === today()) return 'today';
  if (date === addDays(today(), 1)) return 'tomorrow';
  return dayLabel(date);
}

/**
 * Admins' roster on the phone: every roster, or one, a day at a time. Quick edits happen here:
 * add a shift, change its times, put someone on it, fill a day from opening hours and publish.
 * Roster settings, opening hours and blocks stay on the web.
 */
export function RosterDay() {
  const me = useMe();
  const queryClient = useQueryClient();
  const start = today();
  const from = addDays(start, -BACK);
  const to = addDays(start, AHEAD);
  const [date, setDate] = useState(start);
  const [rosterId, setRosterId] = useState<string>('all');
  const [sheet, setSheet] = useState<SheetTarget | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  const rosters = useQuery({ queryKey: rosterKeys.list(), queryFn: api.rosters.list });
  const shifts = useQuery({
    queryKey: rosterKeys.range(from, to),
    queryFn: () => api.shifts.list({ from, to }),
  });

  const allRosters = rosters.data ?? [];
  const roster = allRosters.find((r) => r.id === rosterId) ?? null;
  const manageable = allRosters.filter((r) => r.canManage);
  const inView = (shifts.data ?? []).filter((s) => rosterId === 'all' || s.roster.id === rosterId);
  const dayShifts = inView
    .filter((s) => s.date === date)
    .sort((a, b) => a.startsAt.localeCompare(b.startsAt));
  const managesShift = (s: ShiftDto) => can(me, 'roster.manage', s.shop?.id ?? null);
  const dayDrafts = dayShifts.filter((s) => s.status === 'draft' && managesShift(s));
  const aheadDrafts = inView.filter((s) => s.status === 'draft' && s.date >= start && managesShift(s));
  const unfilled = dayShifts.filter((s) => !s.assignee).length;
  const notAcked = dayShifts.filter(
    (s) => s.status === 'published' && s.assignee && !s.assignee.acknowledgedAt,
  ).length;
  const canAdd = roster ? roster.canManage : manageable.length > 0;

  const groups = new Map<string, ShiftDto[]>();
  for (const s of dayShifts) {
    const key = shiftPlace(s);
    groups.set(key, [...(groups.get(key) ?? []), s]);
  }

  function choose(next: string) {
    setDate(next);
    setMessage(null);
  }

  /** Publishes drafts roster by roster, so each person gets one notification per roster. */
  async function publish(drafts: ShiftDto[], rangeFrom: string, rangeTo: string, label: string) {
    const ok = await confirm(
      `Publish ${plural(drafts.length, 'shift')}?`,
      `${label}. Everyone on them is notified and asked to acknowledge. Unfilled shifts open for claiming are shown to vendors.`,
      'Publish',
    );
    if (!ok) return;
    setBusy('publish');
    setMessage(null);
    try {
      const ids = [...new Set(drafts.map((s) => s.roster.id))];
      let published = 0;
      let notified = 0;
      for (const id of ids) {
        const result = await api.rosters.publish(id, rangeFrom, rangeTo);
        published += result.published;
        notified += result.notified;
      }
      await queryClient.invalidateQueries({ queryKey: rosterKeys.all });
      const done = `${plural(published, 'shift')} published. ${
        notified
          ? `${plural(notified, 'person')} notified.`.replace('persons', 'people')
          : 'No one to notify.'
      }`;
      setMessage(done);
      AccessibilityInfo.announceForAccessibility(done);
    } catch (err) {
      notify('Could not publish', errorMessage(err, 'Please try again.'));
    } finally {
      setBusy(null);
    }
  }

  async function fill(r: RosterDto, rangeFrom: string, rangeTo: string) {
    setBusy(rangeFrom === rangeTo ? 'fill-day' : 'fill-weeks');
    setMessage(null);
    try {
      const result = await api.rosters.fill(r.id, rangeFrom, rangeTo);
      await queryClient.invalidateQueries({ queryKey: rosterKeys.all });
      const done = result.created
        ? `${plural(result.created, 'draft shift')} added from ${r.name}'s opening hours. Put people on them, then publish.`
        : rangeFrom === rangeTo
          ? `${r.name} is closed that day, or already has shifts.`
          : 'Every open day already has shifts.';
      setMessage(done);
      AccessibilityInfo.announceForAccessibility(done);
    } catch (err) {
      notify('Could not fill from opening hours', errorMessage(err, 'Please try again.'));
    } finally {
      setBusy(null);
    }
  }

  return (
    <View style={{ flex: 1 }}>
      <ScrollView
        contentContainerStyle={{ padding: 16, gap: 16, paddingBottom: 32 }}
        refreshControl={
          <RefreshControl
            refreshing={shifts.isRefetching}
            onRefresh={() => void queryClient.invalidateQueries({ queryKey: rosterKeys.all })}
          />
        }
      >
        {allRosters.length > 1 ? (
          <Chips
            label="Roster"
            value={rosterId}
            onChange={(v) => {
              setRosterId(v);
              setMessage(null);
            }}
            options={[
              { value: 'all', label: 'All rosters' },
              ...allRosters.map((r) => ({ value: r.id, label: r.name })),
            ]}
          />
        ) : null}

        <DayStrip days={dateRange(from, to)} selected={date} shifts={inView} onSelect={choose} />

        <View style={{ gap: 8 }}>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
            <View style={{ flex: 1 }}>
              <Heading>{relativeDay(date)}</Heading>
            </View>
            {date !== start ? (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Back to today"
                onPress={() => choose(start)}
                style={{ minHeight: 44, justifyContent: 'center', paddingHorizontal: 4 }}
              >
                <Text style={{ fontSize: 16, fontWeight: '600', color: colors.leaf }}>Today</Text>
              </Pressable>
            ) : null}
          </View>
          {dayShifts.length ? (
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
              <Tag label={plural(dayShifts.length, 'shift')} />
              {unfilled ? <Tag tone="alert" label={`${unfilled} unfilled`} /> : null}
              {notAcked ? <Tag tone="lemon" label={`${notAcked} not acknowledged`} /> : null}
              {dayDrafts.length ? <Tag label={plural(dayDrafts.length, 'draft')} /> : null}
            </View>
          ) : null}
        </View>

        {message ? (
          <Card style={{ borderLeftWidth: 5, borderLeftColor: colors.leaf }}>
            <Text style={{ fontSize: 16, color: colors.ink }}>{message}</Text>
          </Card>
        ) : null}

        {dayDrafts.length ? (
          <Button
            label={`Publish ${plural(dayDrafts.length, 'draft')} for ${dayPhrase(date)}`}
            busy={busy === 'publish'}
            disabled={!!busy}
            onPress={() =>
              void publish(dayDrafts, date, date, `${longDayLabel(date)}${roster ? `, ${roster.name}` : ''}`)
            }
          />
        ) : null}

        {shifts.isPending ? (
          <Loading />
        ) : dayShifts.length === 0 ? (
          <EmptyState
            title="No shifts"
            body={`Nothing is rostered${roster ? ` on ${roster.name}` : ''} for ${longDayLabel(date)}.`}
          />
        ) : (
          [...groups.entries()].map(([place, list]) => (
            <View key={place} style={{ gap: 8 }}>
              <SectionTitle>{place}</SectionTitle>
              <Card style={{ gap: 0, paddingVertical: 4 }}>
                {list.map((s, i) => (
                  <RosterRow key={s.id} shift={s} first={i === 0} onPress={() => setSheet({ shift: s })} />
                ))}
              </Card>
            </View>
          ))
        )}

        {canAdd ? (
          <Button
            variant="secondary"
            label={roster ? `Add a shift to ${roster.name}` : 'Add a shift'}
            disabled={!!busy}
            onPress={() => setSheet({ date, rosterId: roster?.id ?? null })}
          />
        ) : null}

        {roster?.canManage && roster.shop ? (
          <Card style={{ gap: 10 }}>
            <SectionTitle>Fill from opening hours</SectionTitle>
            <Muted>
              Adds empty draft shifts for each person {roster.shop.name} needs on days that have none yet.
            </Muted>
            <Button
              variant="secondary"
              label={`Fill ${dayPhrase(date)}`}
              busy={busy === 'fill-day'}
              disabled={!!busy || dayShifts.length > 0 || date < start}
              onPress={() => void fill(roster, date, date)}
            />
            <Button
              variant="secondary"
              label="Fill the next 4 weeks"
              busy={busy === 'fill-weeks'}
              disabled={!!busy}
              onPress={() => void fill(roster, start, to)}
            />
          </Card>
        ) : rosterId === 'all' && manageable.some((r) => r.shop) ? (
          <Muted>Choose a shop above to fill days from its opening hours.</Muted>
        ) : null}

        {aheadDrafts.length > dayDrafts.length ? (
          <Button
            variant="secondary"
            label={`Publish all ${plural(aheadDrafts.length, 'draft')} in the next 4 weeks`}
            busy={busy === 'publish'}
            disabled={!!busy}
            onPress={() =>
              void publish(
                aheadDrafts,
                start,
                to,
                `Every draft from today to ${longDayLabel(to)}${roster ? ` on ${roster.name}` : ''}`,
              )
            }
          />
        ) : null}

        <Muted>Roster settings, opening hours, blocks and the week view are on the web.</Muted>
      </ScrollView>

      <ShiftSheet
        target={sheet}
        rosters={roster ? (roster.canManage ? [roster] : []) : manageable}
        onClose={() => setSheet(null)}
      />
    </View>
  );
}

/** A sideways strip of days showing how full each is, like the mockup's owner roster. */
function DayStrip({
  days,
  selected,
  shifts,
  onSelect,
}: {
  days: string[];
  selected: string;
  shifts: ShiftDto[];
  onSelect: (date: string) => void;
}) {
  const ref = useRef<ScrollViewInstance>(null);
  const [width, setWidth] = useState(0);
  const now = today();

  useEffect(() => {
    const index = days.indexOf(selected);
    if (index < 0 || !width) return;
    const x = index * (CHIP_WIDTH + CHIP_GAP) - (width - CHIP_WIDTH) / 2 + 16;
    ref.current?.scrollTo({ x: Math.max(0, x), animated: true });
  }, [selected, width, days]);

  return (
    <ScrollView
      ref={ref}
      horizontal
      showsHorizontalScrollIndicator={false}
      accessibilityLabel="Days"
      onLayout={(e) => setWidth(e.nativeEvent.layout.width)}
      style={{ marginHorizontal: -16, flexGrow: 0 }}
      contentContainerStyle={{ gap: CHIP_GAP, paddingHorizontal: 16 }}
    >
      {days.map((d) => {
        const day = shifts.filter((s) => s.date === d);
        const filled = day.filter((s) => s.assignee).length;
        const drafts = day.filter((s) => s.status === 'draft').length;
        const isSelected = d === selected;
        const short = day.length > 0 && filled < day.length;
        return (
          <Pressable
            key={d}
            accessibilityRole="button"
            accessibilityState={{ selected: isSelected }}
            accessibilityLabel={[
              d === now ? `Today, ${longDayLabel(d)}` : longDayLabel(d),
              day.length ? `${filled} of ${plural(day.length, 'shift')} filled` : 'No shifts',
              drafts ? plural(drafts, 'draft') : null,
            ]
              .filter(Boolean)
              .join(', ')}
            onPress={() => onSelect(d)}
            style={{
              width: CHIP_WIDTH,
              paddingVertical: 8,
              borderRadius: 14,
              alignItems: 'center',
              gap: 2,
              backgroundColor: isSelected ? colors.lemon : colors.white,
              borderWidth: 2,
              borderColor: d === now && !isSelected ? colors.leaf : 'transparent',
              opacity: d < now && !isSelected ? 0.65 : 1,
            }}
          >
            <Text style={{ fontSize: 13, color: colors.muted }}>{weekdayShort(d)}</Text>
            <Text style={{ fontSize: 20, fontWeight: '700', color: colors.ink }}>{Number(d.slice(8))}</Text>
            <Text
              style={{
                fontSize: 12,
                fontWeight: '700',
                color: day.length === 0 ? colors.muted : short ? colors.alert : colors.leaf,
              }}
            >
              {day.length ? `${filled}/${day.length}` : '–'}
            </Text>
            <View
              style={{
                width: 6,
                height: 6,
                borderRadius: 3,
                backgroundColor: drafts ? colors.zest : 'transparent',
              }}
            />
          </Pressable>
        );
      })}
    </ScrollView>
  );
}

function RosterRow({ shift: s, first, onPress }: { shift: ShiftDto; first: boolean; onPress: () => void }) {
  const who = s.assignee ? s.assignee.user.name : s.open ? 'Open shift' : 'No one yet';
  const flags = [
    s.status === 'draft' ? 'Draft' : null,
    s.status === 'published' && s.assignee && !s.assignee.acknowledgedAt ? 'Not acknowledged' : null,
    ...(s.warnings ?? []).map((w) => w.message),
  ].filter((f): f is string => !!f);
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={[spokenRange(s), who, s.assignee?.business?.name, ...flags]
        .filter(Boolean)
        .join('. ')}
      accessibilityHint="Opens the shift to change it"
      onPress={onPress}
      style={({ pressed }) => ({
        flexDirection: 'row',
        alignItems: 'center',
        gap: 12,
        paddingVertical: 10,
        minHeight: 56,
        borderTopWidth: first ? 0 : 1,
        borderTopColor: '#EFE8D2',
        opacity: pressed ? 0.6 : 1,
      })}
    >
      <Text style={{ width: 96, fontSize: 15, fontWeight: '700', color: colors.ink }}>
        {timeRangeLabel(s.start, s.end)}
      </Text>
      <View style={{ flex: 1, gap: 4 }}>
        <Text style={{ fontSize: 16, fontWeight: '600', color: s.assignee ? colors.ink : colors.alert }}>
          {who}
        </Text>
        {s.assignee?.business ? <Muted>{s.assignee.business.name}</Muted> : null}
        {flags.length ? (
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
            {flags.map((f) => (
              <Tag
                key={f}
                label={f}
                tone={f === 'Draft' ? 'plain' : f === 'Not acknowledged' ? 'lemon' : 'alert'}
              />
            ))}
          </View>
        ) : null}
      </View>
      <Text importantForAccessibility="no" style={{ fontSize: 22, color: colors.muted }}>
        ›
      </Text>
    </Pressable>
  );
}
