import { createApiClient, type TokenStore } from '@lemonfizz/client';
import { secureStorage } from './secureStorage';

/**
 * API origin, inlined at build time from the EAS profile (see eas.json).
 * On the Android emulator, use http://10.0.2.2:4000 to reach an API on your computer.
 */
export const API_URL = process.env.EXPO_PUBLIC_API_URL ?? 'http://localhost:4000';

const REFRESH_KEY = 'lf.refreshToken';

/**
 * The access token lives in memory only. The refresh token is kept in the iOS Keychain /
 * Android Keystore (see secureStorage.ts).
 */
let accessToken: string | null = null;
const tokens: TokenStore = {
  getAccessToken: () => accessToken,
  setAccessToken: (t) => {
    accessToken = t;
  },
  getRefreshToken: () => secureStorage.get(REFRESH_KEY),
  setRefreshToken: async (t) => {
    if (t) await secureStorage.set(REFRESH_KEY, t);
    else await secureStorage.remove(REFRESH_KEY);
  },
};

const signedOutListeners = new Set<() => void>();
export const onSignedOut = (fn: () => void) => {
  signedOutListeners.add(fn);
  return () => {
    signedOutListeners.delete(fn);
  };
};

export const api = createApiClient({
  baseUrl: API_URL,
  tokens,
  onSignedOut: () => {
    for (const fn of signedOutListeners) fn();
  },
});
