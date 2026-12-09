# ADR 0002: Expo (React Native) for the iOS and Android apps

**Status:** accepted · December 2026 · supersedes the native SwiftUI mockup as the build target

## Context

The mockup is native SwiftUI (iPhone only). LFC needs iPhone, Android, tablets and desktop, with
accessibility from day one, on a limited budget.

## Options

1. Native SwiftUI + native Kotlin: best platform feel, two codebases, roughly double the mobile effort.
2. Web app only (PWA): cheapest, but weaker push notifications on iPhone, no app store presence, and
   less reliable screen-reader behaviour for complex screens.
3. **Expo (React Native):** one codebase for iOS and Android with native UI components, native
   accessibility (VoiceOver, TalkBack, Dynamic Type), native push, and cloud builds without a Mac.

## Decision

Option 3. The SwiftUI mockup remains the reference for layout, flows and tone.

## Consequences

- Shares the API client, types and permission logic with the web app.
- Store builds and submissions run through EAS; JavaScript-only fixes can ship as over-the-air updates.
- Expo SDK upgrades about twice a year are part of maintenance.
