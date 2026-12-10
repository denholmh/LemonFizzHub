import { colors } from '@lemonfizz/shared';
import { useQuery } from '@tanstack/react-query';
import { Stack, useLocalSearchParams } from 'expo-router';
import { ScrollView, Text } from 'react-native';
import { ArticleBody } from '../../../components/articleBody';
import { MessageFiles } from '../../../components/attachments';
import { EmptyState, Loading, Muted } from '../../../components/ui';
import { api } from '../../../lib/api';
import { shortTime } from '../../../lib/format';

export default function Article() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const article = useQuery({
    queryKey: ['knowledge', 'article', id],
    queryFn: () => api.knowledge.article(id ?? ''),
  });

  if (article.isPending) return <Loading />;
  if (!article.data) return <EmptyState title="Article not found" body="It may have been removed." />;
  const a = article.data;
  return (
    <ScrollView contentContainerStyle={{ padding: 16, gap: 12, paddingBottom: 40 }}>
      <Stack.Screen options={{ title: a.category?.name ?? 'Knowledge Hub' }} />
      <Text accessibilityRole="header" style={{ fontSize: 24, fontWeight: '800', color: colors.ink }}>
        {a.title}
      </Text>
      <Muted>
        {a.updatedBy ? `Updated by ${a.updatedBy.name}, ` : 'Updated '}
        {shortTime(a.updatedAt)}
      </Muted>
      <ArticleBody body={a.body} />
      <MessageFiles attachments={a.attachments} />
    </ScrollView>
  );
}
