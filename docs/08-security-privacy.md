# 8. Security, privacy and ownership

## Security measures

| Area           | Measure                                                                                                                                                                                                                                                                                                                         |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Sign-in        | Passwordless email link or 6-digit code; codes hashed, single-use, 15-minute expiry, five attempts; requests rate-limited per IP and email address                                                                                                                                                                              |
| Sessions       | 15-minute access tokens; rotating refresh tokens stored hashed; web refresh token in an `httpOnly`, `Secure`, `SameSite=Lax` cookie; mobile refresh token in the Keychain/Keystore                                                                                                                                              |
| Authorisation  | Every API route checks permissions on the server, per shop where relevant; confidential fields are omitted from responses, not just hidden                                                                                                                                                                                      |
| Transport      | HTTPS everywhere (Let's Encrypt via FlyWP), HSTS; WebSockets over TLS                                                                                                                                                                                                                                                           |
| Web            | Content-Security-Policy (scripts from the site only, network calls to the API only), `X-Frame-Options: DENY`, `nosniff`, strict referrer policy                                                                                                                                                                                 |
| Input          | Every request body, query and socket payload validated with Zod schemas shared with the clients; parameterised SQL through Drizzle                                                                                                                                                                                              |
| Containers     | Non-root processes; Postgres and Redis on a private network with no published ports; secrets only in a `chmod 600` `.env` on the server                                                                                                                                                                                         |
| Supply chain   | Locked dependencies (`pnpm-lock.yaml`), CI on every push, Dependabot for actions and base images                                                                                                                                                                                                                                |
| Calendar links | A 256-bit random token in the address; shows only that person's published shifts; a new link replaces the old one, and it stops working when their sign-in is turned off; kept out of the request log                                                                                                                           |
| Shared files   | Only photos, videos, PDFs, Office documents and plain text, recognised from the file's contents rather than its name (no web pages, SVG or scripts); stored under names the API makes up; served with `nosniff`, a sandboxing Content-Security-Policy, and documents as downloads; a size limit per file and per person per day |
| File links     | Pictures and downloads load through signed links that work for six to twelve hours, handed out only to people who can see the message; unsent uploads are removed after a day; files are backed up with the database                                                                                                            |
| Audit          | Admin roles and access changes, confidential business details seen or changed, logins changed, hours overrides and every export are recorded with who, when and what; the owner and access managers read it under Team & access → Activity. Kept two years                                                                      |

Before go-live: an external review of authentication and permissions, error tracking, and a written
incident and data-breach response plan.

## Privacy (Australian Privacy Principles)

LFC is responsible for the personal information in the Hub; this summarises what the design does to
help. It is not legal advice.

- **Collection.** Only what the features need: name, email, phone, business details, availability,
  rosters, messages, form responses, and device push tokens. No location tracking.
- **Notice and policy.** A privacy policy and collection notice explain what is collected, why, who can
  see it (vendors see each other's contact details; agreements and notes are admin-only), and overseas
  processing (below).
- **Roster rules.** Personal restrictions and their reasons (which may touch on health) are visible
  only to admins who manage rosters at that shop, never to vendors.
- **Access and correction.** People can view and edit their own contact details; admins correct
  records; exports are available on request.
- **Overseas disclosure (APP 8).** Email and push delivery providers, Expo's push service and, if AI
  features are on, the Claude API process limited data outside Australia. The AI features send only
  pseudonymous roster data (see [rostering](04-rostering-and-ai.md#privacy-and-data-handling)).
- **Security and retention.** As above; backups encrypted off-site; former vendors' data kept only as
  long as agreements and records require, then deleted or anonymised.
- **Breaches.** The Notifiable Data Breaches scheme may apply; the incident plan covers assessment and
  notification.
- **Hosting location.** Choose a FlyWP server region in Australia (for example Sydney) so the database
  and backups stay onshore.

## Ownership

Answers to _"Who owns the code and data? What happens if we change developer?"_

- **Data.** LFC's data lives in LFC's database on a server LFC controls, with nightly backups LFC holds.
  Exports to CSV/Excel are part of the product.
- **Code.** All code is in one Git repository. Recommended: LFC owns a GitHub organisation that holds
  the repository and the container images, and owns the Apple, Google, Expo and FlyWP accounts, with the
  developer invited as a member. Ownership terms belong in the development agreement.
- **Changing developer.** Everything uses mainstream, documented tools (TypeScript, React, React Native,
  Postgres, Docker) with no proprietary platform underneath. The docs in this folder, the automated
  tests and the one-command deploy are what a new developer needs to take over.
