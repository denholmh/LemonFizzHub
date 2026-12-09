import type { DirectoryBusinessDto, PersonContact } from '@lemonfizz/shared';
import { colors } from '@lemonfizz/shared';
import { router } from 'expo-router';
import { useMemo, useState } from 'react';
import { Linking, Pressable, SectionList, StyleSheet, Text, TextInput, View } from 'react-native';
import { EmptyState, Loading, TOUCH } from '../../components/ui';
import { api } from '../../lib/api';
import { useDirectory } from '../../lib/queries';
import { useMe } from '../../lib/session';

function matches(b: DirectoryBusinessDto, q: string) {
  const hay = [b.name, b.craft ?? '', ...b.shops.map((s) => s.name), ...b.people.map((p) => p.name)]
    .join(' ')
    .toLowerCase();
  return hay.includes(q);
}

/** Every vendor's contact details, visible to all signed-in users (confirmed with the owner). */
export default function Directory() {
  const me = useMe();
  const directory = useDirectory();
  const [query, setQuery] = useState('');

  const sections = useMemo(() => {
    const q = query.trim().toLowerCase();
    return (directory.data ?? [])
      .filter((b) => !q || matches(b, q))
      .map((b) => ({ business: b, data: b.people }));
  }, [directory.data, query]);

  async function message(person: PersonContact) {
    const conversation = await api.conversations.openDirect(person.id);
    router.push(`/chat/${conversation.id}`);
  }

  if (directory.isPending) return <Loading />;

  return (
    <SectionList
      sections={sections}
      keyExtractor={(p) => p.id}
      stickySectionHeadersEnabled={false}
      contentContainerStyle={{ padding: 16, gap: 4 }}
      ListHeaderComponent={
        <TextInput
          accessibilityLabel="Search vendors"
          placeholder="Search by name, craft or shop"
          placeholderTextColor={colors.muted}
          value={query}
          onChangeText={setQuery}
          autoCorrect={false}
          style={s.search}
        />
      }
      ListEmptyComponent={<EmptyState title="No matches" />}
      renderSectionHeader={({ section: { business: b } }) => (
        <View style={s.section} accessible accessibilityRole="header">
          <Text style={s.business}>{b.name}</Text>
          <Text style={s.meta}>
            {[b.craft, b.shops.map((x) => x.name).join(', ')].filter(Boolean).join(' · ')}
          </Text>
          {b.confidential ? (
            <Text style={s.confidential}>
              Plan: {b.confidential.planTier ?? '—'}
              {b.confidential.privateNotes ? ` · ${b.confidential.privateNotes}` : ''}
            </Text>
          ) : null}
        </View>
      )}
      renderItem={({ item: p }) => (
        <View style={s.person}>
          <Text style={s.name}>{p.name}</Text>
          <View style={s.actions}>
            <Action
              label="Email"
              a11y={`Email ${p.name}, ${p.email}`}
              onPress={() => Linking.openURL(`mailto:${p.email}`)}
            />
            {p.phone ? (
              <Action
                label="Call"
                a11y={`Call ${p.name}, ${p.phone}`}
                onPress={() => Linking.openURL(`tel:${p.phone?.replace(/\s/g, '')}`)}
              />
            ) : null}
            {p.id !== me.id ? (
              <Action label="Message" a11y={`Message ${p.name} in the app`} onPress={() => void message(p)} />
            ) : null}
          </View>
          <Text style={s.meta} selectable>
            {p.email}
            {p.phone ? ` · ${p.phone}` : ''}
          </Text>
        </View>
      )}
    />
  );
}

function Action({ label, a11y, onPress }: { label: string; a11y: string; onPress: () => void }) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={a11y}
      onPress={onPress}
      style={({ pressed }) => [s.action, pressed && { opacity: 0.6 }]}
    >
      <Text style={s.actionText}>{label}</Text>
    </Pressable>
  );
}

const s = StyleSheet.create({
  search: {
    minHeight: TOUCH,
    borderRadius: 12,
    paddingHorizontal: 14,
    fontSize: 17,
    backgroundColor: colors.white,
    color: colors.ink,
    marginBottom: 8,
  },
  section: { paddingTop: 16, paddingBottom: 4, gap: 2 },
  business: { fontSize: 19, fontWeight: '700', color: colors.ink },
  meta: { fontSize: 14, color: colors.muted },
  confidential: { fontSize: 14, color: colors.alert },
  person: { backgroundColor: colors.white, borderRadius: 14, padding: 12, gap: 8 },
  name: { fontSize: 17, fontWeight: '600', color: colors.ink },
  actions: { flexDirection: 'row', gap: 8, flexWrap: 'wrap' },
  action: {
    minHeight: 44,
    paddingHorizontal: 16,
    borderRadius: 22,
    justifyContent: 'center',
    backgroundColor: colors.cream,
  },
  actionText: { fontSize: 15, fontWeight: '600', color: colors.leaf },
});
