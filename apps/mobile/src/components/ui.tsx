import { colors, radii } from '@lemonfizz/shared';
import type { ReactNode } from 'react';
import {
  ActivityIndicator,
  Platform,
  Pressable,
  type PressableProps,
  ScrollView,
  type StyleProp,
  StyleSheet,
  Switch,
  Text,
  TextInput,
  type TextInputProps,
  View,
  type ViewStyle,
} from 'react-native';

/** Minimum touch target (Apple HIG 44pt, Material 48dp). */
export const TOUCH = 48;

export function Button({
  label,
  onPress,
  variant = 'primary',
  busy,
  disabled,
  ...rest
}: { label: string; variant?: 'primary' | 'secondary' | 'danger'; busy?: boolean } & Omit<
  PressableProps,
  'children'
>) {
  const isDisabled = disabled || busy;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled: !!isDisabled, busy: !!busy }}
      onPress={onPress}
      disabled={isDisabled}
      style={({ pressed }) => [
        styles.button,
        variant === 'primary' && styles.primary,
        variant === 'secondary' && styles.secondary,
        variant === 'danger' && styles.danger,
        (pressed || isDisabled) && { opacity: 0.6 },
      ]}
      {...rest}
    >
      {busy ? (
        <ActivityIndicator color={colors.ink} />
      ) : (
        <Text style={[styles.buttonText, variant === 'danger' && { color: colors.white }]}>{label}</Text>
      )}
    </Pressable>
  );
}

export function Field({ label, error, ...input }: { label: string; error?: string | null } & TextInputProps) {
  return (
    <View style={{ gap: 6 }}>
      <Text style={styles.label}>{label}</Text>
      <TextInput
        accessibilityLabel={label}
        placeholderTextColor={colors.muted}
        style={[styles.input, error ? { borderColor: colors.alert } : null]}
        {...input}
      />
      {error ? (
        <Text accessibilityLiveRegion="polite" style={styles.error}>
          {error}
        </Text>
      ) : null}
    </View>
  );
}

export function Card({ children, style }: { children: ReactNode; style?: StyleProp<ViewStyle> }) {
  return <View style={[styles.card, style]}>{children}</View>;
}

export function Heading({ children }: { children: ReactNode }) {
  return (
    <Text accessibilityRole="header" style={styles.heading}>
      {children}
    </Text>
  );
}

export function Muted({ children }: { children: ReactNode }) {
  return <Text style={styles.muted}>{children}</Text>;
}

export function Avatar({ label, size = 44 }: { label: string; size?: number }) {
  return (
    <View
      importantForAccessibility="no-hide-descendants"
      accessibilityElementsHidden
      style={[styles.avatar, { width: size, height: size, borderRadius: size / 2 }]}
    >
      <Text style={styles.avatarText}>{label}</Text>
    </View>
  );
}

export function Badge({ count }: { count: number }) {
  if (count <= 0) return null;
  return (
    <View style={styles.badge}>
      <Text style={styles.badgeText}>{count > 99 ? '99+' : count}</Text>
    </View>
  );
}

export function Loading() {
  return (
    <View style={styles.center}>
      <ActivityIndicator accessibilityLabel="Loading" color={colors.leaf} size="large" />
    </View>
  );
}

export function EmptyState({ title, body }: { title: string; body?: string }) {
  return (
    <View style={[styles.center, { padding: 32, gap: 8 }]}>
      <Text style={[styles.heading, { textAlign: 'center' }]}>{title}</Text>
      {body ? <Text style={[styles.muted, { textAlign: 'center' }]}>{body}</Text> : null}
    </View>
  );
}

