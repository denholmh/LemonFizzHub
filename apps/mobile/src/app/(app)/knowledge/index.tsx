import { colors } from '@lemonfizz/shared';
import { useQuery } from '@tanstack/react-query';
import { router } from 'expo-router';
import { useEffect, useState } from 'react';
import { Pressable, RefreshControl, ScrollView, Text, TextInput, View } from 'react-native';
import { Card, Chips, EmptyState, Loading, Muted, Tag } from '../../../components/ui';
import { api } from '../../../lib/api';

/** The Knowledge Hub on the phone: search, a category at a time, and the articles. */
export default function Knowledge() {
  const [q, setQ] = useState('');
  const [search, setSearch] = useState('');
  const [category, setCategory] = useState('all');
  const hub = useQuery({
    queryKey: ['knowledge', 'hub', search, category],
    queryFn: () =>
      api.knowledge.hub({ q: search || undefined, categoryId: category === 'all' ? undefined : category }),
  });

  useEffect(() => {
    const t = setTimeout(() => setSearch(q.trim()), 300);
    return () => clearTimeout(t);
  }, [q]);

  return (
    <ScrollView
      keyboardShouldPersistTaps="handled"
      contentContainerStyle={{ padding: 16, gap: 12, paddingBottom: 32 }}
      refreshControl={<RefreshControl refreshing={hub.isRefetching} onRefresh={() => void hub.refetch()} />}
    >
      <TextInput
        accessibilityLabel="Search the Knowledge Hub"
        placeholder="Search articles"
        placeholderTextColor={colors.muted}
        value={q}
        onChangeText={setQ}
        returnKeyType="search"
        style={{
          minHeight: 48,
          borderWidth: 1,
          borderColor: '#E5DCC0',
          borderRadius: 12,
          paddingHorizontal: 14,
          fontSize: 17,
          backgroundColor: colors.white,
          color: colors.ink,
        }}
      />
      {hub.data?.categories.length ? (
        <Chips<string>
          label="Category"
          value={category}
          onChange={setCategory}
          options={[
            { value: 'all', label: 'All' },
            ...hub.data.categories.map((c) => ({ value: c.id, label: `${c.name} (${c.articleCount})` })),
          ]}
        />
      ) : null}
      {hub.isPending ? (
        <Loading />
      ) : hub.data?.articles.length ? (
        hub.data.articles.map((a) => (
          <Pressable
            key={a.id}
            accessibilityRole="button"
            accessibilityLabel={[a.title, a.pinned ? 'Pinned' : null, a.category?.name, a.excerpt]
              .filter(Boolean)
              .join('. ')}
            onPress={() => router.push(`/knowledge/${a.id}`)}
          >
            <Card style={{ gap: 6 }}>
              {a.pinned || a.category ? (
                <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
                  {a.pinned ? <Tag label="Pinned" /> : null}
                  {a.category ? <Tag label={a.category.name} /> : null}
                </View>
              ) : null}
              <Text style={{ fontSize: 17, fontWeight: '700', color: colors.ink }}>{a.title}</Text>
              <Muted>{a.excerpt}</Muted>
            </Card>
          </Pressable>
        ))
      ) : (
        <EmptyState
          title={search ? 'Nothing matches that' : 'No articles yet'}
          body={
            search
              ? 'Try other words, or ask in your shop chat.'
              : 'Guides and procedures from Lemon Fizz will appear here.'
          }
        />
      )}
    </ScrollView>
  );
}
