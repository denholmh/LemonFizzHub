# 7. Mobile release (iOS and Android)

The apps are built and submitted with Expo Application Services (EAS). Builds run on Expo's servers, so
nobody needs a Mac to ship the iPhone app.

## One-time set-up

| Step                    | Who       | Notes                                                                                                                                                                                                     |
| ----------------------- | --------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Apple Developer Program | LFC       | Enrol as an organisation (needs a D-U-N-S number), A$149 a year. LFC should own the account; add the developer as an admin.                                                                               |
| Google Play Console     | LFC       | One-off US$25 registration as an organisation.                                                                                                                                                            |
| Expo account            | LFC       | Create an organisation and invite the developer. The free plan is enough to start.                                                                                                                        |
| Link the project        | Developer | In `apps/mobile`: `npx eas-cli@latest init`. Put the project ID in the EAS environment as `EAS_PROJECT_ID` (needed for push tokens).                                                                      |
| Bundle ID               | Together  | `au.com.lemonfizz.hub` is a placeholder; confirm it before the first store build (set `APP_BUNDLE_ID`). It can't change after release.                                                                    |
| iOS signing and push    | Developer | `eas build -p ios` creates the certificates, provisioning profile and APNs key and stores them with Expo.                                                                                                 |
| Android push (FCM)      | Developer | Create a Firebase project, add the Android app, upload the FCM V1 service-account key to Expo (`eas credentials`), and store `google-services.json` as an EAS file variable named `GOOGLE_SERVICES_JSON`. |
| API addresses           | Developer | `eas.json` holds `EXPO_PUBLIC_API_URL` and `HUB_WEB_HOST` per profile; replace the `example.com` placeholders.                                                                                            |
| GitHub                  | Developer | Add an `EXPO_TOKEN` secret so the _Mobile build_ workflow can start builds.                                                                                                                               |

## Sign-in links that open the app

Emailed sign-in links point at `https://hub.<domain>/auth/verify…`. With these set, the phone opens the
app instead of the browser:

- **iOS universal links:** the app declares `applinks:hub.<domain>`; the web container publishes
  `/.well-known/apple-app-site-association` when `APPLE_APP_ID` (`TEAMID.bundle-id`) is set in the
  server's `.env`.
- **Android app links:** the app declares a verified intent filter for `/auth/verify`; the web container
  publishes `/.well-known/assetlinks.json` when `ANDROID_PACKAGE` and `ANDROID_CERT_SHA256` are set.
  The fingerprint is the app-signing key's SHA-256 from Play Console (_App integrity_), or from
  `eas credentials` for internal builds.

The 6-digit code in the same email always works as a fallback.

## Build profiles

| Profile       | For                                 | Distribution                                                |
| ------------- | ----------------------------------- | ----------------------------------------------------------- |
| `development` | The developer, with live reload     | Internal (dev client)                                       |
| `preview`     | Claire and testers, against staging | Internal: an install link for registered iPhones and an APK |
| `production`  | The stores                          | TestFlight → App Store; Play internal testing → production  |

Start a build from GitHub (_Actions → Mobile build_, pick profile and platform, optionally auto-submit)
or locally:

```bash
cd apps/mobile && npx eas-cli@latest build --profile preview --platform all
```

## Store submission checklist

- App name, subtitle, description, keywords, support URL, privacy policy URL.
- Screenshots at the iPhone and iPad sizes App Store Connect asks for (the app supports tablets), and Android phone screenshots.
- App Privacy answers (Apple) and Data safety form (Google): email, name, phone, messages and device
  push token are collected; used for app functionality; not sold; not used for tracking. Calendar
  access is used only to add the person's shifts to a calendar of the app's own on the phone;
  nothing is read from their other calendars or sent to the server.
- A demo login for the reviewers (a vendor account on a demo business that accepts a fixed code, or a
  reviewer-only sign-in path). Apple rejects apps it cannot sign in to.
- Account deletion: Apple requires an in-app way to request deletion; release 1 adds _Request account
  deletion_ under More, which notifies the owner.

## Updates

- **Store releases** for native changes (new permissions, SDK upgrades). Versions increment
  automatically (`appVersionSource: remote`, `autoIncrement`).
- **Development builds** need rebuilding when a native module is added. Calendar sync added
  `expo-calendar`, so a development build made before it fails to open the app until it is rebuilt.
- **Over-the-air updates** (EAS Update) can ship JavaScript-only fixes without store review once
  `expo-updates` is added; the `preview` and `production` profiles already name update channels.
- Expo SDK upgrades roughly twice a year, kept within a release or two of current.
