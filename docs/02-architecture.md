# 2. Architecture

## Overview

```mermaid
flowchart LR
  subgraph Clients
    W[Web app<br/>React + Vite]
    M[iOS / Android app<br/>Expo React Native]
  end
  subgraph FlyWP server [FlyWP server: Docker]
    P[nginx-proxy + Let's Encrypt<br/>run by FlyWP]
    WEB[web<br/>nginx, static build]
    API[api<br/>Fastify REST + Socket.IO]
    WK[worker<br/>BullMQ jobs]
    RE[roster-engine<br/>Python + OR-Tools]
    PG[(Postgres 16)]
    R[(Redis 7)]
    F[(files volume)]
  end
  EXPO[Expo Push Service] --> APNS[APNs] & FCM[FCM]
  SMTP[SMTP provider]
  CLAUDE[Claude API<br/><i>planned</i>]

  W -- HTTPS --> P
  M -- HTTPS + WebSocket --> P
  P --> WEB & API
  W -- WebSocket --> P
  API --> PG & R & F
  WK --> PG & R
  API -- jobs --> R
  WK -- realtime events via Redis --> API
  WK --> EXPO & SMTP
  API -- drafts --> RE
  API --> CLAUDE
```

Two public hostnames, each routed by FlyWP's proxy to one container:

| Host (example)        | Container | Serves                                                       |
| --------------------- | --------- | ------------------------------------------------------------ |
| `hub.example.com`     | `web`     | The web app, runtime `config.js`, iOS/Android app-link files |
| `api.hub.example.com` | `api`     | REST API under `/`, Socket.IO under `/realtime`              |

## Repository layout

```
apps/
  api/        Fastify API, Socket.IO gateway, BullMQ worker, migrations (one Docker image)
  web/        React web app (Docker image: nginx)
  mobile/     Expo app for iOS and Android (built by EAS)
packages/
  shared/     Types, Zod schemas, permission catalogue, domain constants (used by all three)
  client/     Typed API client and realtime client (used by web and mobile)
services/
  roster-engine/  Python + OR-Tools rostering solver (Docker image)
infra/
  dev/        Postgres, Redis, Mailpit and the roster engine for local development
  flywp/      Production compose stack, deploy.sh, backup.sh, .env.example
docs/         This documentation
.github/      CI, release (GHCR + SSH deploy) and EAS build workflows
```

TypeScript end to end, so request and response shapes are defined once in `packages/shared` and checked
in the API, web and mobile builds. See [ADR 0001](adr/0001-typescript-monorepo.md).

## Back end

| Concern                | Choice                          | Notes                                                                                                                    |
| ---------------------- | ------------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| HTTP API               | Fastify 5                       | Zod validation; helmet, CORS and rate limiting; `/healthz` and `/readyz` probes                                          |
| Database               | Postgres 16, Drizzle ORM        | UUIDv7 keys; SQL migrations in `apps/api/src/db/migrations`, applied by the one-shot `migrate` container on every deploy |
| Cache, queues, pub/sub | Redis 7                         | BullMQ queues; Socket.IO Redis adapter so several API containers can share rooms                                         |
| Background work        | BullMQ worker                   | Push and email delivery, push receipts, scheduled jobs (reminders, cover deadlines)                                      |
| Realtime               | Socket.IO 4 over WebSocket only | Path `/realtime`; authenticated with the access token                                                                    |
| Email                  | SMTP (any provider)             | Sign-in links and codes, invites, later digests                                                                          |
| Shared files           | A Docker volume                 | Photos and documents in chats, behind a small storage interface so an S3-compatible bucket can replace it later          |
| Push                   | Expo Push Service               | One API for APNs and FCM; see below                                                                                      |

### Authentication

Passwordless. A user enters their email; the API emails a link and a 6-digit code (either works, the
code is for when the link opens on a different device). Codes are hashed, single-use, expire after
15 minutes and allow five attempts.

- **Access token:** a 15-minute JWT, kept in memory by the clients.
- **Refresh token:** opaque, stored hashed, rotated on every use (with a short grace window for
  parallel tabs), valid 60 days. The web app keeps it in an `httpOnly` cookie scoped to `/auth`; the
  mobile app keeps it in the iOS Keychain / Android Keystore via SecureStore.
