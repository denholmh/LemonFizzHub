import Ionicons from '@expo/vector-icons/Ionicons';
import { colors } from '@lemonfizz/shared';
import { Tabs } from 'expo-router';
import type { ComponentProps } from 'react';
import type { ColorValue } from 'react-native';
import { useUnreadMessages } from '../../../lib/queries';
import { useMe } from '../../../lib/session';

type IconName = ComponentProps<typeof Ionicons>['name'];
const icon =
  (name: IconName) =>
  ({ color, size }: { color: ColorValue; size: number }) => (
    <Ionicons
      name={name}
      color={typeof color === 'number' || color == null ? undefined : color}
      size={size}
    />
  );

/**
 * Same four tabs for everyone, labelled for the role (from the mockup):
 * vendors see Home / My shifts; admins see Today / Roster.
 */
export default function TabsLayout() {
  const me = useMe();
  const unread = useUnreadMessages();

  return (
    <Tabs
      screenOptions={{
        tabBarActiveTintColor: colors.leaf,
        tabBarInactiveTintColor: colors.muted,
        tabBarStyle: { backgroundColor: colors.white },
        tabBarLabelStyle: { fontSize: 13, fontWeight: '600' },
        headerStyle: { backgroundColor: colors.cream },
        headerShadowVisible: false,
        headerTitleStyle: { fontWeight: '700', color: colors.ink },
        sceneStyle: { backgroundColor: colors.cream },
      }}
    >
      <Tabs.Screen
        name="index"
        options={{ title: me.isAdmin ? 'Today' : 'Home', tabBarIcon: icon('home-outline') }}
      />
      <Tabs.Screen
        name="shifts"
        options={{ title: me.isAdmin ? 'Roster' : 'My shifts', tabBarIcon: icon('calendar-outline') }}
      />
      <Tabs.Screen
        name="messages"
        options={{
          title: 'Messages',
          tabBarIcon: icon('chatbubbles-outline'),
          tabBarBadge: unread > 0 ? (unread > 99 ? '99+' : unread) : undefined,
          tabBarBadgeStyle: { backgroundColor: colors.leaf, color: colors.white },
        }}
      />
      <Tabs.Screen name="more" options={{ title: 'More', tabBarIcon: icon('menu-outline') }} />
    </Tabs>
  );
}
