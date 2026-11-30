# Configuration

Three places hold configuration: the backend environment, the deployment environment and the
launcher's per-user settings. Secrets never belong in the repository.

## Self-contained local mode (default)

The packaged launcher does not read `backend/config/.env`. On first start it:

- creates a private PostgreSQL cluster in `%LOCALAPPDATA%\Nexium\session\local-stack\pgdata`,
  listening only on `127.0.0.1:55432`;
- generates independent `CLIENT_SECRET`, `PLATFORM_JWT_SECRET`, game-server key and database password
  into `%APPDATA%\Nexium\local-stack-config\local-secrets.json`, protected with Windows DPAPI
  where available;
- starts the backend with `NODE_ENV=production`, `HOST=127.0.0.1`, `PORT=5555`, `XMPP_HOST=127.0.0.1`
  (port 5434) and `MATCHMAKER_HOST=127.0.0.1` (port 5135);
- does **not** create an administrator from `ADMIN_BOOTSTRAP_*`; `backend/config/.env` is excluded from
  the installer and is not loaded in production;
- stores logs in `local-stack\logs`.

There is no configuration file to edit for normal use. If the default ports are taken by another
program the launcher reports the conflict instead of attaching to the stranger's process. Ports can be
overridden programmatically through `LocalServiceManager`; `OGFN_PGSQL_DIR` selects a specific
PostgreSQL installation when the bundled one is absent.

On first run, Nexium copies an existing pre-rename cluster and its secrets forward (without deleting
the originals) so accounts created in the old launcher keep working. The launcher settings, encrypted
refresh token and local stack live under the Nexium application data folders shown above. Keep enough free space on that drive for PostgreSQL and the game; if space is tight,
install the launcher and place the game build on another drive. There is no automatic data relocation in
this build.

### Local password recovery

Local mode deliberately has no email provider, so no reset email is sent. A user who is signed in can
change the password in Settings. A Discord-only account can set a password there too. For a locked-out
account, a person with direct database access can update the password hash; there is no unauthenticated
reset endpoint, because that would let anyone at the PC take over any account.

### Discord in local mode

Nexium has two separate Discord features and they must not be confused:

- **Rich Presence (available):** enter your own Application ID in **Settings → Discord** and upload a
  512×512 Rich Presence asset named `nexium`. The launcher uses it only to display the current screen
  and, when the game is open, lobby/match state. It never authenticates the player.
- **Discord sign-in / account linking (backend only, disabled by default):** the backend implements
  OAuth2 authorization-code + PKCE at `/api/v1/auth/discord/*`. It stays disabled until an operator
  provides `DISCORD_CLIENT_ID`, optional `DISCORD_CLIENT_SECRET` and a registered
  `DISCORD_REDIRECT_URI`. The launcher UI does **not** expose a Discord login button in 1.0.0 because
  that flow has not been tested end to end; use email/password accounts.

### Community invite

The NexiumFN invite is a setting, not a hardcoded link. It defaults to `discord.gg/NexiumFN` and can
be changed in **Settings → Discord → Community invite** (or `discordInvite` in
`nexium-launcher.json`). The main process only opens `discord.gg` / `discord.com` URLs from it.

## Backend environment

Local: `backend/config/.env` (auto-loaded by the migration CLI; export the same variables for
`npm start`). Production: `deployment/.env`, read by Docker Compose and passed to the container.

| Variable | Required | Example | Purpose |
| --- | --- | --- | --- |
| `NODE_ENV` | yes (prod) | `production` | Enables strict secret checks |
| `HOST` / `PORT` | no | `0.0.0.0` / `5555` | API listener |
| `DATABASE_URL` | yes | `postgres://ogfn:pass@db:5432/ogfn` | PostgreSQL connection |
| `PG_POOL_MAX` | no | `20` | Pool size |
| `CLIENT_SECRET` | yes | 64 hex chars | Signs game `eg1~` tokens; **must differ** from the platform secret |
| `PLATFORM_JWT_SECRET` | yes | 64 hex chars | Signs platform access tokens |
| `PUBLIC_BASE_URL` | yes | `https://ogfn.example.com` | Public origin for links/cookies |
| `CORS_ORIGINS` | yes | `https://ogfn.example.com` | Allowed browser origins (comma separated) |
| `PUBLIC_XMPP_URL` | game | `wss://ogfn.example.com/xmpp` | Returned to launcher/game |
| `PUBLIC_MATCHMAKER_URL` | game | `wss://ogfn.example.com/matchmaker` | Returned to launcher/game |
| `XMPP_PORT` | no | `5433` | Internal XMPP WebSocket port |
| `MATCHMAKER_PORT` | no | `5135` | Internal matchmaker WebSocket port |
| `ACCESS_TOKEN_TTL` | no | `20m` | Platform access token lifetime |
| `REFRESH_TOKEN_TTL_DAYS` | no | `30` | Remember-me lifetime |
| `COOKIE_SECURE` | prod | `true` | HTTPS-only refresh cookie |
| `TRUST_PROXY` | prod | `true` | Correct client IP behind Caddy |
| `GAME_SERVER_API_KEY` | yes | 48+ random chars | Trusted Arena result submission; never ship to players |
| `GAME_BUILD_VERSION` / `GAME_BUILD_CL` | no | `12.50` / `13137020` | Display + validation |
| `MIN_LAUNCHER_VERSION` | no | `1.0.0` | Reject older launchers |
| `ADMIN_BOOTSTRAP_EMAIL` / `_PASSWORD` / `_USERNAME` | first boot | — | Creates the first admin during manual/VPS setup; never used by the local launcher |
| `DISCORD_CLIENT_ID` | Discord | — | Discord Application ID; local launcher supplies it from Settings |
| `DISCORD_CLIENT_SECRET` | no | — | Optional with PKCE; DPAPI-encrypted in local mode |
| `DISCORD_REDIRECT_URI` | Discord | `http://127.0.0.1:47823/callback` | Must match the Developer Portal exactly |
| `XMPP_HOST` / `MATCHMAKER_HOST` | no | `127.0.0.1` | Local mode binds loopback; VPS leaves the default |
| `DISCORD_BOT_TOKEN`, `VIVOX_*` | no | empty | Optional integrations |
| `ENABLE_LOGS`, `LOG_DIR` | no | `true`, `/app/backend/logs` | Request logging |