/** A row of tabs that switch what the screen shows. */
export function Segmented<T extends string>({
  label,
  options,
  value,
  onChange,
}: {
  label: string;
  options: { value: T; label: string; count?: number }[];
  value: T;
  onChange: (v: T) => void;
}) {
  return (
    <View accessibilityRole="tablist" accessibilityLabel={label} style={styles.segmented}>
      {options.map((o) => {
        const selected = o.value === value;
        const a11y = o.count ? `${o.label}, ${o.count}` : o.label;
        return (
          <Pressable
            key={o.value}
            accessibilityRole="tab"
            accessibilityLabel={a11y}
            accessibilityState={{ selected }}
            onPress={() => onChange(o.value)}
            style={[styles.segment, selected && styles.segmentSelected]}
          >
            <Text style={[styles.segmentText, selected && { color: colors.ink }]}>{o.label}</Text>
            {o.count ? (
              <View style={[styles.badge, { minWidth: 20, height: 20 }]}>
                <Text style={[styles.badgeText, { fontSize: 12 }]}>{o.count}</Text>
              </View>
            ) : null}
          </Pressable>
        );
      })}
    </View>
  );
}

/** Large radio buttons, one per line, for choices that matter (see the guided availability flow). */
export function Choices<T extends string>({
  label,
  options,
  value,
  onChange,
}: {
  label: string;
  options: { value: T; label: string; hint?: string }[];
  value: T;
  onChange: (v: T) => void;
}) {
  return (
    <View accessibilityRole="radiogroup" accessibilityLabel={label} style={{ gap: 8 }}>
      {options.map((o) => {
        const checked = o.value === value;
        return (
          <Pressable
            key={o.value}
            accessibilityRole="radio"
            accessibilityLabel={o.label}
            accessibilityHint={o.hint}
            accessibilityState={{ checked }}
            aria-checked={checked}
            onPress={() => onChange(o.value)}
            style={[styles.choice, checked && styles.choiceChecked]}
          >
            <View style={[styles.radio, checked && { borderColor: colors.leaf }]}>
              {checked ? <View style={styles.radioDot} /> : null}
            </View>
            <View style={{ flex: 1, gap: 2 }}>
              <Text style={styles.choiceText}>{o.label}</Text>
              {o.hint ? <Text style={styles.muted}>{o.hint}</Text> : null}
            </View>
          </Pressable>
        );
      })}
    </View>
  );
}

/** A sideways-scrolling row of choices, edge to edge inside a padded screen. */
export function Chips<T extends string>({
  label,
  options,
  value,
  onChange,
}: {
  label: string;
  options: { value: T; label: string }[];
  value: T;
  onChange: (v: T) => void;
}) {
  return (
    <ScrollView
      horizontal
      showsHorizontalScrollIndicator={false}
      accessibilityLabel={label}
      style={{ marginHorizontal: -16, flexGrow: 0 }}
      contentContainerStyle={{ gap: 8, paddingHorizontal: 16 }}
    >
      {options.map((o) => {
        const selected = o.value === value;
        return (
          <Pressable
            key={o.value}
            accessibilityRole="button"
            accessibilityLabel={o.label}
            accessibilityState={{ selected }}
            onPress={() => onChange(o.value)}
            style={[styles.chip, selected && styles.chipSelected]}
          >
            <Text style={[styles.chipText, selected && { color: colors.white }]}>{o.label}</Text>
          </Pressable>
        );
      })}
    </ScrollView>
  );
}

/** A setting that is on or off, with an optional line explaining it. */
export function ToggleRow({
  label,
  hint,
  value,
  onChange,
  disabled,
}: {
  label: string;
  hint?: string;
  value: boolean;
  onChange: (v: boolean) => void;
  disabled?: boolean;
}) {
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: TOUCH }}>
      <View style={{ flex: 1, gap: 2 }}>
        <Text style={{ fontSize: 16, color: colors.ink }}>{label}</Text>
        {hint ? <Text style={styles.muted}>{hint}</Text> : null}
      </View>
      <Switch
        accessibilityLabel={label}
        accessibilityHint={hint}
        value={value}
        onValueChange={onChange}
        disabled={disabled}
        trackColor={{ true: colors.leaf }}
      />
    </View>
  );
}

/**
 * A value changed one step at a time with large − and + buttons. Screen readers treat it as one
 * adjustable control: swipe up or down to change it.
 */
