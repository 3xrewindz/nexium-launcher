# VPS deployment

Everything needed to run OGFN Season X on a single Linux VPS with Docker Compose, automatic HTTPS,
PostgreSQL, the website, the backend and the two game WebSocket services.

## Architecture

```
                      :80/:443
Internet ───────────────► caddy (web container)
                           ├── /              static React site (/srv)
                           ├── /api/*         → backend:5555
                           ├── /xmpp*         → backend:5433  (WebSocket, TLS)
                           └── /matchmaker*   → backend:5135  (WebSocket, TLS)

                     backend:5555  ──►  db:5432 (PostgreSQL, internal only)
                     backend:5433  XMPP WebSocket
                     backend:5135  matchmaker WebSocket
                     :5434/:5135   direct game WebSocket ports (also exposed)
```

- **Caddy** obtains and renews Let's Encrypt certificates; no certbot cron needed.
- **PostgreSQL** is not published on the host; only the backend network can reach it.
- The API and website share one origin, so cookies and CORS work without extra settings.
- The game services are exposed both through TLS paths and as raw ports for clients that require
  a host:port URL.

## Requirements

- Linux VPS (Ubuntu 22.04/24.04, Debian 12, or similar), 2 vCPU / 4 GB RAM minimum.
- Docker Engine 24+ with the Compose v2 plugin.
- A domain with an **A** (and optionally **AAAA**) record pointing at the VPS.
- Ports **80/tcp** and **443/tcp+udp** open. Ports **5434/tcp** and **5135/tcp** open for the game
  WebSocket services. No database port is exposed.

## Install

```bash
git clone <your-repo> ogfn
cd ogfn/deployment
chmod +x scripts/*.sh
./scripts/install.sh
```

The script:

1. Checks Docker/Compose.
2. Creates `deployment/.env` with random PostgreSQL, JWT and service keys, and a generated admin
   password (printed once).
3. Builds the backend (with the local `@ogfn/arena` package) and website images.
4. Starts PostgreSQL, the backend and Caddy.
5. Waits for the backend health check and prints the site URL.

If you prefer to configure by hand:

```bash
cp .env.example .env
$EDITOR .env          # replace every REPLACE_* value, set DOMAIN and ACME_EMAIL
chmod 600 .env
docker compose build
docker compose up -d
```

### First login

- URL: `https://<DOMAIN>/login`
- Email: `ADMIN_BOOTSTRAP_EMAIL` (default `admin@<DOMAIN>`)
- Password: printed by `install.sh`, or the value you set.

After signing in, remove `ADMIN_BOOTSTRAP_PASSWORD` from `.env` (the account already exists; keep
`ADMIN_BOOTSTRAP_EMAIL` if you like, it is a no-op once created). Rotate the admin password from
**Settings → Password**.

## Configure the launcher

The launcher defaults to `https://ogfn.example.com` and refuses to guess a production host. Players
set the real origin in the launcher:

- Sign-in screen → **Server: … change**, or
- Settings → **Backend URL**.

Only HTTPS URLs are accepted outside localhost.

Publish a launcher build from **Admin → Releases**: upload the installer somewhere HTTPS-reachable,
then register its version, URL, SHA-256 and notes, and press **Publish**. The launcher verifies the
digest before running the installer.

## Game services

| Service | Container port | Public |
| --- | --- | --- |
| HTTPS API + website | 5555 (via Caddy) | 443 |
| XMPP WebSocket | 5433 | 5434/tcp and `wss://DOMAIN/xmpp` |
| Matchmaker WebSocket | 5135 | 5135/tcp and `wss://DOMAIN/matchmaker` |

`PUBLIC_XMPP_URL` and `PUBLIC_MATCHMAKER_URL` in `.env` are returned by
`GET /api/v1/launcher/config`. Use the `wss://` paths unless a client cannot handle a path, in which
case use `ws://DOMAIN:5434` / `ws://DOMAIN:5135` (traffic is then unencrypted; prefer TLS paths).

These services speak the Fortnite protocol; they do not make Syndicate a dedicated server. See
`/game-server/README.md`.

## Operations

### Status

