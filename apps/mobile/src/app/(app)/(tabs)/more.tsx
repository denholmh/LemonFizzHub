import { colors } from '@lemonfizz/shared';
import Constants from 'expo-constants';
import { router } from 'expo-router';
import { Linking, Pressable, ScrollView, StyleSheet, Text } from 'react-native';
import { Button, Card, Muted, TOUCH } from '../../../components/ui';
import { useMe, useSession } from '../../../lib/session';

function Row({ label, hint, onPress }: { label: string; hint?: string; onPress: () => void }) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityHint={hint}
      onPress={onPress}
      style={({ pressed }) => [s.row, pressed && { opacity: 0.6 }]}
    >
      <Text style={s.rowText}>{label}</Text>
      <Text importantForAccessibility="no" style={s.chevron}>
        ›
      </Text>
    </Pressable>
  );
}

export default function More() {
  const me = useMe();
  const { signOut } = useSession();

  return (
    <ScrollView contentContainerStyle={{ padding: 16, gap: 16 }}>
      <Card>
        <Text style={{ fontSize: 20, fontWeight: '700', color: colors.ink }}>{me.name}</Text>
        <Muted>{me.email}</Muted>
        {me.phone ? <Muted>{me.phone}</Muted> : null}
        {me.businesses.length ? <Muted>{me.businesses.map((b) => b.name).join(', ')}</Muted> : null}
      </Card>

      <Card style={{ paddingVertical: 4 }}>
        <Row label="Vendor directory" onPress={() => router.push('/directory')} />
        <Row
          label="Notification settings"
          hint="Opens this app's settings on your phone"
          onPress={() => Linking.openSettings()}
        />
      </Card>

      <Button label="Sign out" variant="secondary" onPress={() => void signOut()} />
      <Muted>Version {Constants.expoConfig?.version ?? 'dev'}</Muted>
    </ScrollView>
  );
}

const s = StyleSheet.create({
  row: { minHeight: TOUCH, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  rowText: { fontSize: 17, color: colors.ink },
  chevron: { fontSize: 24, color: colors.muted },
});
