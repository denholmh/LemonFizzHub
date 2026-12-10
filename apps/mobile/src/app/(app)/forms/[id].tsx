import { ApiError } from '@lemonfizz/client';
import { type AnswerValue, checkAnswers, colors } from '@lemonfizz/shared';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { router, Stack, useLocalSearchParams } from 'expo-router';
import { useEffect, useRef, useState } from 'react';
import {
  AccessibilityInfo,
  KeyboardAvoidingView,
  Platform,
  ScrollView,
  type ScrollViewInstance,
  Text,
  View,
} from 'react-native';
import { QuestionField } from '../../../components/questionField';
import { Button, Card, EmptyState, Loading, Muted } from '../../../components/ui';
import { api } from '../../../lib/api';
import { shortTime } from '../../../lib/format';
import { errorMessage } from '../../../lib/rostering';

type Draft = Record<string, AnswerValue | undefined>;

export default function FillForm() {
  const { id = '' } = useLocalSearchParams<{ id: string }>();
  const queryClient = useQueryClient();
  const form = useQuery({ queryKey: ['forms', 'response', id], queryFn: () => api.forms.get(id) });
  const [draft, setDraft] = useState<Draft>({});
  const [problems, setProblems] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const scroll = useRef<ScrollViewInstance>(null);

  useEffect(() => {
    if (form.data) setDraft(form.data.answers ?? {});
  }, [form.data]);

  if (form.isPending) return <Loading />;
  if (!form.data) return <EmptyState title="Form not found" body="It may have been withdrawn." />;
  const f = form.data;

  function stop(message: string) {
    setError(message);
    scroll.current?.scrollTo({ y: 0, animated: true });
    AccessibilityInfo.announceForAccessibility(message);
  }

  async function submit() {
    const checked = checkAnswers(f.questions, draft);
    if (!checked.ok) {
      setProblems(checked.problems);
      return stop(
        `${Object.keys(checked.problems).length === 1 ? 'One answer needs' : 'Some answers need'} another look.`,
      );
    }
    setBusy(true);
    setError(null);
    setProblems({});
    try {
      await api.forms.answer(f.id, checked.answers);
      await queryClient.invalidateQueries({ queryKey: ['forms'] });
      AccessibilityInfo.announceForAccessibility('Answers sent');
      router.back();
    } catch (err) {
      if (err instanceof ApiError && err.body.details && typeof err.body.details === 'object') {
        setProblems(err.body.details as Record<string, string>);
      }
      stop(errorMessage(err, 'Could not send your answers.'));
    } finally {
      setBusy(false);
    }
  }

  return (
    <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      <Stack.Screen options={{ title: f.business ? f.business.name : 'Form' }} />
      <ScrollView ref={scroll} contentContainerStyle={{ padding: 16, gap: 16, paddingBottom: 48 }}>
        <View style={{ gap: 6 }}>
          <Text accessibilityRole="header" style={{ fontSize: 24, fontWeight: '800', color: colors.ink }}>
            {f.title}
          </Text>
          {f.business ? (
            <Muted>One answer for {f.business.name}. Anyone at the business can fill it in.</Muted>
          ) : null}
          {f.closesAt ? <Muted>{`${f.open ? 'Closes' : 'Closed'} ${shortTime(f.closesAt)}`}</Muted> : null}
          {f.description ? <Text style={{ fontSize: 16, color: colors.ink }}>{f.description}</Text> : null}
        </View>
        {f.submittedAt ? (
          <Card style={{ backgroundColor: '#E3F1E9' }}>
            <Text style={{ fontSize: 15, color: colors.ink }}>
              Answered {shortTime(f.submittedAt)}
              {f.submittedBy ? ` by ${f.submittedBy.name}` : ''}.
              {f.open ? ' You can change the answers until it closes.' : ''}
            </Text>
          </Card>
        ) : null}
        {error ? (
          <Text accessibilityRole="alert" style={{ fontSize: 15, fontWeight: '700', color: colors.alert }}>
            {error}
          </Text>
        ) : null}
        {f.questions.map((q) => (
          <QuestionField
            key={q.id}
            question={q}
            value={draft[q.id]}
            error={problems[q.id]}
            disabled={!f.open}
            onChange={(v) => {
              setDraft((d) => ({ ...d, [q.id]: v }));
              setProblems(({ [q.id]: _, ...rest }) => rest);
            }}
          />
        ))}
        {f.open ? (
          <Button
            label={f.submittedAt ? 'Update answers' : 'Send answers'}
            onPress={() => void submit()}
            busy={busy}
          />
        ) : (
          <Muted>This form has closed.</Muted>
        )}
      </ScrollView>
    </KeyboardAvoidingView>
  );
}