Production secrets are rejected at boot if missing, shorter than 32 characters, identical, or a
documented placeholder. `install.sh` generates them.

## Generating secrets

```bash
openssl rand -hex 32     # CLIENT_SECRET
openssl rand -hex 32     # PLATFORM_JWT_SECRET
openssl rand -hex 24     # GAME_SERVER_API_KEY
openssl rand -hex 24     # POSTGRES_PASSWORD
```

Rotating `CLIENT_SECRET` invalidates all game sessions (players sign in again). Rotating
`PLATFORM_JWT_SECRET` invalidates platform access tokens but refresh tokens keep working.

## Local development

The repository's development setup uses a project-local PostgreSQL cluster on **port 5433** (the
machine's default 5432 was already in use). Typical `backend/config/.env`:

```env
NODE_ENV=development
DATABASE_URL=postgres://ogfn:ogfn_dev_password@127.0.0.1:5433/ogfn
CLIENT_SECRET=<32+ chars>
PLATFORM_JWT_SECRET=<32+ different chars>
PUBLIC_BASE_URL=http://127.0.0.1:5555
CORS_ORIGINS=http://127.0.0.1:5173
XMPP_PORT=5434
MATCHMAKER_PORT=5135
PUBLIC_XMPP_URL=ws://127.0.0.1:5434
PUBLIC_MATCHMAKER_URL=ws://127.0.0.1:5135
ADMIN_BOOTSTRAP_EMAIL=admin@ogfn.local
ADMIN_BOOTSTRAP_PASSWORD=<choose one>
ADMIN_BOOTSTRAP_USERNAME=Admin
```

Start order: PostgreSQL → `npm run build && npm start` in `backend` → `npm run dev` in `website` →
`npm start` in `launcher`.

## Website

- `VITE_API_BASE`: optional absolute API origin. Empty means same-origin (`/api`), which is correct
  behind Caddy.
- `VITE_PROXY_TARGET`: dev proxy target (default `http://127.0.0.1:5555`).
- Build with `npm run build`; `dist/` is served by Caddy.

## Launcher

Per-user settings live in Electron's `userData` directory (`%APPDATA%\Nexium\nexium-launcher.json`);
the refresh token is a separate `session.bin` encrypted with DPAPI. A pre-rename
`velocity-launcher.json` / `ogfn-launcher.json` is imported once when no Nexium settings exist.

| Setting | Default | Notes |
| --- | --- | --- |
| Backend URL | `http://127.0.0.1:5555` | Local mode; HTTPS required for a remote backend, HTTP allowed only for loopback |
| Installation | auto-detect | Folder containing `FortniteGame` and `Engine` |
| Remember me | on | 30-day refresh token, encrypted |
| Auto-update check | — | Not implemented in 1.0.0; updates are installed manually |
| Playlist / region / lobby size | solos / NAE / 4 | Lobby metadata + heartbeat |
| Extra arguments | empty | Appended after managed flags; `-AUTH_*`, `-epic*`, `-ExecCmds`, `-nullrhi` are rejected |

The launcher never stores passwords. Signing in again requires the password (or an existing
remembered refresh token). Local database data lives on the local disk; deleting `local-stack` resets
accounts and requires a new registration.

## Launcher release publishing

1. Build: `cd launcher && npm run dist`.
2. Host `release/Nexium-Setup-<version>.exe` on HTTPS object storage or your site.
3. Compute `sha256sum` of the installer.
4. Admin → Releases → enter version, HTTPS URL, SHA-256, notes → **Create** → **Publish**.
5. The launcher checks `/api/v1/launcher/latest` at startup and verifies the digest before running
   the installer.

A release without a URL or digest cannot be published (`400`).

## Session agent

See `game-server/session-agent/README.md` for environment variables. Example:

```bash
OGFN_API_BASE=https://ogfn.example.com \
OGFN_EMAIL=host@example.com OGFN_PASSWORD='…' \
OGFN_SESSION_NAME='Friday squads' OGFN_PLAYLIST=playlist_defaultsquad OGFN_REGION=EU \
node game-server/session-agent/index.js
```

## Changing the domain

1. Update `DOMAIN`, `PUBLIC_BASE_URL`, `CORS_ORIGINS`, `PUBLIC_XMPP_URL`, `PUBLIC_MATCHMAKER_URL` in
   `deployment/.env`.
2. `docker compose up -d` (recreate backend and web).
3. Point DNS at the VPS; Caddy reissues certificates.
4. Update the launcher's server URL documentation / default build constant if you publish builds.
