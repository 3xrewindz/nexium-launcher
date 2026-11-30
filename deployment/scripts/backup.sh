#!/usr/bin/env bash
# Compressed PostgreSQL dump with 14-day retention.
# Cron (daily 03:15):
#   15 3 * * * /path/to/ogfn/deployment/scripts/backup.sh >> /var/log/ogfn-backup.log 2>&1
set -euo pipefail

cd "$(dirname "$0")/.."
set -a
# shellcheck disable=SC1091
. ./.env
set +a

BACKUP_DIR="${BACKUP_DIR:-./backups}"
RETENTION_DAYS="${RETENTION_DAYS:-14}"
STAMP="$(date -u +%Y%m%dT%H%M%SZ)"
FILE="${BACKUP_DIR}/ogfn-${STAMP}.sql.gz"

mkdir -p "$BACKUP_DIR"
umask 077

echo "[$(date -u +%FT%TZ)] dumping ${POSTGRES_DB}…"
docker compose exec -T db pg_dump \
  --username "$POSTGRES_USER" \
  --dbname "$POSTGRES_DB" \
  --clean --if-exists --no-owner --no-privileges \
  | gzip -9 > "$FILE"

if [ ! -s "$FILE" ]; then
  echo "Backup is empty: $FILE" >&2
  rm -f "$FILE"
  exit 1
fi

sha256sum "$FILE" > "${FILE}.sha256"
echo "[$(date -u +%FT%TZ)] wrote $FILE ($(du -h "$FILE" | cut -f1))"

find "$BACKUP_DIR" -name 'ogfn-*.sql.gz*' -type f -mtime "+${RETENTION_DAYS}" -delete
echo "[$(date -u +%FT%TZ)] pruned backups older than ${RETENTION_DAYS} days"
