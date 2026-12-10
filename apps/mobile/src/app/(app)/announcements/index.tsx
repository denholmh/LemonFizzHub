import { type AnnouncementDto, colors } from '@lemonfizz/shared';
import { useQueryClient } from '@tanstack/react-query';
import { router } from 'expo-router';
import { useEffect, useState } from 'react';
import { AccessibilityInfo, RefreshControl, ScrollView, Text, View } from 'react-native';
import { MessageFiles } from '../../../components/attachments';
import { Button, Card, EmptyState, Loading, Muted, Tag } from '../../../components/ui';
import { api } from '../../../lib/api';
import { notify } from '../../../lib/confirm';
import { shortTime } from '../../../lib/format';
import { announcementsKey, useAnnouncements } from '../../../lib/queries';
import { can, errorMessage } from '../../../lib/rostering';
import { useMe } from '../../../lib/session';

/** Announcements sent to the person: pinned first, then newest. Opening the screen marks them read. */
export default function Announcements() {
  const list = useAnnouncements();
  const me = useMe();
  const publisher = me.isAdmin && can(me, 'announcements.publish');
  const queryClient = useQueryClient();
  const [busy, setBusy] = useState<string | null>(null);

  // Everything on screen has been seen.
  useEffect(() => {
    const unread = (list.data ?? []).filter((a) => !a.readAt);
    if (unread.length === 0) return;
    void Promise.all(unread.map((a) => api.announcements.read(a.id).catch(() => undefined))).then(() =>
      queryClient.invalidateQueries({ queryKey: announcementsKey }),
    );
  }, [list.data, queryClient]);

  async function acknowledge(a: AnnouncementDto) {
    setBusy(a.id);
    try {
      await api.announcements.acknowledge(a.id);
      await queryClient.invalidateQueries({ queryKey: announcementsKey });
      AccessibilityInfo.announceForAccessibility('Acknowledged');
    } catch (err) {
      notify('Could not acknowledge', errorMessage(err, 'Please try again.'));
    } finally {
      setBusy(null);
    }
  }

  if (list.isPending) return <Loading />;
  return (
    <ScrollView
      contentContainerStyle={{ padding: 16, gap: 12, paddingBottom: 32 }}
      refreshControl={<RefreshControl refreshing={list.isRefetching} onRefresh={() => void list.refetch()} />}
    >
      {publisher ? (
        <Button
          label="New announcement"
          variant="secondary"
          onPress={() => router.push('/announcements/new')}
        />
      ) : null}
      {list.data?.length ? (
        list.data.map((a) => {
          const needsAck = a.requiresAck && !a.acknowledgedAt;
          return (
            <Card
              key={a.id}
              style={[{ gap: 8 }, needsAck ? { borderLeftWidth: 5, borderLeftColor: colors.zest } : null]}
            >
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
                {a.pinned ? <Tag label="Pinned" /> : null}
                {a.readAt ? null : <Tag tone="lemon" label="New" />}
              </View>
              <Text accessibilityRole="header" style={{ fontSize: 18, fontWeight: '700', color: colors.ink }}>
                {a.title}
              </Text>
              <Muted>
                {a.author ? `${a.author.name}, ` : ''}
                {shortTime(a.publishedAt)}
              </Muted>
              <Text style={{ fontSize: 16, lineHeight: 23, color: colors.ink }}>{a.body}</Text>
              <MessageFiles attachments={a.attachments} />
              {a.requiresAck ? (
                a.acknowledgedAt ? (
                  <Tag tone="leaf" label="✓ Acknowledged" />
                ) : (
                  <Button label="I've read this" busy={busy === a.id} onPress={() => void acknowledge(a)} />
                )
              ) : null}
            </Card>
          );
        })
      ) : (
        <EmptyState
          title="No announcements"
          body="When Lemon Fizz sends news to you or your shop, it shows up here and you'll get a notification."
        />
      )}
    </ScrollView>
  );
}
