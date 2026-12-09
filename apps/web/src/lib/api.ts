import { createApiClient, type TokenStore } from '@lemonfizz/client';

declare global {
  interface Window {
    __LF_CONFIG__?: { apiUrl?: string };
  }
}

export const API_URL =
  window.__LF_CONFIG__?.apiUrl ?? import.meta.env.VITE_API_URL ?? 'http://localhost:4000';

/**
 * Web keeps the access token in memory only. The refresh token is an httpOnly cookie
 * the browser sends to the API's /auth routes, so scripts can never read it.
 */
let accessToken: string | null = null;
const tokens: TokenStore = {
  getAccessToken: () => accessToken,
  setAccessToken: (t) => {
    accessToken = t;
  },
  getRefreshToken: async () => null,
  setRefreshToken: async () => {},
};

const signedOutListeners = new Set<() => void>();
export const onSignedOut = (fn: () => void) => {
  signedOutListeners.add(fn);
  return () => signedOutListeners.delete(fn);
};

export const api = createApiClient({
  baseUrl: API_URL,
  tokens,
  credentials: 'include',
  onSignedOut: () => {
    for (const fn of signedOutListeners) fn();
  },
});
