# ADR 0003: Realtime on Postgres, Redis and Socket.IO

**Status:** accepted · December 2026

## Context

Chats, read receipts, typing and roster updates must arrive instantly, on a server LFC controls.

## Options

Hosted backends (Firebase, Supabase, Stream) give realtime quickly, but split data across vendors, add
per-user pricing or lock-in, and make LFC's permission model (per-shop admin scopes, derived chat
membership) awkward to express.

## Decision

Postgres is the source of truth. The API emits events over Socket.IO (WebSocket only) to per-user
rooms, computed from membership on the server. Redis provides the Socket.IO adapter (so several API
containers share rooms) and BullMQ queues for push and email.

## Consequences

- All data and logic stay in one database and one codebase LFC owns.
- No sticky sessions needed when scaling (WebSocket-only transport).
- We run Redis; it is small and needs no backups.
