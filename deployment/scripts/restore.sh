#!/usr/bin/env bash
# Restore a backup produced by backup.sh.
#   FORCE=1 scripts/restore.sh backups/ogfn-20260101T031500Z.sql.gz
# This destroys current data. The container keeps running, but active sessions
# should be considered invalid afterwards.
set -euo pipefail

cd "$(dirname "$0")/.."

FILE="${1:-}"
if [ -z "$FILE" ] || [ ! -f "$FILE" ]; then
  echo "Usage: FORCE=1 scripts/restore.sh <backup.sql.gz>" >&2
  exit 1
fi
if [ "${FORCE:-0}" != "1" ]; then
  echo "Refusing to overwrite the database. Re-run with FORCE=1." >&2
  exit 1
fi

if [ -f "${FILE}.sha256" ]; then
  echo "Verifying checksum…"
  sha256sum -c "${FILE}.sha256"
fi

set -a
# shellcheck disable=SC1091
. ./.env
set +a

echo "Restoring ${FILE} into ${POSTGRES_DB}…"
gunzip -c "$FILE" | docker compose exec -T db psql \
  --username "$POSTGRES_USER" \
  --dbname "$POSTGRES_DB" \
  --set ON_ERROR_STOP=on

echo "Restarting backend to drop pooled connections…"
docker compose restart backend
echo "Restore complete."
