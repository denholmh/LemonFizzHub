# ADR 0005: Passwordless sign-in

**Status:** accepted · December 2026

## Decision

Sign in with an emailed link or 6-digit code; no passwords. Short-lived access tokens plus rotating
refresh tokens (cookie on the web, Keychain/Keystore on mobile).

## Why

Vendors range widely in technical confidence and accessibility needs; there are no passwords to forget,
reset or reuse. The code works when the link opens on another device and is easier with a screen reader.

## Consequences

- Email deliverability is critical: a transactional provider with SPF, DKIM and DMARC is required.
- Account security equals mailbox security; admins can disable a login instantly.
