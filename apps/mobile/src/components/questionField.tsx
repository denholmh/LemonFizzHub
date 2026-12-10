import { type AnswerValue, colors, type Question } from '@lemonfizz/shared';
import { useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { Field } from './ui';

const toIso = (text: string): string | null => {
  const m = /^\s*(\d{1,2})\s*[/.-]\s*(\d{1,2})\s*[/.-]\s*(\d{4})\s*$/.exec(text);
  if (!m) return null;
  const iso = `${m[3]}-${(m[2] ?? '').padStart(2, '0')}-${(m[1] ?? '').padStart(2, '0')}`;
  const d = new Date(`${iso}T00:00:00Z`);
  return Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== iso ? null : iso;
};
const fromIso = (iso: string) => {
  const [y, m, d] = iso.split('-');
  return `${d}/${m}/${y}`;
};

/** One question of a form, as the right kind of input. */
export function QuestionField({
  question: q,
  value,
  onChange,
  error,
  disabled,
}: {
  question: Question;
  value: AnswerValue | undefined;
  onChange: (v: AnswerValue | undefined) => void;
  error?: string;
  disabled?: boolean;
}) {
  const [dateText, setDateText] = useState(
    typeof value === 'string' && q.kind === 'date' ? fromIso(value) : '',
  );
  const label = `${q.label}${q.required ? ' (required)' : ''}`;

  if (q.kind === 'yes_no' || q.kind === 'choice' || q.kind === 'choices') {
    const options = q.kind === 'yes_no' ? ['Yes', 'No'] : q.options;
    const many = q.kind === 'choices';
    const picked = (o: string) =>
      q.kind === 'yes_no'
        ? value === (o === 'Yes')
        : many
          ? Array.isArray(value) && value.includes(o)
          : value === o;
    const press = (o: string) => {
      if (q.kind === 'yes_no') return onChange(o === 'Yes');
      if (!many) return onChange(o);
      const list = Array.isArray(value) ? value : [];
      const next = list.includes(o) ? list.filter((x) => x !== o) : [...list, o];
      onChange(next.length ? next : undefined);
    };
    return (
      <View accessibilityRole={many ? undefined : 'radiogroup'} accessibilityLabel={label} style={{ gap: 8 }}>
        <Text style={s.label}>{label}</Text>
        {q.help ? <Text style={s.help}>{q.help}</Text> : null}
        {many ? <Text style={s.help}>Choose any that apply.</Text> : null}
        {options.map((o) => {
          const on = picked(o);
          return (
            <Pressable
              key={o}
              accessibilityRole={many ? 'checkbox' : 'radio'}
              accessibilityLabel={o}
              accessibilityState={{ checked: on, disabled }}
              disabled={disabled}
              onPress={() => press(o)}
              style={[s.option, on && s.optionOn, disabled && { opacity: 0.6 }]}
            >
              <View
                style={[
                  many ? s.box : s.radio,
                  on && { borderColor: colors.leaf, backgroundColor: many ? colors.leaf : colors.white },
                ]}
              >
                {on ? many ? <Text style={s.tick}>✓</Text> : <View style={s.dot} /> : null}
              </View>
              <Text style={s.optionText}>{o}</Text>
            </Pressable>
          );
        })}
        {error ? (
          <Text accessibilityLiveRegion="polite" style={s.error}>
            {error}
          </Text>
        ) : null}
      </View>
    );
  }

  if (q.kind === 'date') {
    return (
      <View style={{ gap: 4 }}>
        <Field
          label={label}
          value={dateText}
          editable={!disabled}
          placeholder="dd/mm/yyyy"
          keyboardType="numbers-and-punctuation"
          accessibilityHint="Type the date as day, month, year"
          error={
            error ??
            (dateText && !toIso(dateText) ? 'Type the date as day/month/year, e.g. 24/12/2026' : null)
          }
          onChangeText={(t) => {
            setDateText(t);
            onChange(t.trim() ? (toIso(t) ?? t) : undefined);
          }}
        />
        {q.help ? <Text style={s.help}>{q.help}</Text> : null}
      </View>
    );
  }

  return (
    <View style={{ gap: 4 }}>
      <Field
        label={label}
        value={value === undefined ? '' : String(value)}
        editable={!disabled}
        multiline={q.kind === 'long_text'}
        maxLength={q.kind === 'long_text' ? 5000 : q.kind === 'short_text' ? 500 : undefined}
        keyboardType={q.kind === 'number' ? 'decimal-pad' : 'default'}
        error={error}
        onChangeText={(t) => {
          if (t.trim() === '') return onChange(undefined);
          // Numbers go up as typed; the server checks them.
          onChange(q.kind === 'number' && t.trim() !== '-' && !Number.isNaN(Number(t)) ? Number(t) : t);
        }}
      />
      {q.help ? <Text style={s.help}>{q.help}</Text> : null}
    </View>
  );
}

const s = StyleSheet.create({
  label: { fontSize: 16, fontWeight: '600', color: colors.ink },
  help: { fontSize: 14, color: colors.muted },
  error: { fontSize: 14, fontWeight: '600', color: colors.alert },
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
  radio: {
    width: 24,
    height: 24,
    borderRadius: 12,
    borderWidth: 2,
    borderColor: colors.muted,
    alignItems: 'center',
    justifyContent: 'center',
  },
  dot: { width: 12, height: 12, borderRadius: 6, backgroundColor: colors.leaf },
  box: {
    width: 24,
    height: 24,
    borderRadius: 6,
    borderWidth: 2,
    borderColor: colors.muted,
    alignItems: 'center',
    justifyContent: 'center',
  },
  tick: { color: colors.white, fontSize: 15, fontWeight: '800', lineHeight: 18 },
});
