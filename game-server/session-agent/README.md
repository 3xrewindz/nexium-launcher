# Session agent

Publishes a player-hosted lobby to the OGFN platform and heartbeats it. This is how the website and
launcher can truthfully list "live lobbies" even though the match itself runs on the host's PC.

It is **not** a game server. It reports a session; the game process runs separately.

## Requirements

- Node.js 20 or newer on the host PC.
- A real account on your deployment (`OGFN_EMAIL` / `OGFN_PASSWORD`, or a launcher refresh token).
- Network access to the platform over HTTPS.

## Run

```bash
OGFN_API_BASE="https://your-domain.example" \
OGFN_EMAIL="player@example.com" \
OGFN_PASSWORD="your-password" \
OGFN_SESSION_NAME="Friday night squads" \
OGFN_PLAYLIST="playlist_defaultsquad" \
OGFN_REGION="EU" \
OGFN_MAX_PLAYERS=4 \
node index.js
```

Or copy `../config.example.json` to `session-agent/config.json`, fill it in and run:

```bash
node index.js --config config.json
```

`node index.js --dry-run` prints what would be registered without contacting the server.

Do not put passwords in a file committed to git. On a shared PC, prefer a dedicated launcher
account and environment variables.

## Behaviour

- Signs in with the launcher client header so the server returns a refresh token.
- Registers `POST /api/v1/launcher/sessions` with a random `sessionKey`.
- Repeats the same call every 45 seconds (minimum 15 s) as a heartbeat.
- Rotates the access token on `401` using the refresh token.
- On `Ctrl+C` / SIGTERM, marks the session offline with `DELETE /api/v1/launcher/sessions/:key`.
- If the process dies, the platform expires the lobby after 90 seconds without a heartbeat.
- Never prints the password or tokens. Logs are one JSON object per line.

## Environment

| Variable | Default | Notes |
| --- | --- | --- |
| `OGFN_API_BASE` | — | Required. HTTPS public origin. `OGFN_ALLOW_INSECURE=1` only for localhost tests. |
| `OGFN_EMAIL` / `OGFN_PASSWORD` | — | Required unless a refresh token is supplied. |
| `OGFN_REFRESH_TOKEN` | — | Alternative to credentials; rotated in memory only. |
| `OGFN_SESSION_NAME` | `<username>'s lobby` | Shown in the lobby list. |
| `OGFN_PLAYLIST` | `playlist_defaultsolo` | Solo/duo/squad/Arena variants. |
| `OGFN_REGION` | `NAE` | NAE, NAW, EU, BR, ASIA, OCE, ME. |
| `OGFN_MAX_PLAYERS` | `4` | 1–100. |
| `OGFN_ADDRESS` | — | Optional public address to display. No address is invented. |
| `OGFN_PORT` | `7777` | Informational game port. |
| `OGFN_HEARTBEAT_MS` | `45000` | Minimum 15000. |

## Test

With a backend reachable at `http://127.0.0.1:5555`:

```bash
OGFN_API_BASE=http://127.0.0.1:5555 OGFN_ALLOW_INSECURE=1 \
OGFN_EMAIL=... OGFN_PASSWORD=... OGFN_HEARTBEAT_MS=15000 node index.js
```

Then `curl http://127.0.0.1:5555/api/v1/servers` should list the lobby. Stop the agent and the
record flips to `offline` (and disappears from public listings after 90 seconds).
