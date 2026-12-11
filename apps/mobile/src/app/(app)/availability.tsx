import {
  type AvailabilityDto,
  type AvailabilityMode,
  addDays,
  colors,
  dayLabel,
  longDayLabel,
  WEEKDAY_NAMES,
  WEEKDAYS,
  type Weekday,
} from '@lemonfizz/shared';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { router } from 'expo-router';
import { useEffect, useRef, useState } from 'react';
import {
  AccessibilityInfo,
  Alert,
  Pressable,
  ScrollView,
  type ScrollViewInstance,
  Text,
  View,
} from 'react-native';
import {
  type DateWindow,
  describe,
  TimeWindow,
  toDates,
  toRequest,
  toWeekly,
  type WeeklyDraft,
  type Window,
} from '../../components/availability';
import { LimitsSection } from '../../components/limits';
import {
  Button,
  Card,
  Choices,
  EmptyState,
  Field,
  Heading,
  Loading,
  Muted,
  Progress,
  SectionTitle,
  Stepper,
  styles,
} from '../../components/ui';
import { api } from '../../lib/api';
import { errorMessage, myShiftKeys, today, useAvailability } from '../../lib/rostering';

/**
 * When the person can work: their usual week plus particular dates. Opens as a guided,
 * one-question-at-a-time flow the first time (and on request), otherwise as an editable list.
 */
export default function AvailabilityScreen() {
  const availability = useAvailability();
  if (availability.isPending) return <Loading />;
  if (!availability.data) {
    return (
      <EmptyState
        title="Couldn't load your availability"
        body="Check your connection, then pull down on My shifts to try again."
      />
    );
  }
  return <Editor initial={availability.data} />;
}

const DAY_STEPS = WEEKDAYS.length;
const DATES_STEP = DAY_STEPS;
const NOTE_STEP = DAY_STEPS + 1;
const REVIEW_STEP = DAY_STEPS + 2;
const STEP_COUNT = REVIEW_STEP + 1;

const dayName = (d: Weekday) => WEEKDAY_NAMES[d - 1] ?? '';

