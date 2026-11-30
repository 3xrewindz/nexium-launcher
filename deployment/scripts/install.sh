#!/usr/bin/env bash
# OGFN Season X — first-time VPS installation.
# Creates deployment/.env with fresh secrets, builds the images and starts the
# stack. Safe to re-run: it never overwrites an existing .env.
set -euo pipefail

cd "$(dirname "$0")/.."

need() {
  command -v "$1" >/dev/null 2>&1 || {
    echo "Missing required command: $1" >&2
    exit 1
  }
}

need docker
need openssl
if ! docker compose version >/dev/null 2>&1; then
  echo "Docker Compose v2 is required (docker compose)." >&2
  exit 1
fi

gen_secret() {
  openssl rand -hex 32
}

if [ ! -f .env ]; then
  DOMAIN="${DOMAIN:-}"
  ACME_EMAIL="${ACME_EMAIL:-}"

  if [ -z "$DOMAIN" ]; then
    read -r -p "Public domain (e.g. ogfn.example.com): " DOMAIN
  fi
  if [ -z "$ACME_EMAIL" ]; then
    read -r -p "Email for Let's Encrypt notices: " ACME_EMAIL
  fi

  if ! printf '%s' "$DOMAIN" | grep -Eq '^[A-Za-z0-9]([A-Za-z0-9.-]*[A-Za-z0-9])?$'; then
    echo "Invalid domain: $DOMAIN" >&2
    exit 1
  fi
  if ! printf '%s' "$ACME_EMAIL" | grep -Eq '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$'; then
    echo "Invalid email: $ACME_EMAIL" >&2
    exit 1
  fi

  ADMIN_PASSWORD="$(openssl rand -base64 24 | tr -d '=+/' | cut -c1-24)"
  POSTGRES_PASSWORD="$(gen_secret)"
  CLIENT_SECRET="$(gen_secret)"
  PLATFORM_SECRET="$(gen_secret)"
  SERVICE_KEY="$(gen_secret)"

  cat > .env <<EOF
DOMAIN=${DOMAIN}
ACME_EMAIL=${ACME_EMAIL}

POSTGRES_DB=ogfn
POSTGRES_USER=ogfn
POSTGRES_PASSWORD=${POSTGRES_PASSWORD}

PUBLIC_BASE_URL=https://${DOMAIN}
CORS_ORIGINS=https://${DOMAIN}
PUBLIC_XMPP_URL=wss://${DOMAIN}/xmpp
PUBLIC_MATCHMAKER_URL=wss://${DOMAIN}/matchmaker

CLIENT_SECRET=${CLIENT_SECRET}
PLATFORM_JWT_SECRET=${PLATFORM_SECRET}
ACCESS_TOKEN_TTL=20m
REFRESH_TOKEN_TTL_DAYS=30
COOKIE_SECURE=true
TRUST_PROXY=true

GAME_BUILD_VERSION=10.40.2
GAME_BUILD_CL=9380822
MIN_LAUNCHER_VERSION=1.0.0
GAME_SERVER_API_KEY=${SERVICE_KEY}

ADMIN_BOOTSTRAP_EMAIL=admin@${DOMAIN}
ADMIN_BOOTSTRAP_PASSWORD=${ADMIN_PASSWORD}
ADMIN_BOOTSTRAP_USERNAME=Admin

DISCORD_BOT_TOKEN=
VIVOX_DOMAIN=
VIVOX_APP_NAME=
AutoRotate=false
EOF
  chmod 600 .env

  echo
  echo "======================================================================"
  echo " Administrator account"
  echo "   Email:    admin@${DOMAIN}"
  echo "   Password: ${ADMIN_PASSWORD}"
  echo " Save this password now. It is not stored anywhere else."
  echo " Remove ADMIN_BOOTSTRAP_PASSWORD from deployment/.env after first login."
  echo "======================================================================"
  echo
  echo "Point the DNS A/AAAA record for ${DOMAIN} at this server before continuing."
  echo "Caddy will request the TLS certificate as soon as ports 80/443 are reachable."
else
  echo "Using existing deployment/.env"
fi

echo "Building images (this can take a few minutes)…"
docker compose build

echo "Starting services…"
docker compose up -d

echo "Waiting for the backend health check…"
for _ in $(seq 1 60); do
  if docker compose ps --format json 2>/dev/null | grep -q '"Health":"healthy"'; then
    break
  fi
  sleep 3
done

docker compose ps
DOMAIN_VALUE="$(grep -E '^DOMAIN=' .env | cut -d= -f2)"
echo
echo "Site:   https://${DOMAIN_VALUE}"
echo "Health: https://${DOMAIN_VALUE}/api/v1/health"
echo
echo "Next steps:"
echo "  1. Visit https://${DOMAIN_VALUE}/login and sign in as the administrator."
echo "  2. Remove ADMIN_BOOTSTRAP_PASSWORD from deployment/.env."
echo "  3. Publish launcher releases from Admin → Releases."
echo "  4. Schedule backups: see deployment/README.md."
