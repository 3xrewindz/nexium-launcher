# API reference

Base URL: `https://<your-domain>/api/v1` (platform) and `https://<your-domain>` (Fortnite game
protocol). All request/response bodies are JSON. Errors use `{ "error": "message" }` with a
meaningful HTTP status.

## Authentication

| Type | How | Used by |
| --- | --- | --- |
| Platform access token | `Authorization: Bearer <jwt>` (20 min) | Website (in memory), launcher (in memory) |
| Refresh token | httpOnly cookie `ogfn_refresh` (website) or JSON body (launcher) | Session renewal |
| Game token | `Authorization: Bearer eg1~…` | Fortnite client |
| Service key | `X-OGFN-Service-Key: <GAME_SERVER_API_KEY>` | Trusted match reporting |

Launcher clients must send `X-OGFN-Client: launcher` (or `{ "client": "launcher" }`) on
login/register/refresh so the refresh token is returned in the body instead of a cookie. Refresh
tokens rotate on every use; a replayed token returns `401`.

Rate limits: registration 10/hour/IP, login 20/15 min/IP, refresh 60/15 min/IP, match reports
40/min, error reports 30/hour.

## Auth

| Method | Path | Auth | Description |
| --- | --- | --- | --- |
| POST | `/auth/register` | — | `{email, username, password, remember?, client?}` → `{accessToken, refreshToken?, user}` |
| POST | `/auth/login` | — | `{email or username, password, remember?, client?}` |
| POST | `/auth/refresh` | refresh token | Rotates the refresh token |
| POST | `/auth/logout` | access | Revokes the presented refresh token |
| GET | `/auth/me` | access | Current profile + settings |
| PATCH | `/auth/account` | access | `{displayName, bio, country, email}` |
| POST | `/auth/account/password` | access | `{currentPassword, newPassword}`; revokes all sessions |
| GET | `/auth/account/sessions` | access | Active sessions (UA, IP, timestamps) |
| DELETE | `/auth/account/sessions` | access | Sign out everywhere |
| PATCH | `/auth/account/settings` | access | UI/launcher preferences JSON |

## Public

| Method | Path | Description |
| --- | --- | --- |
| GET | `/health` | `{ok, database:{ok,latencyMs}, version, uptimeSeconds}` |
| GET | `/site` | Site settings, build, download note, current launcher release |
| GET | `/news?limit=&page=` | Published posts |
| GET | `/news/:slug` | One published post with Markdown body |
| GET | `/status` | Overall status, DB latency, counts, live player-hosted sessions |
| GET | `/servers` | Sessions with a heartbeat in the last 90 s |
| GET | `/arena/season` | Active season, rules, divisions |
| GET | `/leaderboards/arena?division=&page=&limit=` | Arena ladder with positions |
| GET | `/leaderboards/career?mode=&metric=` | Career board (`wins`, `kills`, `matches`) |
| GET | `/players/:username` | Public profile, career stats, Arena profile, recent matches |

## Arena

| Method | Path | Auth | Description |
| --- | --- | --- | --- |
| GET | `/arena/me` | access | Season profile, division, progress, standing, 20 recent matches |
| GET | `/arena/matches?limit=` | access | Match history |
| POST | `/arena/matches` | access **or** service key | `{placement, eliminations, playlist, clientMatchId?}`; service adds `accountId` |

Scoring is computed server-side from the active season rules. `clientMatchId` makes reporting
idempotent. See `ARENA.md`.

## Social

| Method | Path | Description |
| --- | --- | --- |
| GET | `/friends` | `{accepted, incoming, outgoing, blocked}` |
| POST | `/friends/request` | `{username}` |
| POST | `/friends/:id/accept` | Accepts a pending request (`:id` = user id) |
| DELETE | `/friends/:id` | Remove a friend |
| GET | `/parties/me` | Current party with members |
| POST | `/parties` | `{playlist, region, maxSize}` → join code |
| POST | `/parties/:code/join` | Join by code |
| DELETE | `/parties/leave` | Leave; leader closes the party |

## Launcher

| Method | Path | Auth | Description |
| --- | --- | --- | --- |
| GET | `/launcher/config` | — | API/XMPP/matchmaker URLs, build, maintenance, minimum version |
| POST | `/launcher/exchange` | access | Issues a single-use, 120-second game exchange code |
| GET | `/launcher/latest?channel=stable` | — | Current launcher release or `404` |
| POST | `/launcher/errors` | optional | `{message, stack?, source?, appVersion?, metadata?}` |
| POST | `/launcher/sessions` | access | Upserts a player-hosted lobby heartbeat |
| DELETE | `/launcher/sessions/:key` | access | Marks the caller's session offline |

## Admin (`role = admin`)

| Method | Path | Description |
| --- | --- | --- |
| GET | `/admin/overview` | Counts, active season, uptime |
| GET | `/admin/users?search=&page=` | Account list |
| PATCH | `/admin/users/:id` | `{role?, banned?, banReason?}`; protects the last admin |
| GET/POST | `/admin/news` | List / create (`title`, `excerpt`, `body_md`, `category`) |
| PATCH/DELETE | `/admin/news/:id` | Update (including `isPublished`) / delete |
| GET | `/admin/arena` | Season + last 50 match reports |
| PATCH | `/admin/arena/rules` | Validated rules replacement |
| POST | `/admin/arena/rotate` | `{slug, name}` — archives the current season |
| GET | `/admin/errors?status=` | Error inbox |
| PATCH | `/admin/errors/:id` | `{status: open|triaged|fixed|ignored}` |
| GET/POST | `/admin/releases` | Launcher releases |
| POST | `/admin/releases/:id/publish` | Makes a release current for its channel |
| GET | `/admin/audit?page=` | Audit log |
| PATCH | `/admin/settings/:key` | Replaces a platform settings object |

## Fortnite game protocol

The same process serves the 10.40 client routes (Sirius): `/account/api/oauth/*`,
`/fortnite/api/game/v2/profile/:accountId/client/:command`, `/fortnite/api/game/v2/matchmaking*`,
`/party/api/v1/Fortnite/*`, `/friends/api/*`, `/presence/api/*`, `/lightswitch/api/*`,
`/content/api/pages/*`, `/storefront/api/*`, and the rest of the 10.40 surface. These are consumed by
the game, not the website.

## Examples

Register + use the API:

```bash
curl -s https://ogfn.example.com/api/v1/auth/register \
  -H 'Content-Type: application/json' \
  -d '{"email":"p@example.com","username":"Player","password":"long-password"}'

curl -s https://ogfn.example.com/api/v1/arena/me \
  -H "Authorization: Bearer $TOKEN"

curl -s https://ogfn.example.com/api/v1/players/Player
```

Launcher-style login + exchange code:

```bash
curl -s https://ogfn.example.com/api/v1/auth/login \
  -H 'Content-Type: application/json' -H 'X-OGFN-Client: launcher' \
  -d '{"email":"p@example.com","password":"long-password","remember":true}'

curl -s -X POST https://ogfn.example.com/api/v1/launcher/exchange \
  -H "Authorization: Bearer $ACCESS_TOKEN"
```

Trusted match report:

```bash
curl -s -X POST https://ogfn.example.com/api/v1/arena/matches \
  -H 'Content-Type: application/json' \
  -H 'X-OGFN-Service-Key: <GAME_SERVER_API_KEY>' \
  -d '{"accountId":"<game account id>","placement":1,"eliminations":7,"playlist":"playlist_showdownalt_solo","clientMatchId":"match-123"}'
```
