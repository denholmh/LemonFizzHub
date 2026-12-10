import { Alert, Platform } from 'react-native';

/**
 * Asks before doing something. A native alert on phones; the browser's confirm box in the web
 * preview, where React Native's Alert does nothing.
 */
export function confirm(
  title: string,
  message: string,
  action: string,
  options: { destructive?: boolean; cancel?: string } = {},
): Promise<boolean> {
  if (Platform.OS === 'web') {
    return Promise.resolve(globalThis.confirm?.(`${title}\n\n${message}`) ?? false);
  }
  return new Promise((resolve) => {
    Alert.alert(
      title,
      message,
      [
        { text: options.cancel ?? 'Cancel', style: 'cancel', onPress: () => resolve(false) },
        {
          text: action,
          style: options.destructive ? 'destructive' : 'default',
          onPress: () => resolve(true),
        },
      ],
      { cancelable: true, onDismiss: () => resolve(false) },
    );
  });
}

/** Tells the person something that needs no answer. */
export function notify(title: string, message?: string) {
  if (Platform.OS === 'web') {
    globalThis.alert?.(message ? `${title}\n\n${message}` : title);
    return;
  }
  Alert.alert(title, message);
}
