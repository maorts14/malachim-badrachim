#!/usr/bin/env sh
set -eu
umask 077

root="$(CDPATH= cd -- "$(dirname -- "$0")/../.." && pwd)"
cd "$root"
set -a
. ./.env
set +a

backup_dir="${BACKUP_DIR:-$root/backups}"
mkdir -p "$backup_dir"
timestamp="$(date -u +%Y-%m-%dT%H-%M-%SZ)"
docker compose --env-file .env -f docker-compose.integration.yml exec -T db \
  pg_dump -U "$POSTGRES_USER" "$POSTGRES_DB" | gzip > "$backup_dir/rescue-alert-$timestamp.sql.gz"
find "$backup_dir" -type f -name 'rescue-alert-*.sql.gz' -mtime +14 -delete
