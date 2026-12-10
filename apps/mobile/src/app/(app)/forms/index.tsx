import { closesSoon, colors, type MyFormDto } from '@lemonfizz/shared';
import { router } from 'expo-router';
import { Pressable, RefreshControl, ScrollView, Text, View } from 'react-native';
import { Card, EmptyState, Loading, Muted, Tag } from '../../../components/ui';
import { shortTime } from '../../../lib/format';
import { useMyForms } from '../../../lib/queries';

const formStatus = (f: MyFormDto) =>
  !f.open
    ? f.submittedAt
      ? 'Closed, answered'
      : 'Closed'
    : f.submittedAt
      ? 'Answered'
      : closesSoon(f.closesAt)
        ? 'Due soon'
        : 'To do';

/** Forms from Lemon Fizz: the ones to fill in first. */
export default function Forms() {
  const list = useMyForms();
  if (list.isPending) return <Loading />;
  return (
    <ScrollView
      contentContainerStyle={{ padding: 16, gap: 12, paddingBottom: 40 }}
      refreshControl={<RefreshControl refreshing={list.isRefetching} onRefresh={() => void list.refetch()} />}
    >
      {list.data?.length ? (
        list.data.map((f) => {
          const status = formStatus(f);
          const details = [
            f.business ? `For ${f.business.name}` : null,
            f.closesAt ? `${f.open ? 'Closes' : 'Closed'} ${shortTime(f.closesAt)}` : null,
          ]
            .filter(Boolean)
            .join(' · ');
          return (
            <Pressable
              key={f.id}
              accessibilityRole="button"
              accessibilityLabel={`${f.title}. ${status}. ${details}`}
              accessibilityHint={f.open && !f.submittedAt ? 'Opens the form to fill in' : 'Opens the form'}
              onPress={() => router.push(`/forms/${f.id}`)}
            >
              <Card style={{ gap: 6, opacity: f.open ? 1 : 0.75 }}>
                <View style={{ flexDirection: 'row', gap: 6 }}>
                  <Tag label={status} />
                </View>
                <Text style={{ fontSize: 17, fontWeight: '700', color: colors.ink }}>{f.title}</Text>
                {details ? <Muted>{details}</Muted> : null}
              </Card>
            </Pressable>
          );
        })
      ) : (
        <EmptyState
          title="Nothing to fill in"
          body="When Lemon Fizz sends you a form, it shows up here and you'll get a notification."
        />
      )}
    </ScrollView>
  );
}