export function Stepper({
  label,
  valueLabel,
  onDecrement,
  onIncrement,
  canDecrement = true,
  canIncrement = true,
  decrementLabel = 'Earlier',
  incrementLabel = 'Later',
}: {
  label: string;
  valueLabel: string;
  onDecrement: () => void;
  onIncrement: () => void;
  canDecrement?: boolean;
  canIncrement?: boolean;
  decrementLabel?: string;
  incrementLabel?: string;
}) {
  // On phones it's one control that screen readers adjust by swiping. Browsers have no such
  // control with buttons inside, so there it's a labelled group of two buttons and the value.
  const whole =
    Platform.OS === 'web'
      ? ({ role: 'group', 'aria-label': label } as const)
      : ({
          accessible: true,
          accessibilityRole: 'adjustable',
          accessibilityLabel: label,
          accessibilityValue: { text: valueLabel },
          accessibilityActions: [{ name: 'increment' }, { name: 'decrement' }],
          onAccessibilityAction: (e: { nativeEvent: { actionName: string } }) => {
            if (e.nativeEvent.actionName === 'increment' && canIncrement) onIncrement();
            if (e.nativeEvent.actionName === 'decrement' && canDecrement) onDecrement();
          },
        } as const);
  return (
    <View {...whole} style={{ gap: 6 }}>
      <Text style={styles.label}>{label}</Text>
      <View style={styles.stepper}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={decrementLabel}
          onPress={onDecrement}
          disabled={!canDecrement}
          style={({ pressed }) => [styles.stepButton, (pressed || !canDecrement) && { opacity: 0.4 }]}
        >
          <Text style={styles.stepButtonText}>−</Text>
        </Pressable>
        <Text style={styles.stepValue} accessibilityLiveRegion="polite" aria-live="polite">
          {valueLabel}
        </Text>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={incrementLabel}
          onPress={onIncrement}
          disabled={!canIncrement}
          style={({ pressed }) => [styles.stepButton, (pressed || !canIncrement) && { opacity: 0.4 }]}
        >
          <Text style={styles.stepButtonText}>+</Text>
        </Pressable>
      </View>
    </View>
  );
}

export function Tag({
  label,
  tone = 'plain',
}: {
  label: string;
  tone?: 'plain' | 'leaf' | 'alert' | 'lemon';
}) {
  return (
    <View
      style={[
        styles.tag,
        tone === 'leaf' && { backgroundColor: '#E3F1E9' },
        tone === 'alert' && { backgroundColor: '#FBE6E6' },
        tone === 'lemon' && { backgroundColor: colors.lemon },
      ]}
    >
      <Text
        style={[
          styles.tagText,
          tone === 'leaf' && { color: colors.leaf },
          tone === 'alert' && { color: colors.alert },
        ]}
      >
        {label}
      </Text>
    </View>
  );
}

/** Two-part bar: done (green) then still ahead (yellow), as percentages. */
export function Progress({ done, ahead, label }: { done: number; ahead: number; label: string }) {
  return (
    <View accessible accessibilityRole="image" accessibilityLabel={label} style={styles.progress}>
      <View style={{ width: `${done}%`, backgroundColor: colors.leaf }} />
      <View style={{ width: `${ahead}%`, backgroundColor: colors.zest }} />
    </View>
  );
}

export function SectionTitle({ children }: { children: ReactNode }) {
  return (
    <Text accessibilityRole="header" style={styles.sectionTitle}>
      {children}
    </Text>
  );
}

