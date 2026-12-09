# ADR 0007: Self-hosted Docker stack on FlyWP

**Status:** accepted · December 2026

## Context

Hosting is planned on FlyWP, which now supports custom Docker containers behind its nginx-proxy with
automatic Let's Encrypt certificates.

## Decision

Run the API, worker, web, Postgres and Redis as one Compose stack on a FlyWP server. Images are built by
GitHub Actions and published to GitHub Container Registry; `deploy.sh` pulls a tagged release, runs
migrations and waits for health checks. Nightly `pg_dump` backups with an off-site copy.

## Consequences

- Low, flat running costs and full control of data location (an Australian region).
- LFC (or its developer) is responsible for server updates, backups and monitoring; the runbook covers
  them.
- The same images run on any Docker host, so moving off FlyWP later is straightforward.
