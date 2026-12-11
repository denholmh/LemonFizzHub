import * as Application from 'expo-application';
import Constants from 'expo-constants';
import * as Device from 'expo-device';
import * as Notifications from 'expo-notifications';
import { router } from 'expo-router';
import { useEffect } from 'react';
import { Platform } from 'react-native';
import { api } from './api';
import { secureStorage } from './secureStorage';

const PUSH_TOKEN_KEY = 'lf.pushToken';

/** Show banners for pushes that arrive while the app is open (the server already skips the open chat). */
export function configureNotificationHandler() {
  if (Platform.OS === 'web') return;
  Notifications.setNotificationHandler({
    handleNotification: async () => ({
      shouldShowBanner: true,
      shouldShowList: true,
      shouldPlaySound: true,
      shouldSetBadge: true,
    }),
  });
}

/** Android channels must exist before the first notification; names show in system settings. */
async function ensureAndroidChannels() {
  if (Platform.OS !== 'android') return;
  await Promise.all([
    Notifications.setNotificationChannelAsync('messages', {
      name: 'Messages',
      importance: Notifications.AndroidImportance.HIGH,
    }),
    Notifications.setNotificationChannelAsync('roster', {
      name: 'Shifts and roster',
      importance: Notifications.AndroidImportance.HIGH,
    }),
    Notifications.setNotificationChannelAsync('default', {
      name: 'General',
      importance: Notifications.AndroidImportance.DEFAULT,
    }),
  ]);
}

export type PushRegistration =
  | { status: 'registered'; token: string }
  | { status: 'denied' }
  | { status: 'unsupported'; reason: string };

/**
 * Asks for permission (once), gets this device's Expo push token and registers it with the
 * API. Safe to call on every launch: the API upserts by token.
 */
export async function registerForPush(): Promise<PushRegistration> {
  if (Platform.OS === 'web') return { status: 'unsupported', reason: 'web' };
  if (!Device.isDevice) return { status: 'unsupported', reason: 'simulator' };

  await ensureAndroidChannels();

  let { status } = await Notifications.getPermissionsAsync();
  if (status !== 'granted') {
    ({ status } = await Notifications.requestPermissionsAsync());
  }
  if (status !== 'granted') return { status: 'denied' };

  const projectId = Constants.expoConfig?.extra?.eas?.projectId ?? Constants.easConfig?.projectId;
  if (!projectId) return { status: 'unsupported', reason: 'missing EAS project id' };

  const { data: token } = await Notifications.getExpoPushTokenAsync({ projectId });
  await api.devices.register(
    Platform.OS === 'ios' ? 'ios' : 'android',
    token,
    Application.nativeApplicationVersion ?? undefined,
  );
  await secureStorage.set(PUSH_TOKEN_KEY, token);
  return { status: 'registered', token };
}

export async function unregisterPush() {
  const token = await secureStorage.get(PUSH_TOKEN_KEY);
  if (!token) return;
  await api.devices.unregister(token);
  await secureStorage.remove(PUSH_TOKEN_KEY);
}

/** Where a tapped notification should take the user. */
function routeFor(data: Record<string, unknown> | undefined): string | null {
  if (!data) return null;
  if (typeof data.conversationId === 'string') return `/chat/${data.conversationId}`;
  if (typeof data.availabilityRequestId === 'string') return '/availability';
  if (
    data.type === 'renewal.requested' ||
    data.type === 'agreement.sign_requested' ||
    data.type === 'document.expiring' ||
    (data.type === 'document.expired' && data.forAdmins !== true)
  )
    return '/business';
  if (typeof data.type === 'string' && /^(shift|cover)\./.test(data.type)) return '/shifts';
  if (typeof data.announcementId === 'string') return '/announcements';
  if (typeof data.formAssignmentId === 'string') return '/forms';
  if (typeof data.taskId === 'string') return '/tasks';
  return '/';
}

/** Opens the right screen when a notification is tapped, including the one that launched the app. */
export function useNotificationTaps() {
  useEffect(() => {
    if (Platform.OS === 'web') return;
    const open = (response: Notifications.NotificationResponse | null) => {
      const target = routeFor(
        response?.notification.request.content.data as Record<string, unknown> | undefined,
      );
      if (target) router.push(target);
    };
    open(Notifications.getLastNotificationResponse());
    const sub = Notifications.addNotificationResponseReceivedListener(open);
    return () => sub.remove();
  }, []);
}