```bash
cd deployment
./scripts/health.sh        # containers + public /api/v1/health + recent errors
docker compose ps
```

The website also exposes a public status page (`/status`) fed by the same database.

### Logs

```bash
./scripts/logs.sh backend --since=30m
./scripts/logs.sh web
```

Backend logs are also written to the `backend_logs` volume (`/app/backend/logs`).

### Backups

```bash
./scripts/backup.sh
# → backups/ogfn-<UTC timestamp>.sql.gz + .sha256, 14-day retention
```

Schedule it (server timezone):

```cron
15 3 * * * /opt/ogfn/deployment/scripts/backup.sh >> /var/log/ogfn-backup.log 2>&1
```

Copy backups off the VPS (object storage, another host). A backup that only exists on the same disk
is not a backup.

### Restore

```bash
FORCE=1 ./scripts/restore.sh backups/ogfn-20260101T031500Z.sql.gz
```

This overwrites the current database and restarts the backend. Existing sessions remain in the
restored tables; players may need to sign in again if their session was created after the dump.

### Updates

```bash
./scripts/update.sh
```

Pulls the repository, rebuilds images, recreates changed containers and waits for health.
Migrations run automatically at backend start; never edit an already-applied migration file.

### Monitoring

- Health endpoint: `GET /api/v1/health` (database latency + version).
- Public status: `/status`.
- Optional Uptime Kuma (bound to `127.0.0.1:3001`, reach it through an SSH tunnel):

```bash
docker compose --profile monitoring up -d
ssh -L 3001:127.0.0.1:3001 user@your-vps
```

- Host-level: `docker stats`, `df -h`, and your provider's alerts.

## Security checklist

Run through this before announcing the server:

- [ ] `deployment/.env` is `chmod 600`, untracked, and not in any backup archive you share.
- [ ] `CLIENT_SECRET`, `PLATFORM_JWT_SECRET`, `POSTGRES_PASSWORD` and `GAME_SERVER_API_KEY` are
      unique random values (install.sh generates them).
- [ ] `ADMIN_BOOTSTRAP_PASSWORD` removed after the first login.
- [ ] Admin password changed; no shared admin accounts.
- [ ] `COOKIE_SECURE=true`, `TRUST_PROXY=true`, `PUBLIC_BASE_URL` uses `https://`.
- [ ] Firewall allows only 22, 80, 443, 5434, 5135 (and your game UDP ports if you add a host).
- [ ] SSH key-only login; root login disabled; automatic security updates enabled.
- [ ] Backups tested by restoring into a scratch database at least once.
- [ ] Launcher release SHA-256 values match the actual installers.
- [ ] No Fortnite game files, no `10.40.2-CL-9380822/` build folder, and no `.env` in the repository.
- [ ] Rate limits and bans verified on a test account.
- [ ] The site clearly states what is and is not supported (see `/game-server`).

## Troubleshooting

**Caddy cannot get a certificate**
DNS must already point at the VPS and ports 80/443 must be reachable. Check
`docker compose logs web`. Cloudflare proxy mode can be used, but set SSL mode to *Full (strict)*.

**Backend restarts with "Refusing to start in production"**
One of the required secrets is missing, too short, or still a placeholder. The message names the
variable. Fix `.env`, then `docker compose up -d backend`.

**Website loads but API calls fail**
Check `docker compose logs backend`. CORS is restricted to `CORS_ORIGINS`; the default install
writes the correct origin. If you changed the domain, update `PUBLIC_BASE_URL` and `CORS_ORIGINS`
and recreate the backend.

**Game cannot connect**
Verify `PUBLIC_XMPP_URL` / `PUBLIC_MATCHMAKER_URL` and that 5434/5135 are open. Remember that
matches themselves are player-hosted; the platform does not spawn a dedicated server.

**Database migration failed**
Read the backend log for the failing SQL file. Restore the most recent backup before retrying; do
not patch `schema_migrations` by hand.

## What this stack does not deploy

- A Fortnite dedicated server (none exists in the supplied sources).
- A CDN for launcher/game downloads (optional; host installers on object storage).
- Object storage, email or payments (not required by the current features).

See `/documentation` for architecture, licences, API reference and the full test report.
