# ADR 0004: Push notifications through Expo's push service

**Status:** accepted · December 2026

## Decision

The worker sends push notifications through Expo's push service, which delivers to APNs (Apple) and FCM
(Google). Tokens are stored per device; receipts are checked and dead tokens disabled. Users who are
viewing a conversation are skipped; badges show unread messages plus unread notifications.

## Why

One API and one credential set to manage, free at LFC's volume, and supported directly by the Expo app.

## Consequences

- Delivery depends on Expo's service as well as Apple's and Google's. The `PushProvider` interface in
  the API keeps a direct APNs/FCM sender possible later without touching callers.
