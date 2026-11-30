#!/usr/bin/env bash
# Quick operational check: container state plus the public health endpoint.
set -euo pipefail

cd "$(dirname "$0")/.."

DOMAIN_VALUE="$(grep -E '^DOMAIN=' .env | cut -d= -f2)"
echo "== Containers =="
docker compose ps

echo
echo "== Public health =="
if curl -fsS --max-time 10 "https://${DOMAIN_VALUE}/api/v1/health"; then
  echo
else
  echo "Health endpoint failed." >&2
  echo "Try: scripts/logs.sh backend" >&2
  exit 1
fi

echo
echo "== Recent backend errors =="
docker compose logs --since=1h backend 2>&1 | grep -iE "error|fatal" | tail -n 15 || true
