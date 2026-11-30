# Architecture and decisions

## Components

```
┌────────────────────┐        HTTPS/JSON        ┌──────────────────────────────┐
│ website (React)    │ ───────────────────────► │                              │
└────────────────────┘                          │  backend (Node/Express)      │
┌────────────────────┐  HTTP loopback (local)   │  ├─ /api/v1 platform API     │
│  Nexium launcher   │ ───────────────────────► │  ├─ /account OAuth           │
└────────────────────┘                          │  ├─ /fortnite MCP profiles   │
┌────────────────────┐   WSS (XMPP/matchmaker)  │  ├─ /party /friends presence │
│ Fortnite 10.40     │ ◄──────────────────────► │  └─ matchmaker on :5135      │
└────────────────────┘                          └──────────────┬───────────────┘
                                                               │ pg
                                                    ┌──────────▼───────────┐
                                                    │ PostgreSQL           │
                                                    │ relational + JSONB   │
                                                    └──────────────────────┘
```

## Why these sources, and how they are combined

### Backend: Sirius → PostgreSQL

Sirius is the only supplied backend that already speaks the Fortnite 10.40 protocol and ships the
OAuth, MCP profile, XMPP, party, friends, storefront and matchmaker surfaces a 10.40 client expects.
It was written against MongoDB.

**Decision:** keep Sirius's protocol and business logic, replace its persistence with a small,
explicit PostgreSQL document layer (`backend/src/db/documentModel.ts`) that implements only the Mongo
query surface the game code uses. Five game collections (`Users`, `Accounts`, `Friends`,
`Profiles`, `Servers`) live in one `game_documents(collection, id, data JSONB)` table. Anything
outside the supported operators throws rather than silently returning wrong data.

**Why not run MongoDB too?** One database means one backup, one restore, one set of credentials, and
transactional consistency between platform data and game documents. The port is verified by the
61-check integration suite, including a real MCP `QueryProfile` and cosmetic updates.

**Why not Velocity's backend too?** Velocity's backend was inspected, but this project already had a
working Sirius-derived backend with the platform API, Arena, website and existing PostgreSQL users.
Running two backends would split identities. Velocity is used for its **desktop launcher**, while all
authentication, profiles and game services remain on the one local backend described here.

### One identity, two APIs

`users.account_id` is the **same** `accountId` the game sees. Registration creates the game
`Users`/`Accounts` documents in the same transaction. Consequences:

- Website login and launcher login issue platform JWTs (`/api/v1/auth/*`).
- The game authenticates with `/account/api/oauth/token` (password or exchange-code grant) and gets
  `eg1~` tokens signed with `CLIENT_SECRET`.
- Arena, profiles, friends and parties read/write the same rows the game does.

Launcher handoff: launcher login → refresh rotation → `POST /api/v1/launcher/exchange` → game starts
with `-AUTH_TYPE=exchangecode -AUTH_PASSWORD=<one-time code>` → game exchanges it for its own token.
The password never appears on a command line.

### Arena as a shared package

`@ogfn/arena` is a dependency of the backend (`file:../arena`). It owns:

- rules (`SEASON_X_RULES`), validation, placement/elimination/bus-fare maths,
- division lookup and progress,
- match scoring and profile transitions.

The backend persists the result transactionally (`arena_matches`, `arena_profiles`,
`arena_rank_events`, `player_stats`) and updates the game's `Accounts.stats` document, so in-game
stats and the website agree. Season rotation archives profiles by creating a new `arena_seasons`
row; nothing is deleted.

### Website

React 18 + Vite + TypeScript, no UI framework. A single `api.ts` handles token refresh (httpOnly
cookie for web), `auth.tsx` restores the session, and every page reads real endpoints. The visual
system is hand-built CSS: ink/ember palette, condensed display type, editorial feature rows,
asymmetric hero. No placeholder copy pretending features exist.

Routes: `/`, `/download`, `/register`, `/login`, `/dashboard`, `/players/:username`,
`/leaderboards`, `/news`, `/news/:slug`, `/status`, `/settings`, `/admin`, 404.

### Launcher — Nexium (built on Velocity OGFN)

