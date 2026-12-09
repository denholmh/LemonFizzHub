/**
 * Web build of the mobile app is for previews and automated UI checks only; the real web app
 * (apps/web) keeps refresh tokens in an httpOnly cookie instead.
 */
export const secureStorage = {
  get: async (key: string) => globalThis.localStorage?.getItem(key) ?? null,
  set: async (key: string, value: string) => globalThis.localStorage?.setItem(key, value),
  remove: async (key: string) => globalThis.localStorage?.removeItem(key),
};
