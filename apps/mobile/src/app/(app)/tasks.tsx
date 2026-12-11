import { colors, type MyTaskDto, taskDueSoon, taskProgressWords } from '@lemonfizz/shared';
import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import {
  AccessibilityInfo,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { Card, EmptyState, Loading, Muted, SectionTitle, Tag } from '../../components/ui';
import { api } from '../../lib/api';
import { notify } from '../../lib/confirm';
import { shortTime } from '../../lib/format';
import { tasksKey, useMyTasks } from '../../lib/queries';
import { errorMessage } from '../../lib/rostering';

/** Tasks from Lemon Fizz: tick off each step, or the whole task. */
export default function Tasks() {
  const list = useMyTasks();
  if (list.isPending) return <Loading />;
  const open = (list.data ?? []).filter((t) => !t.completedAt);
  const done = (list.data ?? []).filter((t) => t.completedAt);
  return (
    <ScrollView
      contentContainerStyle={{ padding: 16, gap: 12, paddingBottom: 40 }}
      refreshControl={<RefreshControl refreshing={list.isRefetching} onRefresh={() => void list.refetch()} />}
    >
      {open.length === 0 && done.length === 0 ? (
        <EmptyState
          title="Nothing to do"
          body="Tasks from Lemon Fizz show up here, and you'll get a notification."
        />
      ) : null}
      {open.length === 0 && done.length > 0 ? <Muted>All done. Nice work.</Muted> : null}
      {open.map((t) => (
        <TaskCard key={t.id} task={t} />
      ))}
      {done.length ? <SectionTitle>Done recently</SectionTitle> : null}
      {done.map((t) => (
        <TaskCard key={t.id} task={t} />
      ))}
    </ScrollView>
  );
}

function TaskCard({ task: t }: { task: MyTaskDto }) {
  const queryClient = useQueryClient();
  const [busy, setBusy] = useState(false);

  async function tick(itemId: string | null, done: boolean) {
    setBusy(true);
    try {
      const saved = await api.tasks.check(t.id, itemId, done);
      queryClient.setQueryData<MyTaskDto[]>(tasksKey, (list) =>
        list?.map((x) => (x.id === saved.id ? saved : x)),
      );
      AccessibilityInfo.announceForAccessibility(
        saved.completedAt && !t.completedAt ? `${t.title} done` : done ? 'Ticked' : 'Unticked',
      );
    } catch (err) {
      notify('Could not save that', errorMessage(err, 'Please try again.'));
    } finally {
      setBusy(false);
    }
  }

  const meta = [
    t.business ? `For ${t.business.name}` : null,
    t.dueAt ? `Due ${shortTime(t.dueAt)}` : null,
    taskProgressWords(t) || null,
    t.completedAt
      ? `Done ${shortTime(t.completedAt)}${t.completedBy ? ` by ${t.completedBy.name}` : ''}`
      : null,
  ]
    .filter(Boolean)
    .join(' · ');
  const steps = t.items.length
    ? t.items.map((i) => ({
        key: i.id,
        label: i.label,
        on: t.done.includes(i.id),
        itemId: i.id as string | null,
      }))
    : [{ key: 'whole', label: 'Done', on: t.completedAt !== null, itemId: null }];

  return (
    <Card style={{ gap: 8, opacity: t.completedAt ? 0.8 : 1 }}>
      {t.completedAt || taskDueSoon(t) ? (
        <View style={{ flexDirection: 'row' }}>
          <Tag label={t.completedAt ? 'Done' : 'Due soon'} />
        </View>
      ) : null}
      <Text accessibilityRole="header" style={{ fontSize: 18, fontWeight: '700', color: colors.ink }}>
        {t.title}
      </Text>
      {meta ? <Muted>{meta}</Muted> : null}
      {t.description ? <Text style={{ fontSize: 16, color: colors.ink }}>{t.description}</Text> : null}
      <View style={{ gap: 6 }}>
        {steps.map((step) => (
          <Pressable
            key={step.key}
            accessibilityRole="checkbox"
            accessibilityLabel={t.items.length ? step.label : `${t.title}: done`}
            accessibilityState={{ checked: step.on, disabled: busy }}
            aria-checked={step.on}
            disabled={busy}
            onPress={() => void tick(step.itemId, !step.on)}
            style={({ pressed }) => [s.row, step.on && s.rowOn, (pressed || busy) && { opacity: 0.7 }]}
          >
            <View style={[s.box, step.on && s.boxOn]}>{step.on ? <Text style={s.tick}>✓</Text> : null}</View>
            <Text style={[s.label, step.on && t.items.length > 0 && s.labelDone]}>{step.label}</Text>
          </Pressable>
        ))}
      </View>
    </Card>
  );
}

const s = StyleSheet.create({
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    minHeight: 52,
    paddingHorizontal: 12,
    borderRadius: 14,
    backgroundColor: colors.cream,
  },
  rowOn: { backgroundColor: '#E3F1E9' },
  box: {
    width: 26,
    height: 26,
    borderRadius: 7,
    borderWidth: 2,
    borderColor: colors.muted,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.white,
  },
  boxOn: { borderColor: colors.leaf, backgroundColor: colors.leaf },
  tick: { color: colors.white, fontSize: 16, fontWeight: '800', lineHeight: 19 },
  label: { fontSize: 17, color: colors.ink, flexShrink: 1 },
  labelDone: { color: colors.muted, textDecorationLine: 'line-through' },
});