The desktop launcher is the Velocity OGFN Electron launcher (`launcher/`), rebranded and extended as
Nexium rather than replaced with a new shell. Velocity's renderer structure and window model are
retained; the Nexium theme, boot screen, About surface and community settings layer on top, and the
integration lives in `launcher/ogfn-core.js` and `launcher/main.js`.

- `contextIsolation: true`, `sandbox: true`, `nodeIntegration: false`; privileged work stays in the
  main process behind a fixed IPC allowlist.
- Refresh tokens are encrypted with Electron `safeStorage` (Windows DPAPI). If unavailable, the token
  stays in memory rather than being written in plain text.
- **Self-contained local mode:** `launcher/local-services.js` owns PostgreSQL and the backend. It
  creates a private cluster under local app data, generates per-install secrets, starts the backend
  with loopback-only listeners, polls health, restarts a crashed backend, rejects a foreign listener
  on the backend port, captures logs and stops PostgreSQL cleanly. The installer ships
  `resources/backend`, `resources/database`, `resources/pgsql` and `resources/redirect`, and excludes
  `backend/config/.env` and test data.
- **Accounts:** the upstream username-only onboarding is replaced by email/username/password
  registration and login against `/api/v1/auth/*`. The refresh token rotates on use; concurrent
  startup refreshes are serialised so the UI bootstrap and supervisor cannot invalidate each other.
- **Launch:** the main process validates the build root, requests a single-use exchange code from
  `/api/v1/launcher/exchange`, and starts `FortniteClient-Win64-Shipping.exe` through the bundled
  `resources/redirect/ogfn-launch.exe`. The Cobalt-derived `ogfn-redirect.dll` rewrites Epic
  hostnames to loopback inside the client, avoiding a hosts file, CA install, portproxy or admin
  rights. Arguments are built for 10.40 and cannot be overridden by user extra arguments.

Build validation accepts wrapper layouts (`…/Fortnite/FortniteGame`), follows junctions with a
bounded scan, and checks the shipping executable, `Engine/`, the `.pak` set, build identity, and
optional server runtime files. Missing version metadata is tolerated and reported.

### Game server

Syndicate is MIT but architecturally a client-injected listen server with a local backend. It cannot
be lifted to a Linux VPS. The project therefore:

- exposes the platform APIs a host needs (`/api/v1/launcher/sessions`, heartbeats, status),
- ships a tested session agent that advertises honest player-hosted lobbies,
- documents the dedicated-server gap list in full.

No code path claims a listen server is dedicated, and no bot counts as another player.

## Data flow: Arena match

1. A client or trusted service posts `{placement, eliminations, playlist}` to
   `/api/v1/arena/matches` (service sends `X-OGFN-Service-Key` + `accountId`).
2. Backend loads the active season rules, computes bus fare from the player's **pre-match** division,
   placement and elimination points.
3. In one transaction: insert `arena_matches`, update `arena_profiles` (points, peak, division,
   counters), insert a rank event on division change, upsert `player_stats`, update the game
   `Accounts.stats` document.
4. Leaderboards and the website read `arena_profiles` ordered by points, wins, matches.
5. Duplicate `clientMatchId` returns the original result instead of double-scoring.

## Persistence model

- Relational tables for anything queried by the platform: users, sessions, friendships, parties,
  Arena, news, releases, errors, server sessions, audit log, settings.
- JSONB documents for the game's five Mongo-shaped collections, preserving the original code paths.
- All migrations are numbered SQL files with a `schema_migrations` ledger; applied at boot.

## Deployment topology

Single VPS, Docker Compose: PostgreSQL (private network), backend (API + game WebSockets), Caddy
(static site, TLS, `/api` proxy, WebSocket paths). Ports 5434 and 5135 are additionally exposed for
clients that need host:port URLs. Caddy handles certificate issuance and renewal.

## Failure behaviour

- Backend refuses to boot in production if secrets are missing, too short, equal, or placeholders.
- Database connection retries with backoff; migrations run before the HTTP listener.
- Sessions and server lobbies expire on time (`refresh_hash` rotation, 90-second lobby heartbeat).
- The launcher refuses to launch on a failed required validation check, refuses unsigned/wrong-hash
  updates, and surfaces server errors verbatim.
