#!/usr/bin/env bash
# Nightly database backup. Add to the server's crontab, for example:
#   15 2 * * * /path/to/lemonfizz-hub/backup.sh >> /path/to/lemonfizz-hub/backups/backup.log 2>&1
# Restore into a running stack:
#   docker compose exec -T postgres pg_restore -U lemonfizz -d lemonfizz --clean --if-exists < backups/<file>.dump
set -euo pipefail
umask 077  # dumps contain personal data: owner-only files
cd "$(dirname "$0")"

KEEP_DAYS="${KEEP_DAYS:-14}"
mkdir -p backups
file="backups/lemonfizz-$(date -u +%Y%m%dT%H%M%SZ).dump"

docker compose exec -T postgres pg_dump -U lemonfizz -d lemonfizz --format=custom > "$file.partial"
mv "$file.partial" "$file"
echo "backup: wrote $file ($(du -h "$file" | cut -f1))"

find backups -name 'lemonfizz-*.dump' -mtime +"$KEEP_DAYS" -delete

# Off-site copy (recommended): install rclone, configure a remote, then set BACKUP_REMOTE,
# e.g. BACKUP_REMOTE=b2:lemonfizz-backups
if [ -n "${BACKUP_REMOTE:-}" ]; then
  rclone copy "$file" "$BACKUP_REMOTE/" && echo "backup: copied to $BACKUP_REMOTE"
fi
