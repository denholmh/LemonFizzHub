#!/usr/bin/env bash
# Pulls the release images and restarts the stack. Migrations run first, automatically.
#   ./deploy.sh              deploy IMAGE_TAG from .env (default: latest)
#   ./deploy.sh <commit-sha> deploy (or roll back to) a specific commit's images (full SHA, as tagged by CI)
# Migrations only move forward: rolling back the code does not undo a schema change.
set -euo pipefail
cd "$(dirname "$0")"

[ -f .env ] || { echo "deploy: .env not found. Copy .env.example to .env and fill it in." >&2; exit 1; }
if [ $# -ge 1 ]; then export IMAGE_TAG="$1"; fi

echo "deploy: pulling images (tag ${IMAGE_TAG:-from .env})"
docker compose pull migrate api worker engine web
docker compose up -d --remove-orphans --wait --wait-timeout 180
docker compose ps
docker image prune -f >/dev/null
echo "deploy: done"