function Editor({ initial }: { initial: AvailabilityDto }) {
  const queryClient = useQueryClient();
  const asked = useQuery({
    queryKey: ['availability-requests', 'mine'],
    queryFn: api.availabilityRequests.mine,
  });
  const scroll = useRef<ScrollViewInstance>(null);
  const [weekly, setWeekly] = useState<WeeklyDraft>(() => toWeekly(initial));
  const [dates, setDates] = useState<DateWindow[]>(() => toDates(initial));
  const [note, setNote] = useState(initial.note ?? '');
  /** null shows the list; a number is the step of the guided flow. */
  const [step, setStep] = useState<number | null>(initial.updatedAt ? null : 0);
  const [busy, setBusy] = useState(false);

  const setDay = (d: Weekday, w: Window) => setWeekly((prev) => ({ ...prev, [d]: w }));

  useEffect(() => {
    scroll.current?.scrollTo({ y: 0, animated: false });
    if (step !== null) AccessibilityInfo.announceForAccessibility(stepTitle(step));
  }, [step]);

  async function save() {
    const seen = new Set<string>();
    for (const d of dates) {
      if (seen.has(d.date)) {
        Alert.alert('Check your dates', `${longDayLabel(d.date)} is in the list twice. Remove one of them.`);
        return;
      }
      seen.add(d.date);
    }
    setBusy(true);
    try {
      const saved = await api.availability.save(toRequest(weekly, dates, note));
      queryClient.setQueryData(myShiftKeys.availability(), saved);
      await queryClient.invalidateQueries({ queryKey: myShiftKeys.open() });
      await queryClient.invalidateQueries({ queryKey: ['availability-requests'] });
      AccessibilityInfo.announceForAccessibility('Availability saved');
      if (router.canGoBack()) router.back();
      else router.replace('/shifts');
    } catch (err) {
      Alert.alert('Could not save', errorMessage(err, 'Please try again.'));
    } finally {
      setBusy(false);
    }
  }

  const dateEditors = <DatesEditor dates={dates} onChange={setDates} />;

  if (step === null) {
    return (
      <ScrollView
        ref={scroll}
        contentContainerStyle={{ padding: 16, gap: 16, paddingBottom: 40 }}
        keyboardShouldPersistTaps="handled"
        automaticallyAdjustKeyboardInsets
      >
        {asked.data?.length ? (
          <Card style={{ gap: 4, borderLeftWidth: 5, borderLeftColor: colors.zest }}>
            <Text style={{ fontSize: 16, color: colors.ink }}>
              {asked.data
                .map((r) => `${r.shop.name} asked you to check this by ${dayLabel(r.dueOn)}.`)
                .join(' ')}
            </Text>
            {asked.data.map((r) =>
              r.note ? (
                <Text key={r.id} style={{ fontSize: 15, fontStyle: 'italic', color: colors.ink }}>
                  “{r.note}”
                </Text>
              ) : null,
            )}
            <Muted>Saving it, even if nothing's changed, lets them know you've checked.</Muted>
          </Card>
        ) : null}
        <View style={{ gap: 4 }}>
          <Muted>
            Admins see this when rostering and get a warning if they put you on outside it.
            {initial.updatedAt ? ` Last updated ${dayLabel(initial.updatedAt.slice(0, 10))}.` : ''}
          </Muted>
        </View>
        <Button label="Step through it one day at a time" variant="secondary" onPress={() => setStep(0)} />

        <SectionTitle>Your usual week</SectionTitle>
        {WEEKDAYS.map((d) => (
          <DayRow key={d} day={d} value={weekly[d]} onChange={(w) => setDay(d, w)} />
        ))}

        <SectionTitle>Particular dates</SectionTitle>
        <Muted>Holidays, appointments or a day you can do extra. These override your usual week.</Muted>
        {dateEditors}

        <Field
          label="Anything else admins should know? (optional)"
          value={note}
          onChangeText={setNote}
          maxLength={500}
          multiline
          placeholder="e.g. Happy to do extra weekends in the school holidays"
          style={[styles.input, { minHeight: 96, paddingTop: 12, textAlignVertical: 'top' }]}
        />
        <Button label="Save availability" busy={busy} onPress={() => void save()} />

        <LimitsSection />
      </ScrollView>
    );
  }

  const weekday = step < DAY_STEPS ? (WEEKDAYS[step] as Weekday) : null;
  const previous = weekday && weekday > 1 ? ((weekday - 1) as Weekday) : null;
  const sameAsPrevious =
    previous !== null && weekday !== null && describe(weekly[previous]) === describe(weekly[weekday]);
  const isReview = step === REVIEW_STEP;
  const pct = Math.round(((step + 1) / STEP_COUNT) * 100);

  return (
    <ScrollView
      ref={scroll}
      contentContainerStyle={{ padding: 16, gap: 16, paddingBottom: 40 }}
      keyboardShouldPersistTaps="handled"
      automaticallyAdjustKeyboardInsets
    >
      <View style={{ gap: 6 }}>
        <Muted>
          Step {step + 1} of {STEP_COUNT}
        </Muted>
        <Progress done={pct} ahead={0} label={`Step ${step + 1} of ${STEP_COUNT}`} />
      </View>
      <Heading>{stepTitle(step)}</Heading>

      {weekday !== null ? (
        <>
          <Choices<AvailabilityMode>
            label={`${dayName(weekday)} availability`}
            value={weekly[weekday].mode}
            onChange={(mode) => setDay(weekday, { ...weekly[weekday], mode })}
            options={[
              { value: 'any', label: 'Yes, any time' },
              { value: 'between', label: 'Only between certain times' },
              { value: 'none', label: `No, not on ${dayName(weekday)}s` },
            ]}
          />
          {weekly[weekday].mode === 'between' ? (
            <Card>
              <TimeWindow window={weekly[weekday]} onChange={(w) => setDay(weekday, w)} />
            </Card>
          ) : null}
          {previous !== null && !sameAsPrevious ? (
            <Button
              variant="secondary"
              label={`Same as ${dayName(previous)}: ${describe(weekly[previous])}`}
              onPress={() => setDay(weekday, { ...weekly[previous] })}
            />
          ) : null}
        </>
      ) : step === DATES_STEP ? (
        <>
          <Muted>
            Holidays, appointments or a day you can do extra. These override your usual week. You can skip
            this.
          </Muted>
          {dateEditors}
        </>
      ) : step === NOTE_STEP ? (
        <Field
          label="Note for admins (optional)"
          value={note}
          onChangeText={setNote}
          maxLength={500}
          multiline
          placeholder="e.g. Happy to do extra weekends in the school holidays"
          style={[styles.input, { minHeight: 120, paddingTop: 12, textAlignVertical: 'top' }]}
        />
      ) : (
        <Review weekly={weekly} dates={dates} note={note} onChange={setStep} />
      )}

      <View style={{ flexDirection: 'row', gap: 12, marginTop: 8 }}>
        <View style={{ flex: 1 }}>
          <Button
            label={step === 0 ? (initial.updatedAt ? 'Cancel' : 'Later') : 'Back'}
            variant="secondary"
            onPress={() => {
              if (step > 0) setStep(step - 1);
              else if (initial.updatedAt) setStep(null);
              else if (router.canGoBack()) router.back();
              else router.replace('/shifts');
            }}
          />
        </View>
        <View style={{ flex: 1 }}>
          {isReview ? (
            <Button label="Save" busy={busy} onPress={() => void save()} />
          ) : (
            <Button label="Next" onPress={() => setStep(step + 1)} />
          )}
        </View>
      </View>
    </ScrollView>
  );
}

function stepTitle(step: number): string {
  if (step < DAY_STEPS) return `Can you work on ${dayName(WEEKDAYS[step] as Weekday)}s?`;
  if (step === DATES_STEP) return 'Any particular dates?';
  if (step === NOTE_STEP) return 'Anything else admins should know?';
  return 'Check and save';
}

