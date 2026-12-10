import { ApiError } from '@lemonfizz/client';
import {
  ASSIGNMENT_SOURCE_LABELS,
  addDays,
  type CandidateDto,
  colors,
  dayLabel,
  hoursLabel,
  longDayLabel,
  MAX_SHIFT_MINUTES,
  minutesOf,
  type RosterDto,
  type ShiftDto,
  timeOf,
  timeRangeLabel,
} from '@lemonfizz/shared';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { AccessibilityInfo, Modal, Pressable, ScrollView, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { api } from '../lib/api';
import { confirm } from '../lib/confirm';
import {
  can,
  errorMessage,
  LAST_MINUTE,
  rosterKeys,
  STEP,
  shiftPlace,
  spokenTime,
  stepEarlier,
  stepLater,
  today,
} from '../lib/rostering';
import { useMe } from '../lib/session';
import { Button, Card, Choices, Field, Loading, Muted, SectionTitle, Stepper, Tag, ToggleRow } from './ui';

/** What the sheet is showing: an existing shift, or a new one on a day. */
export type SheetTarget = { shift: ShiftDto } | { date: string; rosterId: string | null };

const FIT_LABEL: Record<CandidateDto['fit'], string> = {
  available: 'Available',
  outside_window: 'Outside their hours',
  unavailable: 'Unavailable',
};

const announce = (message: string) => AccessibilityInfo.announceForAccessibility(message);

/** "Today", "Tomorrow" or "Sat 14 Dec": short enough for a stepper. */
function shortDay(date: string) {
  const now = today();
  if (date === now) return 'Today';
  if (date === addDays(now, 1)) return 'Tomorrow';
  if (date === addDays(now, -1)) return 'Yesterday';
  return dayLabel(date);
}

/**
 * Add a shift, or change one: day and times, notes, open for claiming, who's on (ranked by
 * availability and hours, like the web builder), and delete or cancel.
 */
export function ShiftSheet({
  target,
  rosters,
  onClose,
}: {
  target: SheetTarget | null;
  /** Rosters the admin can add shifts to. */
  rosters: RosterDto[];
  onClose: () => void;
}) {
  const me = useMe();
  const insets = useSafeAreaInsets();
  const queryClient = useQueryClient();
  // After adding, the sheet switches to the new shift so someone can be put on it.
  const [shift, setShift] = useState<ShiftDto | null>(null);
  const [rosterId, setRosterId] = useState('');
  const [date, setDate] = useState(today);
  const [start, setStart] = useState('09:00');
  const [end, setEnd] = useState('13:00');
  const [notes, setNotes] = useState('');
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  function adopt(s: ShiftDto | null) {
    setShift(s);
    if (!s) return;
    setDate(s.date);
    setStart(s.start);
    setEnd(s.end);
    setNotes(s.notes ?? '');
    setOpen(s.open);
  }

  // biome-ignore lint/correctness/useExhaustiveDependencies: reset only when a different target opens
  useEffect(() => {
    if (!target) return;
    setError(null);
    setBusy(null);
    if ('shift' in target) {
      adopt(target.shift);
      setRosterId(target.shift.roster.id);
    } else {
      adopt(null);
      setRosterId(target.rosterId ?? (rosters.length === 1 ? (rosters[0]?.id ?? '') : ''));
      setDate(target.date);
      setStart('09:00');
      setEnd('13:00');
      setNotes('');
      setOpen(false);
    }
  }, [target]);

  const shopId = shift
    ? (shift.shop?.id ?? null)
    : (rosters.find((r) => r.id === rosterId)?.shop?.id ?? null);
  const canManage = shift ? can(me, 'roster.manage', shopId) : rosters.length > 0;
  const startMin = minutesOf(start);
  const endMin = minutesOf(end);
  const length = endMin - startMin;
  const changed =
    !shift ||
    shift.date !== date ||
    shift.start !== start ||
    shift.end !== end ||
    (shift.notes ?? '') !== notes.trim() ||
    shift.open !== open;

  const refresh = () => queryClient.invalidateQueries({ queryKey: rosterKeys.all });

  async function save() {
    if (!shift && !rosterId) {
      setError('Choose which roster the shift is on.');
      return;
    }
    setBusy('save');
    setError(null);
    try {
      const body = { date, start, end, notes: notes.trim() || null, open };
      const next = shift
        ? await api.shifts.update(shift.id, body)
        : await api.rosters.createShift(rosterId, body);
      adopt(next);
      await refresh();
      announce(
        shift
          ? next.status === 'published' && next.assignee
            ? `Shift updated. ${next.assignee.user.name} has been told.`
            : 'Shift updated'
          : "Shift added as a draft. Choose who's on it.",
      );
    } catch (err) {
      setError(errorMessage(err, 'Could not save the shift.'));
    } finally {
      setBusy(null);
    }
  }

  async function remove() {
    if (!shift) return;
    const draft = shift.status === 'draft';
    const ok = await confirm(
      draft ? 'Delete this shift?' : 'Cancel this shift?',
      draft
        ? `${longDayLabel(shift.date)}, ${timeRangeLabel(shift.start, shift.end)} on ${shiftPlace(shift)}.`
        : `${longDayLabel(shift.date)}, ${timeRangeLabel(shift.start, shift.end)}.${
            shift.assignee ? ` ${shift.assignee.user.name} will be told it's cancelled.` : ''
          }`,
      draft ? 'Delete' : 'Cancel shift',
      { destructive: true, cancel: 'Keep it' },
    );
    if (!ok) return;
    setBusy('remove');
    setError(null);
    try {
      await api.shifts.remove(shift.id);
      await refresh();
      announce(draft ? 'Shift deleted' : 'Shift cancelled');
      onClose();
    } catch (err) {
      setError(errorMessage(err, 'Could not remove the shift.'));
      setBusy(null);
    }
  }

  const title = !target
    ? ''
    : shift
      ? `${shortDay(shift.date)}, ${timeRangeLabel(shift.start, shift.end)}`
      : 'New shift';

  return (
    <Modal visible={!!target} animationType="slide" presentationStyle="pageSheet" onRequestClose={onClose}>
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
            {title}
          </Text>
          <View style={{ minWidth: 72 }} />
        </View>

        <ScrollView
          keyboardShouldPersistTaps="handled"
          contentContainerStyle={{ padding: 16, gap: 16, paddingBottom: 32 + insets.bottom }}
        >
          {shift ? (
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
              <Tag
                tone={shift.status === 'draft' ? 'lemon' : 'leaf'}
                label={shift.status === 'draft' ? 'Draft' : 'Published'}
              />
              <Tag label={hoursLabel(shift.minutes)} />
              <Tag label={shiftPlace(shift)} />
              {shift.locked ? <Tag label="Locked" /> : null}
            </View>
          ) : rosters.length > 1 ? (
            <Choices
              label="Roster"
              value={rosterId}
              onChange={setRosterId}
              options={rosters.map((r) => ({
                value: r.id,
                label: r.name,
                hint: r.kind === 'custom' ? (r.venue ?? 'Event roster') : undefined,
              }))}
            />
          ) : rosters[0] ? (
            <Muted>On {rosters[0].name}</Muted>
          ) : null}

          {canManage ? (
            <Card style={{ gap: 14 }}>
              <Stepper
                label="Day"
                valueLabel={shortDay(date)}
                decrementLabel="Day before"
                incrementLabel="Day after"
                onDecrement={() => setDate(addDays(date, -1))}
                onIncrement={() => setDate(addDays(date, 1))}
              />
              <Stepper
                label="Starts"
                valueLabel={spokenTime(start)}
                decrementLabel="Start earlier"
                incrementLabel="Start later"
                canDecrement={startMin > 0}
                canIncrement={stepLater(startMin) + length <= LAST_MINUTE}
                onDecrement={() => {
                  const next = stepEarlier(startMin);
                  setStart(timeOf(next));
                  setEnd(timeOf(next + length));
                }}
                onIncrement={() => {
                  const next = stepLater(startMin);
                  setStart(timeOf(next));
                  setEnd(timeOf(next + length));
                }}
              />
              <Stepper
                label="Ends"
                decrementLabel="End earlier"
                incrementLabel="End later"
                valueLabel={`${spokenTime(end)}, ${hoursLabel(length).replace('h', ' hours')}`}
                canDecrement={stepEarlier(endMin) >= startMin + STEP}
                canIncrement={
                  stepLater(endMin) <= LAST_MINUTE && stepLater(endMin) - startMin <= MAX_SHIFT_MINUTES
                }
                onDecrement={() => setEnd(timeOf(Math.max(startMin + STEP, stepEarlier(endMin))))}
                onIncrement={() => setEnd(timeOf(stepLater(endMin)))}
              />
              <Muted>Changing the start moves the whole shift; the end changes how long it is.</Muted>
            </Card>
          ) : shift ? (
            <Card>
              <Text style={{ fontSize: 20, fontWeight: '700', color: colors.ink }}>
                {timeRangeLabel(shift.start, shift.end)}
              </Text>
              <Muted>{longDayLabel(shift.date)}</Muted>
              {shift.notes ? <Text style={{ fontSize: 16, color: colors.ink }}>{shift.notes}</Text> : null}
            </Card>
          ) : null}

          {canManage ? (
            <>
              <Field
                label="Notes (optional)"
                value={notes}
                onChangeText={setNotes}
                placeholder="e.g. Set up from 8:30am"
                maxLength={500}
                multiline
              />
              {shift?.assignee ? null : (
                <ToggleRow
                  label="Open for claiming"
                  hint="While nobody is on it, vendors who can work this roster see it in Open shifts once it's published."
                  value={open}
                  onChange={setOpen}
                />
              )}
              {error ? (
                <Text accessibilityLiveRegion="polite" style={{ color: colors.alert, fontSize: 15 }}>
                  {error}
                </Text>
              ) : null}
              <Button
                label={shift ? 'Save changes' : 'Add shift'}
                busy={busy === 'save'}
                disabled={!changed || !!busy}
                onPress={() => void save()}
              />
            </>
          ) : null}

          {shift ? (
            <Assignment shift={shift} canManage={canManage} onChanged={adopt} />
          ) : canManage ? (
            <Muted>
              Add the shift first, then choose who's on it from people ranked by availability and hours.
            </Muted>
          ) : null}

          {shift && canManage ? (
            <Button
              variant="secondary"
              label={shift.status === 'draft' ? 'Delete shift' : 'Cancel shift'}
              busy={busy === 'remove'}
              disabled={!!busy}
              onPress={() => void remove()}
            />
          ) : null}
        </ScrollView>
      </View>
    </Modal>
  );
}

function Assignment({
  shift,
  canManage,
  onChanged,
}: {
  shift: ShiftDto;
  canManage: boolean;
  onChanged: (s: ShiftDto) => void;
}) {
  const me = useMe();
  const queryClient = useQueryClient();
  const [query, setQuery] = useState('');
  const [reopen, setReopen] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [conflict, setConflict] = useState<{
    candidate: CandidateDto;
    message: string;
    canOverride: boolean;
  } | null>(null);
  const canOverride = can(me, 'roster.assign_override', shift.shop?.id ?? null);
  const lockedPublished = shift.status === 'published' && !!shift.assignee && !canOverride;

  const candidates = useQuery({
    queryKey: rosterKeys.candidates(shift.id),
    queryFn: () => api.shifts.candidates(shift.id),
    enabled: canManage,
  });

  // biome-ignore lint/correctness/useExhaustiveDependencies: reset when a different shift opens
  useEffect(() => {
    setConflict(null);
    setError(null);
    setQuery('');
  }, [shift.id]);

  async function after(next: ShiftDto, message: string) {
    onChanged(next);
    announce(message);
    await queryClient.invalidateQueries({ queryKey: rosterKeys.all });
  }

  async function assign(c: CandidateDto, override = false) {
    setBusy(c.user.id);
    setError(null);
    try {
      const next = await api.shifts.assign(shift.id, { userId: c.user.id, override });
      setConflict(null);
      await after(
        next,
        next.status === 'published'
          ? `${c.user.name} is on and has been notified`
          : `${c.user.name} is on this draft shift`,
      );
    } catch (err) {
      if (err instanceof ApiError && err.body.error === 'availability_conflict') {
        const details = err.body.details as { canOverride?: boolean } | undefined;
        setConflict({ candidate: c, message: err.body.message, canOverride: !!details?.canOverride });
        announce(err.body.message);
      } else {
        setError(errorMessage(err, 'Could not put them on this shift.'));
      }
    } finally {
      setBusy(null);
    }
  }

  async function unassign() {
    setBusy('unassign');
    setError(null);
    try {
      const next = await api.shifts.unassign(shift.id, reopen);
      await after(next, reopen ? 'Taken off and opened for claiming' : 'Taken off the shift');
    } catch (err) {
      setError(errorMessage(err, 'Could not take them off the shift.'));
    } finally {
      setBusy(null);
    }
  }

  const q = query.trim().toLowerCase();
  const all = (candidates.data ?? []).filter((c) => c.user.id !== shift.assignee?.user.id);
  const list = all.filter(
    (c) => !q || `${c.user.name} ${c.businesses.map((b) => b.name).join(' ')}`.toLowerCase().includes(q),
  );
  const a = shift.assignee;

  return (
    <View style={{ gap: 12 }}>
      <SectionTitle>Who's on</SectionTitle>
      {a ? (
        <Card style={{ gap: 10 }}>
          <View
            accessible
            accessibilityLabel={[
              a.user.name,
              a.business?.name,
              shift.status === 'published'
                ? a.acknowledgedAt
                  ? 'Acknowledged'
                  : 'Not acknowledged yet'
                : null,
              ...(shift.warnings ?? []).map((w) => w.message),
            ]
              .filter(Boolean)
              .join('. ')}
            style={{ gap: 4 }}
          >
            <Text style={{ fontSize: 18, fontWeight: '700', color: colors.ink }}>{a.user.name}</Text>
            <Muted>
              {a.business?.name ?? 'No business'} · {ASSIGNMENT_SOURCE_LABELS[a.source]}
            </Muted>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
              {shift.status === 'published' ? (
                a.acknowledgedAt ? (
                  <Tag tone="leaf" label="✓ Acknowledged" />
                ) : (
                  <Tag tone="lemon" label="Not acknowledged yet" />
                )
              ) : null}
              {(shift.warnings ?? []).map((w) => (
                <Tag key={w.kind} tone="alert" label={w.message} />
              ))}
            </View>
          </View>
          {canManage && !lockedPublished ? (
            <>
              <ToggleRow label="Open it for claiming" value={reopen} onChange={setReopen} />
              <Button
                variant="secondary"
                label="Take off shift"
                accessibilityLabel={`Take ${a.user.name} off this shift`}
                busy={busy === 'unassign'}
                disabled={!!busy}
                onPress={() => void unassign()}
              />
            </>
          ) : null}
          {canManage && lockedPublished ? (
            <Muted>
              This shift is published. Changing who's on it needs the Override allocations permission, or the
              vendor can arrange a swap.
            </Muted>
          ) : null}
        </Card>
      ) : (
        <Muted>{shift.open ? 'Nobody yet. Vendors can claim it once published.' : 'Nobody yet.'}</Muted>
      )}

      {conflict ? (
        <Card style={{ gap: 10, borderLeftWidth: 5, borderLeftColor: colors.alert }}>
          <Text accessibilityLiveRegion="polite" style={{ fontSize: 16, color: colors.ink }}>
            {conflict.message}
          </Text>
          {conflict.canOverride ? (
            <>
              <Button
                label="Assign anyway"
                busy={busy === conflict.candidate.user.id}
                disabled={!!busy}
                onPress={() => void assign(conflict.candidate, true)}
              />
              <Button variant="secondary" label="Choose someone else" onPress={() => setConflict(null)} />
            </>
          ) : (
            <Muted>Only an admin with Override allocations can roster them outside their availability.</Muted>
          )}
        </Card>
      ) : null}
      {error ? (
        <Text accessibilityLiveRegion="polite" style={{ color: colors.alert, fontSize: 15 }}>
          {error}
        </Text>
      ) : null}

      {canManage && !lockedPublished ? (
        <>
          <SectionTitle>{a ? 'Swap to someone else' : 'Suggested people'}</SectionTitle>
          {all.length > 8 ? (
            <Field
              label="Search people"
              value={query}
              onChangeText={setQuery}
              placeholder="Name or business"
              autoCorrect={false}
            />
          ) : null}
          {candidates.isPending ? (
            <Loading />
          ) : list.length === 0 ? (
            <Muted>{q ? 'No one matches.' : 'No one else can be rostered here yet.'}</Muted>
          ) : (
            <Card style={{ gap: 0, paddingVertical: 4 }}>
              {list.slice(0, q ? 30 : 8).map((c, i) => (
                <CandidateRow
                  key={c.user.id}
                  c={c}
                  first={i === 0}
                  busy={busy === c.user.id}
                  disabled={!!busy}
                  onAssign={() => void assign(c)}
                />
              ))}
            </Card>
          )}
        </>
      ) : null}
    </View>
  );
}

function CandidateRow({
  c,
  first,
  busy,
  disabled,
  onAssign,
}: {
  c: CandidateDto;
  first: boolean;
  busy: boolean;
  disabled: boolean;
  onAssign: () => void;
}) {
  const fit = c.clash
    ? `On ${c.clash.roster} ${timeRangeLabel(c.clash.start, c.clash.end)}`
    : c.availabilityMissing
      ? 'No availability entered'
      : `${FIT_LABEL[c.fit]}${c.fit !== 'available' && c.fitNote ? `: ${c.fitNote}` : ''}`;
  const hours = c.hours?.requiredMinutes
    ? `${hoursLabel(c.hours.allocatedMinutes)} of ${hoursLabel(c.hours.requiredMinutes)} this block`
    : null;
  const business = c.businesses.map((b) => b.name).join(', ') || 'No business';
  const rules = c.rules.length
    ? `Breaks their rule${c.rules.length === 1 ? '' : 's'}: ${c.rules.join('; ')}`
    : null;
  return (
    <View
      style={{
        flexDirection: 'row',
        alignItems: 'center',
        gap: 12,
        paddingVertical: 10,
        borderTopWidth: first ? 0 : 1,
        borderTopColor: '#EFE8D2',
      }}
    >
      <View
        accessible
        accessibilityLabel={[
          c.user.name,
          business,
          hours,
          fit,
          rules,
          c.hasAccess ? null : "Doesn't trade here",
        ]
          .filter(Boolean)
          .join('. ')}
        style={{ flex: 1, gap: 4 }}
      >
        <Text style={{ fontSize: 16, fontWeight: '600', color: colors.ink }}>{c.user.name}</Text>
        <Muted>{hours ? `${business} · ${hours}` : business}</Muted>
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
          <Tag
            tone={
              c.clash || (!c.availabilityMissing && c.fit !== 'available')
                ? 'alert'
                : c.availabilityMissing
                  ? 'plain'
                  : 'leaf'
            }
            label={fit}
          />
          {rules ? <Tag tone="alert" label={rules} /> : null}
          {c.hasAccess ? null : <Tag label="Doesn't trade here" />}
        </View>
      </View>
      <View style={{ width: 104 }}>
        <Button
          variant={c.clash ? 'secondary' : 'primary'}
          label={c.clash ? 'Busy' : 'Assign'}
          accessibilityLabel={c.clash ? `${c.user.name} is busy` : `Assign ${c.user.name}`}
          busy={busy}
          disabled={!!c.clash || disabled}
          onPress={onAssign}
        />
      </View>
    </View>
  );
}
