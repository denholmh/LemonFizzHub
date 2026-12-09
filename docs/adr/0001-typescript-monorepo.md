# ADR 0001: TypeScript monorepo

**Status:** accepted · December 2026

## Context

Three clients (web, iOS, Android) and one back end must agree on the same data shapes, permission rules
and validation. A small team (one developer at first) maintains everything.

## Decision

One pnpm + Turborepo monorepo, TypeScript everywhere. `packages/shared` holds types, Zod schemas, domain
constants and the permission catalogue; `packages/client` is the typed API and realtime client used by
web and mobile. Biome for lint and formatting.

## Consequences

- A change to an API shape fails the build in every client that uses it, before it ships.
- Permission logic is written once and shown consistently in every UI.
- One language for any future developer to know. The rostering solver is the exception (Python), kept
  behind a narrow JSON interface (ADR 0006).
