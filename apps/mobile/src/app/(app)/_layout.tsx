import { colors } from '@lemonfizz/shared';
import { Stack } from 'expo-router';
import { useEffect } from 'react';
import { registerForPush, useNotificationTaps } from '../../lib/push';
import { RealtimeProvider } from '../../lib/realtime';

/** Everything behind sign-in: one realtime socket, push registration and notification taps. */
export default function AppLayout() {
  useNotificationTaps();
  useEffect(() => {
    registerForPush().catch((err) => console.warn('Push registration failed', err));
  }, []);

  return (
    <RealtimeProvider>
      <Stack
        screenOptions={{
          headerTintColor: colors.ink,
          headerStyle: { backgroundColor: colors.cream },
          headerShadowVisible: false,
          contentStyle: { backgroundColor: colors.cream },
          headerBackButtonDisplayMode: 'minimal',
        }}
      >
        <Stack.Screen name="(tabs)" options={{ headerShown: false }} />
        <Stack.Screen name="chat/[id]" options={{ title: 'Chat' }} />
        <Stack.Screen name="directory" options={{ title: 'Vendor directory' }} />
        <Stack.Screen name="availability" options={{ title: 'Availability' }} />
      </Stack>
    </RealtimeProvider>
  );
}
