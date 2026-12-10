import type { ConfigContext, ExpoConfig } from 'expo/config';

/**
 * Build-time app config. Values come from EAS build profiles (eas.json) or your shell:
 *
 *   EXPO_PUBLIC_API_URL   API origin the app talks to, e.g. https://api.hub.example.com
 *   HUB_WEB_HOST          Host serving the web app and magic links, e.g. hub.example.com.
 *                         Used for iOS universal links and Android app links so emailed
 *                         sign-in links open the app directly.
 *   EAS_PROJECT_ID        From `npx eas-cli@latest init`. Needed for Expo push tokens.
 *   GOOGLE_SERVICES_JSON  Path to google-services.json (an EAS file secret) for Android push (FCM).
 *
 * Bundle identifiers are placeholders until the store accounts are set up.
 */
const webHost = process.env.HUB_WEB_HOST ?? 'hub.example.com';
const bundleId = process.env.APP_BUNDLE_ID ?? 'au.com.lemonfizz.hub';

export default ({ config }: ConfigContext): ExpoConfig => ({
  ...config,
  name: 'Lemon Fizz Hub',
  slug: 'lemonfizz-hub',
  version: '0.1.0',
  scheme: 'lemonfizzhub',
  orientation: 'portrait',
  icon: './assets/icon.png',
  userInterfaceStyle: 'light',
  ios: {
    bundleIdentifier: bundleId,
    supportsTablet: true,
    associatedDomains: [`applinks:${webHost}`],
    infoPlist: {
      ITSAppUsesNonExemptEncryption: false,
    },
  },
  android: {
    package: bundleId,
    googleServicesFile: process.env.GOOGLE_SERVICES_JSON,
    adaptiveIcon: {
      backgroundColor: '#FFF9E6',
      foregroundImage: './assets/android-icon-foreground.png',
      backgroundImage: './assets/android-icon-background.png',
      monochromeImage: './assets/android-icon-monochrome.png',
    },
    predictiveBackGestureEnabled: false,
    intentFilters: [
      {
        action: 'VIEW',
        autoVerify: true,
        data: [{ scheme: 'https', host: webHost, pathPrefix: '/auth/verify' }],
        category: ['BROWSABLE', 'DEFAULT'],
      },
    ],
  },
  web: {
    favicon: './assets/favicon.png',
  },
  plugins: [
    'expo-router',
    'expo-secure-store',
    [
      'expo-image-picker',
      {
        photosPermission: 'Lemon Fizz Hub lets you choose photos and videos to share in your chats.',
        cameraPermission: 'Lemon Fizz Hub uses the camera when you take a photo to share in a chat.',
        microphonePermission: false,
      },
    ],
    [
      'expo-calendar',
      {
        calendarPermission:
          'Lemon Fizz Hub adds your shifts to a calendar of their own on this phone and keeps them up to date.',
      },
    ],
    [
      'expo-notifications',
      {
        color: '#1F7A4D',
        defaultChannel: 'default',
      },
    ],
  ],
  extra: {
    eas: process.env.EAS_PROJECT_ID ? { projectId: process.env.EAS_PROJECT_ID } : undefined,
  },
});
