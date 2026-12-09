# ADR 0008: Owner-defined roles with per-shop assignments

**Status:** accepted · December 2026

## Decision

A fixed catalogue of fine-grained permissions in code; owner-defined roles bundle them; assignments grant
a role to a person for all shops or specific shops. The owner bypasses checks and cannot be restricted.
Only the owner can grant _Manage admins_; nobody can change their own access.

## Why

Claire wants to tailor access herself, keep financial, contract and confidential information separate,
and scope admins by location as LFC grows, without developer involvement.

## Consequences

- New features add permissions to the catalogue and check them in the API; roles pick them up in the
  admin console automatically.
- Chat membership for location and business chats is derived from the same assignments.
