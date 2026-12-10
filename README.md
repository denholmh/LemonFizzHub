# Lemon Fizz Hub

Rostering, cover, messaging, announcements, the Knowledge Hub, forms and vendor records for the
Lemon Fizz Collective: a web app (the full back office), iPhone and Android apps, and a Docker back end
hosted on FlyWP.

**Start with the [documentation](docs/README.md)**: scope, architecture, the rostering engine and AI
assistance, permissions, deployment, roadmap and costs.

## Repository

```
apps/api        Fastify API, Socket.IO realtime, BullMQ worker, migrations
apps/web        React web app
apps/mobile     Expo app (iOS and Android)
packages/shared Types, schemas, permission catalogue (used everywhere)
packages/client Typed API and realtime client (web and mobile)
infra/dev       Postgres, Redis and Mailpit for local development
infra/flywp     Production stack, deploy and backup scripts
docs/           Planning and operations documentation
```

## Run it locally

Needs Node 24 (`.nvmrc`), pnpm 10 (`corepack enable`) and Docker. The roster engine is Python:
`pnpm services:up` runs it in Docker, or install it with
`pip install -r services/roster-engine/requirements.txt` to run its tests and the API's.

```bash
pnpm install
```

```bash
pnpm services:up
```

```bash
pnpm db:migrate && pnpm db:seed
```

```bash
pnpm dev
```

- Web app: http://localhost:5173. API: http://localhost:4000.
- Sign in as `claire@example.com` (owner), `jane@example.com` (admin) or `maya@example.com` (vendor).
  With the default settings the sign-in code is printed in the API log; to see real emails instead, set
  `MAIL_TRANSPORT=smtp` and `SMTP_URL=smtp://localhost:1025` in `apps/api/.env` and open Mailpit at
  http://localhost:8025.
- Mobile: `pnpm dev:mobile`, then open the app in a development build or press `w` for a web preview.
  Set `EXPO_PUBLIC_API_URL` to an address your phone can reach (your computer's LAN IP).

## Commands

| Command            | Does                                                                |
| ------------------ | ------------------------------------------------------------------- |
| `pnpm lint`        | Biome lint and format check                                         |
| `pnpm typecheck`   | Type-check every package                                            |
| `pnpm test`        | API tests against real Postgres and Redis (from `pnpm services:up`) |
| `pnpm test:engine` | Roster engine tests (Python, needs OR-Tools)                        |
| `pnpm dev:engine`  | Run the roster engine without Docker                                |
| `pnpm build`       | Build the API and web app                                           |
| `pnpm db:generate` | Create a migration after changing `apps/api/src/db/schema.ts`       |
| `pnpm format`      | Apply Biome formatting                                              |

## Deploying

Pushing to `main` builds and publishes Docker images, then deploys to the FlyWP server once it is
configured. First-time set-up: [docs/06-deployment-flywp.md](docs/06-deployment-flywp.md).
Mobile releases: [docs/07-mobile-release.md](docs/07-mobile-release.md).