- **Sign-out** revokes the refresh token and unregisters the device's push token.

### Realtime messaging and notifications

```mermaid
sequenceDiagram
  participant A as Sender (web or app)
  participant API
  participant DB as Postgres
  participant Q as Redis / BullMQ
  participant WK as Worker
  participant B as Recipient
  A->>API: POST /conversations/:id/messages (clientId)
  API->>DB: insert message (idempotent on sender + clientId)
  API-->>A: 201 message
  API--)B: socket "message.created" (to every member's user room)
  API->>Q: job message.created (skip users viewing this chat)
  WK->>DB: members, mutes, devices, unread counts
  WK->>B: Expo push → APNs / FCM (badge = unread total)
  WK->>Q: check push receipts in 15 min
```

- Every signed-in socket joins a private `user:<id>` room. The server decides who receives an event
  from conversation membership; clients never join conversation rooms directly.
- A client viewing a conversation announces `conversation.focus`; those users are skipped for push so
  they don't get a notification for a message already on screen. The web app re-announces focus after
  reconnecting and clears it when the tab is hidden.
- The mobile app disconnects its socket in the background, so a backgrounded phone gets a push and
  catches up on return (queries refetch on reconnect).
- Muted conversations still deliver in-app but send no push.
- `DeviceNotRegistered` receipts disable the device token; the app re-registers on next launch.
- Android notification channels: `messages`, `roster`, `default`, so users can silence one kind.
- Location and business chats have **derived membership**: everyone linked to the shop or business,
  plus the owner and admins with _Shop & business chats_ for that shop. It re-syncs whenever records
  or admin access change, so nobody has to maintain member lists by hand.

The same pipeline carries roster events (shift published, cover requested, swap accepted), announcements
and reminders as `notifications` rows with a push and an in-app inbox entry.

### Scaling

One server comfortably handles LFC's size (tens to low hundreds of users). The design scales out
without changes: API containers are stateless (Redis adapter for Socket.IO, WebSocket-only transport so
no sticky sessions), the worker scales by concurrency, and Postgres can move to a managed service.
Shared files are the exception: a second API server would need them in S3-compatible storage rather
than on the volume.

## Web app

React 19, Vite, React Router and TanStack Query. The production image is a static build served by
unprivileged nginx; the API URL is injected at container start (`/config.js`) so one image works in
every environment. A Content-Security-Policy allows scripts only from the site and network calls only to
the API.

## Mobile apps

One Expo (React Native) codebase builds the iPhone and Android apps (see
[ADR 0002](adr/0002-expo-react-native.md)). It shares the API client, types and permission logic with
the web app. Sign-in links open the app directly through iOS universal links and Android app links,
whose verification files the web container publishes. Release steps are in
[mobile release](07-mobile-release.md).

## Rostering engine

A separate Python container (`services/roster-engine`) running Google OR-Tools CP-SAT behind a small
JSON HTTP server. The API sends it a self-contained problem (open days, people, availability, the
shifts they already have, each business's share of the hours) and gets back a draft plus diagnostics,
which it writes as draft shifts. Python is used because OR-Tools' Python interface is its
best-supported one; the container has no database access, no secrets and no published port. Design:
[rostering and AI](04-rostering-and-ai.md).

## AI and the future Fizz assistant

AI features call the Claude API from the API container through a small **tool layer**: functions such
as "summarise this draft", "find eligible cover for shift X" or "move shift Y to vendor Z (proposal)".
Each tool runs with the signed-in user's permissions and returns proposals, never committed changes.

Fizz (the later voice and text assistant) reuses the same tool layer with a vendor's permissions, which
answers the meeting-notes question about whether the assistant affects the initial architecture: it
does not need anything beyond what release 1 builds, apart from speech input and output on the devices.

## Accessibility

- Semantic HTML and native controls on the web; labelled controls, 44–48 px touch targets, `rem`
  sizing that follows the user's text size, visible focus, skip link, live regions for new messages.
- On mobile, React Native accessibility props for VoiceOver and TalkBack, Dynamic Type support, and
  list views alongside every calendar.
- Colour is never the only signal (status pills carry text; icons have labels).
- Planned: automated checks (axe) in CI, and task-based testing with LFC's blind vendor and other
  volunteers before each release.
