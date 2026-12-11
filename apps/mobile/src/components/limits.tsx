import { colors, hoursLabel, type MyLimitsDto } from '@lemonfizz/shared';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { AccessibilityInfo, Alert, Text, View } from 'react-native';
import { api } from '../lib/api';
import { errorMessage } from '../lib/rostering';
import { Button, Card, Muted, SectionTitle, Stepper } from './ui';

/** Half hours up to 12, then whole hours; null is "none". */
function step(value: number | null, up: boolean, most: number): number | null {
  const size = (v: number) => (v < 12 * 60 ? 30 : 60);
  if (value === null) return up ? 60 : null;
  if (!up) return value <= 60 ? null : value - size(value - 1);
  return Math.min(most, value + size(value));
}

function LimitStepper({
  label,
  none,
  value,
  most,
  onChange,
}: {
  label: string;
  none: string;
  value: number | null;
  most: number;
  onChange: (v: number | null) => void;
}) {
  return (
    <Stepper
      label={label}
      valueLabel={value === null ? none : hoursLabel(value)}
      onDecrement={() => onChange(step(value, false, most))}
      onIncrement={() => onChange(step(value, true, most))}
      canDecrement={value !== null}
      canIncrement={value === null || value < most}
      decrementLabel="Less"
      incrementLabel="More"
    />
  );
}

/**
 * Your limits on the phone: the longest shift you can do and the most hours a week, which the
 * roster never goes past, and the hours you'd like, which drafts aim for.
 */
export function LimitsSection() {
  const queryClient = useQueryClient();
  const limits = useQuery({ queryKey: ['my-limits'], queryFn: api.availability.limits });
  const [shift, setShift] = useState<number | null>(null);
  const [weekly, setWeekly] = useState<number | null>(null);
  const [prefer, setPrefer] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  /** Shown after saving, until something changes. */
  const [saved, setSaved] = useState(false);
  const change = (set: (v: number | null) => void) => (v: number | null) => {
    set(v);
    setSaved(false);
  };
  useEffect(() => {
    if (!limits.data) return;
    setShift(limits.data.maxShiftMinutes);
    setWeekly(limits.data.maxWeeklyMinutes);
    setPrefer(limits.data.preferredWeeklyMinutes);
  }, [limits.data]);

  async function save() {
    setBusy(true);
    try {
      const result: MyLimitsDto = await api.availability.saveLimits({
        maxShiftMinutes: shift,
        maxWeeklyMinutes: weekly,
        preferredWeeklyMinutes: prefer,
      });
      queryClient.setQueryData(['my-limits'], result);
      setSaved(true);
      AccessibilityInfo.announceForAccessibility('Limits saved');
    } catch (err) {
      Alert.alert('Could not save', errorMessage(err, 'Please try again.'));
    } finally {
      setBusy(false);
    }
  }

  if (!limits.data) return null;
  return (
    <>
      <SectionTitle>Your limits</SectionTitle>
      <Card style={{ gap: 16 }}>
        <Muted>For everyone who rosters you, at every shop. Lemon Fizz can see these.</Muted>
        <LimitStepper
          label="Longest shift I can do"
          none="No limit"
          value={shift}
          most={12 * 60}
          onChange={change(setShift)}
        />
        <LimitStepper
          label="Most hours a week"
          none="No limit"
          value={weekly}
          most={40 * 60}
          onChange={change(setWeekly)}
        />
        <LimitStepper
          label="Hours I'd like a week"
          none="No preference"
          value={prefer}
          most={40 * 60}
          onChange={change(setPrefer)}
        />
        <Muted>
          You're never rostered past the first two. The hours you'd like are what drafts aim for when your
          business's hours are shared out; your business's required hours come first.
        </Muted>
        {limits.data.fromLemonFizz.length ? (
          <View style={{ gap: 2 }}>
            <Text style={{ fontSize: 15, color: colors.ink }}>Lemon Fizz has also set:</Text>
            {limits.data.fromLemonFizz.map((t) => (
              <Text key={t} style={{ fontSize: 15, color: colors.muted }}>
                • {t}
              </Text>
            ))}
          </View>
        ) : null}
        <Button label="Save my limits" busy={busy} onPress={() => void save()} />
        {saved ? (
          <Text style={{ fontSize: 15, color: colors.leaf }}>Saved. Rosters will keep to it.</Text>
        ) : null}
      </Card>
    </>
  );
}
