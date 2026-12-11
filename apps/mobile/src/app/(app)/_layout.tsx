import { colors } from '@lemonfizz/shared';
import { Stack } from 'expo-router';
import { useEffect } from 'react';
import { registerForPush, useNotificationTaps } from '../../lib/push';
import { RealtimeProvider } from '../../lib/realtime';
import { useCalendarSync } from '../../lib/useCalendarSync';

/**
 * Everything behind sign-in: one realtime socket, push registration, notification taps and
 * keeping the phone's calendar in step with the person's shifts.
 */
export default function AppLayout() {
  useNotificationTaps();
  useCalendarSync();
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
        <Stack.Screen name="business" options={{ title: 'My business' }} />
        <Stack.Screen name="fizz" options={{ title: 'Ask Fizz' }} />
        <Stack.Screen name="availability" options={{ title: 'Availability' }} />
        <Stack.Screen name="announcements/index" options={{ title: 'Announcements' }} />
        <Stack.Screen name="announcements/new" options={{ title: 'New announcement' }} />
        <Stack.Screen name="knowledge/index" options={{ title: 'Knowledge Hub' }} />
        <Stack.Screen name="knowledge/[id]" options={{ title: 'Article' }} />
        <Stack.Screen name="forms/index" options={{ title: 'Forms' }} />
        <Stack.Screen name="forms/[id]" options={{ title: 'Form' }} />
        <Stack.Screen name="tasks" options={{ title: 'Tasks' }} />
      </Stack>
    </RealtimeProvider>
  );
}
