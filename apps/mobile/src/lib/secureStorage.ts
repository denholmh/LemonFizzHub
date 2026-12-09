import * as SecureStore from 'expo-secure-store';

/** iOS Keychain / Android Keystore. Readable after first unlock so a backgrounded app can refresh. */
export const secureStorage = {
  get: (key: string) => SecureStore.getItemAsync(key),
  set: (key: string, value: string) =>
    SecureStore.setItemAsync(key, value, { keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK }),
  remove: (key: string) => SecureStore.deleteItemAsync(key),
};
