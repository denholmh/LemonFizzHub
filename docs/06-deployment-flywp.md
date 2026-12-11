# 6. Deployment on FlyWP

Production runs as a Docker Compose stack on a FlyWP server, behind the nginx-proxy and Let's Encrypt
companion that FlyWP already runs. Files: [`infra/flywp/`](../infra/flywp).

```
web      hub.example.com       static web app (nginx :8080)
api      api.hub.example.com   REST API + Socket.IO (:4000)
worker   internal              push, email, scheduled jobs
migrate  one-shot              database migrations, then exits
postgres internal              data (named volume)
redis    internal              queues and realtime fan-out (named volume)
files    volume                photos and documents shared in chats (api and worker)
```

Only `web` and `api` join FlyWP's proxy network. Postgres and Redis are never exposed.

FlyWP references: [custom Docker container with SSL](https://flywp.com/docs/server/setting-up-a-custom-docker-container-with-ssl-in-flywp/),
[n8n with Docker Compose](https://flywp.com/blog/13138/deploy-n8n-workflow-automation-with-docker-compose/),
[Uptime Kuma on FlyWP](https://flywp.com/blog/13130/selfhost-uptime-kuma).

## Server size

Start with 2 vCPU, 4 GB RAM and 40 GB disk. That holds the whole stack, including the rostering
engine, with room to spare at LFC's size. A draft uses every core for up to half a minute; the engine
works on one at a time (`ENGINE_CONCURRENT_SOLVES`).

## First deployment

1. **DNS.** Point A (and AAAA, if the server has IPv6) records for `hub.<domain>` and
   `api.hub.<domain>` at the server, and wait until they resolve. Certificates are issued on first
   start and need DNS to be correct.
2. **Images.** Push to `main` (or run the _Release_ workflow by hand). It publishes
   `ghcr.io/<owner>/<repo>/api`, `/web` and `/engine`, tagged with the commit SHA and `latest`.
3. **Folder on the server.** SSH in and create a folder for the stack, then copy the four files from
   `infra/flywp/` into it:

   ```bash
   mkdir -p ~/lemonfizz-hub/backups && cd ~/lemonfizz-hub
   ```

   From your computer:

   ```bash
   scp infra/flywp/{docker-compose.yml,.env.example,deploy.sh,backup.sh} <user>@<server>:lemonfizz-hub/
   ```

4. **Proxy network name.** FlyWP's guide uses `site-network`; some servers show `proxy-network`.

   ```bash
   docker network ls
   ```

5. **Registry login** (needed while the GitHub repository is private). Create a GitHub classic personal
   access token with only `read:packages`, then:

   ```bash
   docker login ghcr.io -u <github-username>
   ```

6. **Settings.** Copy `.env.example` to `.env`, fill it in and lock it down:

   ```bash
   cp .env.example .env && chmod 600 .env && nano .env
   ```

   Generate `POSTGRES_PASSWORD` and `JWT_SECRET` with `openssl rand -hex 32` (hex keeps the password
   safe inside the database URL). Set `OWNER_EMAIL` to Claire's address so the first migration creates
   her owner account.

7. **Deploy.**

   ```bash
   ./deploy.sh
   ```

   It pulls the images, runs migrations, starts everything and waits until the API and web report
   healthy (up to three minutes). The compose file refuses to start if a required secret is missing.

8. **Check.** `https://api.hub.<domain>/readyz` returns `{"ok":true}`; `https://hub.<domain>` loads;
   Claire can sign in with the emailed code.

9. **Uploads.** Let photos through the proxy (next section), then share a photo from a phone.

## Uploads

FlyWP's nginx-proxy keeps nginx's default limit of 1 MB per request unless told otherwise, and a phone
photo is usually 2–4 MB. Raise the limit for the API's hostname only, to a little over `UPLOAD_MAX_MB`
(25 MB by default):

1. Find the folder the proxy reads per-site settings from (mounted at `/etc/nginx/vhost.d`):

   ```bash
   docker ps --format '{{.Names}}  {{.Image}}' | grep -i proxy
   ```

   ```bash
   docker inspect <proxy-container> --format '{{range .Mounts}}{{.Source}} -> {{.Destination}}{{println}}{{end}}'
   ```

2. In that folder, create a file named exactly the API hostname (for example `api.hub.example.com`,
   with no extension) containing one line:

   ```nginx
   client_max_body_size 30m;
   ```

3. Recreate the API container so the proxy rebuilds its settings:

   ```bash
   docker compose up -d --force-recreate api
   ```

If the proxy has no `vhost.d` folder, ask FlyWP support how to raise `client_max_body_size` for one site.
Until it is raised, people see _That file is too big to send_ for anything over 1 MB.

### Or: FlyWP's Docker Compose app

FlyWP can create the stack from GitHub instead of steps 3–7; the stack is the same.

- **Repository and branch:** `main`, which the _Release_ workflow builds from.
- **Compose file path:** `infra/flywp/docker-compose.yml` (there is none at the repository root).
- **Images first:** the compose file pulls ready-made images, so run the _Release_ workflow (step 2)
  before the first deploy. If the server can't pull them, make the three packages public or log the
  server in to `ghcr.io` (step 5).
- **Environment:** the values from `.env.example`: `WEB_HOST`, `API_HOST`, `PROXY_NETWORK`,
  `POSTGRES_PASSWORD`, `JWT_SECRET`, `SMTP_URL`, `MAIL_FROM`, `OWNER_EMAIL` and `OWNER_NAME`, plus the
  optional push and app-link settings, and `ANTHROPIC_API_KEY` to switch on the AI assistant.
- **Domains:** both hostnames need DNS records pointing at the server. The proxy routes each one to its
  container from the `VIRTUAL_HOST` settings in the compose file.

## Automatic deploys from GitHub

The _Release_ workflow deploys every push to `main` once these are set (repository _Settings → Secrets
and variables → Actions_, environment **production**):

| Name                      | Kind     | Value                                                                                                     |
| ------------------------- | -------- | --------------------------------------------------------------------------------------------------------- |
| `DEPLOY_HOST`             | variable | Server hostname or IP. Deploys are skipped while it is empty.                                             |
| `DEPLOY_USER`             | variable | SSH user that can run Docker                                                                              |
| `DEPLOY_PATH`             | variable | The stack folder, e.g. `/home/<user>/lemonfizz-hub`                                                       |
| `DEPLOY_HOST_FINGERPRINT` | variable | `ssh-keyscan <server> \| ssh-keygen -lf -` (the SHA256 value), so the workflow refuses an impostor server |
| `DEPLOY_SSH_KEY`          | secret   | Private half of a key made only for deploys, whose public half is in the user's `~/.ssh/authorized_keys`  |

Add required reviewers to the _production_ environment if deploys should wait for approval.

## Day-to-day operations

| Task                                   | Command (in the stack folder)                    |
| -------------------------------------- | ------------------------------------------------ |
| Status                                 | `docker compose ps`                              |
| Logs                                   | `docker compose logs -f api worker`              |
| Deploy a specific version or roll back | `./deploy.sh <commit-sha>`                       |
| Restart one service                    | `docker compose restart api`                     |
| Database shell                         | `docker compose exec postgres psql -U lemonfizz` |

Migrations only move forward. Rolling back the code does not undo a schema change, so take a backup
before a release that changes the database (`./backup.sh`), and write migrations that the previous
version can still run against (add columns before using them; drop them a release later).

## Backups

`backup.sh` writes a compressed `pg_dump` and an archive of the shared files to `backups/`, readable only
by the owner, and deletes backups older than `KEEP_DAYS` (14 by default). Schedule it nightly with
`crontab -e`:

```
15 2 * * * /home/<user>/lemonfizz-hub/backup.sh >> /home/<user>/lemonfizz-hub/backups/backup.log 2>&1
```

**Keep an off-site copy.** Install `rclone`, configure an encrypted remote (`rclone config`, using a
`crypt` remote over Backblaze B2, S3 or similar), and set `BACKUP_REMOTE` in the crontab line. A
server-only backup does not survive losing the server.

**Restore** (test this every few months on a spare server):

```bash
docker compose exec -T postgres pg_restore -U lemonfizz -d lemonfizz --clean --if-exists < backups/<file>.dump
```

```bash
docker compose exec -T api tar -C /data/files -xzf - < backups/<files>.tar.gz
```

Shared files take the most room over time. See how much with
`docker compose exec api du -sh /data/files`.

Redis holds only queues and transient state; it does not need backing up.

## Monitoring

- **System status** (Manage → System status, for the owner and admins who manage the team) checks
  the database, Redis, the roster engine, the background worker's last run, the notification queue,
  email, file storage, AI and phones, every 30 seconds while open. It also shows the last 24 hours of
  requests (with response times, slow requests and server errors) and the last 50 server errors from
  the API, worker, notifications and email. The version shown is the commit the image was built from
  (`APP_VERSION`, set by the release workflow). It runs on the same server, so it can't report the
  server itself being down: keep the uptime check below.
- An uptime check on `https://api.hub.<domain>/readyz` (checks Postgres and Redis) and on the web
  home page, alerting by email or SMS. Uptime Kuma on the same FlyWP account works, as does any hosted
  monitor.
- Logs are rotated automatically (10 MB × 5 per container).
- Error tracking (for example Sentry) is worth adding before go-live; it needs a DSN in `.env` and a few
  lines in the API, web and mobile apps.

## Email deliverability

Sign-in codes depend on email arriving. Use a transactional provider (Postmark, Amazon SES, Mailgun or a
Google Workspace SMTP relay), send from a domain LFC controls, and publish its SPF, DKIM and DMARC records
before go-live.

## Troubleshooting

| Symptom                                  | Likely cause                                                                                                                    |
| ---------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| 502 or the wrong site                    | The container isn't on the proxy network, or `PROXY_NETWORK` names the wrong network                                            |
| Certificate not issued                   | DNS didn't resolve to the server when the container started; fix DNS, then `docker compose up -d --force-recreate web api`      |
| Web loads but every request fails (CORS) | `WEB_HOST` doesn't match the address in the browser                                                                             |
| Messages only appear after refresh       | WebSocket blocked by something in front of FlyWP (a CDN or firewall); `wss://api…/realtime` must pass through                   |
| No sign-in emails                        | `SMTP_URL` wrong or the provider rejected the sender; see `docker compose logs api`                                             |
| No push notifications                    | `PUSH_PROVIDER=expo`, the app's EAS project ID, and the FCM key on Expo for Android; see [mobile release](07-mobile-release.md) |
| _That file is too big to send_           | The proxy's 1 MB request limit; see [Uploads](#uploads)                                                                         |

## Testing the stack locally

The same images and compose file run on any machine with Docker. To try production mode locally, build
the images, point `API_IMAGE`/`WEB_IMAGE` at them, and add a small override that publishes ports and sets
`WEB_ORIGIN`/`API_URL` to `http://localhost` addresses. This is how the stack was verified before release
(sign-in codes over SMTP, an invite, and a live message between two browsers).
