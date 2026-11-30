#!/usr/bin/env bash
# Pull the latest source, rebuild and restart with minimal downtime.
# Database migrations run automatically when the backend starts.
set -euo pipefail

cd "$(dirname "$0")/.."

if [ ! -f .env ]; then
  echo "deployment/.env not found. Run scripts/install.sh first." >&2
  exit 1
fi

if git -C .. rev-parse --is-inside-work-tree >/dev/null 2>&1; then
  echo "Pulling latest source…"
  git -C .. pull --ff-only
fi

echo "Building images…"
docker compose build

echo "Recreating changed services…"
docker compose up -d --remove-orphans

echo "Pruning dangling images…"
docker image prune -f >/dev/null

echo "Waiting for backend health…"
for _ in $(seq 1 40); do
  if docker compose ps backend --format json 2>/dev/null | grep -q '"Health":"healthy"'; then
    echo "Backend is healthy."
    break
  fi
  sleep 3
done

docker compose ps