/** One weekday in the list: shows the answer, and opens to change it. */
function DayRow({ day, value, onChange }: { day: Weekday; value: Window; onChange: (w: Window) => void }) {
  const [open, setOpen] = useState(false);
  return (
    <Card style={{ gap: 12 }}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`${dayName(day)}: ${describe(value)}`}
        accessibilityHint={open ? 'Closes the options' : 'Shows options to change it'}
        accessibilityState={{ expanded: open }}
        onPress={() => setOpen(!open)}
        style={{ minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: 12 }}
      >
        <Text style={{ flex: 1, fontSize: 17, fontWeight: '700' }}>{dayName(day)}</Text>
        <Text style={[styles.muted, { flexShrink: 1, textAlign: 'right' }]}>{describe(value)}</Text>
        <Text style={{ fontSize: 15, fontWeight: '600', color: colors.leaf }}>
          {open ? 'Done' : 'Change'}
        </Text>
      </Pressable>
      {open ? (
        <>
          <Choices<AvailabilityMode>
            label={`${dayName(day)} availability`}
            value={value.mode}
            onChange={(mode) => onChange({ ...value, mode })}
            options={[
              { value: 'any', label: 'Any time' },
              { value: 'between', label: 'Only between certain times' },
              { value: 'none', label: 'Not available' },
            ]}
          />
          {value.mode === 'between' ? <TimeWindow window={value} onChange={onChange} /> : null}
        </>
      ) : null}
    </Card>
  );
}

function DatesEditor({ dates, onChange }: { dates: DateWindow[]; onChange: (d: DateWindow[]) => void }) {
  const now = today();
  const update = (i: number, patch: Partial<DateWindow>) =>
    onChange(dates.map((d, j) => (j === i ? { ...d, ...patch } : d)));

  return (
    <View style={{ gap: 12 }}>
      {dates.map((d, i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: rows are edited in place and have no id yet
        <Card key={i} style={{ gap: 12 }}>
          <Stepper
            label="Date"
            valueLabel={longDayLabel(d.date)}
            decrementLabel="Previous day"
            incrementLabel="Next day"
            canDecrement={d.date > now}
            canIncrement={d.date < addDays(now, 365)}
            onDecrement={() => update(i, { date: addDays(d.date, -1) })}
            onIncrement={() => update(i, { date: addDays(d.date, 1) })}
          />
          <Choices<AvailabilityMode>
            label={`Availability on ${longDayLabel(d.date)}`}
            value={d.mode}
            onChange={(mode) => update(i, { mode })}
            options={[
              { value: 'none', label: 'Not available' },
              { value: 'between', label: 'Only between certain times' },
              { value: 'any', label: 'Available any time' },
            ]}
          />
          {d.mode === 'between' ? <TimeWindow window={d} onChange={(w) => update(i, w)} /> : null}
          <Field
            label="Reason (optional)"
            value={d.note}
            onChangeText={(note) => update(i, { note })}
            maxLength={200}
            placeholder="e.g. Family holiday"
          />
          <Button
            variant="secondary"
            label="Remove this date"
            accessibilityLabel={`Remove ${longDayLabel(d.date)}`}
            onPress={() => onChange(dates.filter((_, j) => j !== i))}
          />
        </Card>
      ))}
      <Button
        variant="secondary"
        label={dates.length ? 'Add another date' : 'Add a date'}
        onPress={() => {
          const last = dates.at(-1)?.date;
          const date = last ? addDays(last, 1) : addDays(now, 7);
          onChange([...dates, { date, mode: 'none', start: '09:00', end: '13:00', note: '' }]);
        }}
      />
    </View>
  );
}

function Review({
  weekly,
  dates,
  note,
  onChange,
}: {
  weekly: WeeklyDraft;
  dates: DateWindow[];
  note: string;
  onChange: (step: number) => void;
}) {
  const row = (label: string, value: string, step: number, key: string) => (
    <Pressable
      key={key}
      accessibilityRole="button"
      accessibilityLabel={`${label}: ${value}`}
      accessibilityHint="Goes back to change it"
      onPress={() => onChange(step)}
      style={{ minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 6 }}
    >
      <Text style={{ width: 110, fontSize: 16, fontWeight: '600' }}>{label}</Text>
      <Text style={{ flex: 1, fontSize: 16 }}>{value}</Text>
      <Text style={{ fontSize: 15, fontWeight: '600', color: colors.leaf }}>Change</Text>
    </Pressable>
  );

  return (
    <View style={{ gap: 16 }}>
      <Card style={{ gap: 0 }}>
        {WEEKDAYS.map((d, i) => row(dayName(d), describe(weekly[d]), i, `day-${d}`))}
      </Card>
      <Card style={{ gap: 0 }}>
        {dates.length
          ? [...dates]
              .sort((a, b) => a.date.localeCompare(b.date))
              .map((d, i) =>
                row(
                  dayLabel(d.date),
                  [describe(d), d.note.trim()].filter(Boolean).join(' · '),
                  DATES_STEP,
                  `${d.date}-${i}`,
                ),
              )
          : row('Dates', 'None added', DATES_STEP, 'no-dates')}
      </Card>
      <Card style={{ gap: 0 }}>{row('Note', note.trim() || 'None', NOTE_STEP, 'note')}</Card>
    </View>
  );
}
