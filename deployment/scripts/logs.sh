#!/usr/bin/env bash
# Tail service logs: scripts/logs.sh [service] [--since=1h]
set -euo pipefail
cd "$(dirname "$0")/.."
docker compose logs -f --tail=200 "$@"