export const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.cream },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  button: {
    minHeight: TOUCH,
    paddingHorizontal: 20,
    borderRadius: radii.button,
    alignItems: 'center',
    justifyContent: 'center',
  },
  primary: { backgroundColor: colors.lemon },
  secondary: { backgroundColor: colors.white, borderWidth: 1, borderColor: '#E4DCC2' },
  danger: { backgroundColor: colors.alert },
  buttonText: { fontSize: 17, fontWeight: '600', color: colors.ink },
  label: { fontSize: 15, fontWeight: '600', color: colors.ink },
  input: {
    minHeight: TOUCH,
    borderWidth: 1,
    borderColor: '#D9D2BC',
    borderRadius: 12,
    paddingHorizontal: 14,
    fontSize: 17,
    color: colors.ink,
    backgroundColor: colors.white,
  },
  error: { color: colors.alert, fontSize: 15 },
  card: { backgroundColor: colors.white, borderRadius: radii.card, padding: 16, gap: 8 },
  heading: { fontSize: 22, fontWeight: '700', color: colors.ink },
  muted: { fontSize: 15, color: colors.muted },
  avatar: { backgroundColor: colors.lemon, alignItems: 'center', justifyContent: 'center' },
  avatarText: { fontWeight: '700', color: colors.ink },
  badge: {
    minWidth: 24,
    height: 24,
    paddingHorizontal: 6,
    borderRadius: 12,
    backgroundColor: colors.leaf,
    alignItems: 'center',
    justifyContent: 'center',
  },
  badgeText: { color: colors.white, fontSize: 13, fontWeight: '700' },
  segmented: {
    flexDirection: 'row',
    backgroundColor: '#F1EAD3',
    borderRadius: radii.button,
    padding: 4,
    gap: 4,
  },
  segment: {
    flex: 1,
    minHeight: 44,
    borderRadius: 10,
    alignItems: 'center',
    justifyContent: 'center',
    flexDirection: 'row',
    gap: 6,
    paddingHorizontal: 8,
  },
  segmentSelected: { backgroundColor: colors.white },
  // Darker than muted: the segmented track is darker than the page (5:1 contrast).
  segmentText: { fontSize: 15, fontWeight: '600', color: '#5F636A' },
  choice: {
    minHeight: 56,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingHorizontal: 14,
    paddingVertical: 10,
    borderRadius: 14,
    borderWidth: 2,
    borderColor: '#E4DCC2',
    backgroundColor: colors.white,
  },
  choiceChecked: { borderColor: colors.leaf, backgroundColor: '#F2F9F5' },
  choiceText: { fontSize: 17, fontWeight: '600', color: colors.ink },
  radio: {
    width: 24,
    height: 24,
    borderRadius: 12,
    borderWidth: 2,
    borderColor: colors.muted,
    alignItems: 'center',
    justifyContent: 'center',
  },
  radioDot: { width: 12, height: 12, borderRadius: 6, backgroundColor: colors.leaf },
  stepper: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  stepButton: {
    width: TOUCH,
    height: TOUCH,
    borderRadius: TOUCH / 2,
    backgroundColor: colors.white,
    borderWidth: 1,
    borderColor: '#D9D2BC',
    alignItems: 'center',
    justifyContent: 'center',
  },
  stepButtonText: { fontSize: 26, fontWeight: '600', color: colors.ink, lineHeight: 30 },
  stepValue: { flex: 1, textAlign: 'center', fontSize: 20, fontWeight: '700', color: colors.ink },
  tag: {
    alignSelf: 'flex-start',
    borderRadius: 999,
    paddingHorizontal: 10,
    paddingVertical: 4,
    backgroundColor: '#F1EAD3',
  },
  tagText: { fontSize: 13, fontWeight: '600', color: colors.ink },
  progress: {
    flexDirection: 'row',
    height: 12,
    borderRadius: 6,
    overflow: 'hidden',
    backgroundColor: '#EFE8D2',
  },
  chip: {
    minHeight: 44,
    paddingHorizontal: 16,
    borderRadius: 22,
    borderWidth: 1,
    borderColor: '#E4DCC2',
    backgroundColor: colors.white,
    alignItems: 'center',
    justifyContent: 'center',
  },
  chipSelected: { backgroundColor: colors.ink, borderColor: colors.ink },
  chipText: { fontSize: 15, fontWeight: '600', color: colors.ink },
  sectionTitle: { fontSize: 17, fontWeight: '700', color: colors.ink },
});
