# What a real public dedicated server would require

This is the engineering gap list between the supplied Syndicate listen server and a central,
Linux-hosted, multi-match dedicated service. None of these are "configuration" tasks; they are
missing software.

## 1. A dedicated server build of the game

- A Fortnite 10.40 server target (`FortniteServer` / `-server`) built from engine + game sources you
  are legally entitled to use, shipping **without** renderer, audio or client UI.
- Windows-only client binaries cannot run on a Linux VPS. Options: Windows Server hosts, or a
  Wine/Proton evaluation with no anti-cheat and no support guarantee.
- Syndicate's `Syndicate1040.dll` is compiled against the 10.40 client SDK and injected into a
  client process; it has no standalone host entry point. Porting it means extracting the server-side
  systems (world init, game mode, bot population, loot, storm, match end) into a server module.

## 2. Server build/version pinning

- The server must advertise `++Fortnite+Release-10.40-CL-9380822-Windows` and the same playlist
  bucket ids the matchmaker expects.
- A build registry (version + CL + playlist compatibility) is needed so the matchmaker never sends a
  client to an incompatible server.

## 3. Session service and matchmaker integration

The current Sirius matchmaker chooses a configured address. A dedicated fleet needs:

1. `POST /internal/servers/register` from each game server (build id, address, port, region,
   playlist, capacity, state), authenticated with a service key.
2. Health/lifecycle heartbeats and draining (`starting → ready → full → draining → offline`).
3. Allocation: matchmaker requests a reservation, the session service picks a ready server, returns
   a signed join ticket bound to `accountId`, server id and expiry.
4. Release/scale-down when a match ends or a server is empty.
5. Server-side verification of join tickets on the game port (token → account), so clients cannot
   spoof identity.

## 4. Client join flow

- `-AUTH_PASSWORD` exchange code only authenticates the *platform* session.
- A dedicated match needs a `Join`/`Reservation` payload (server address, port, match id, ticket)
  consumed by the game's matchmaking travel path. Sirius currently returns a playstation-style
  matchmaking ticket; the travel/`Join` response must point at the allocated server and carry the
  ticket.
- Reconnect support (same account, same match) is required for a public service.

## 5. Match lifecycle and authority

- Server-owned match state: players, teams, eliminations, placement, storm, loot, end conditions.
- A match result event (`match.completed`) signed by the server and delivered to
  `/api/v1/arena/matches` with `X-OGFN-Service-Key` and `accountId` per participant.
- Idempotency key per match so retries cannot double-score Arena.
- Crash handling: mark match void, release players, never award partial results.

## 6. Maps, playlists and rotation

- Playlist definitions (solo/duo/squad, Arena variants) mapped to concrete map + gamemode configs.
- Region-aware scheduling and capacity targets per playlist.
- Versioned playlist configs so a live season can be changed without redeploying servers.

## 7. Operations

- Per-server logs, metrics (tick time, players, crashes), and log shipping.
- Rolling updates with drain, plus a canary playlist.
- Abuse controls: rate limits on matchmaking, ban propagation from the platform, report pipeline.
- Cost model: a 100-player BR match needs substantial CPU/RAM; capacity planning is mandatory.

## 8. What is already done here

- PostgreSQL identity model shared by website, launcher and game (`users.account_id`).
- OAuth password + exchange-code grants, MCP profiles, XMPP, friends/parties, matchmaker service.
- Arena engine, persistence, leaderboards, season rotation.
- Lobby registry and heartbeat API (`/api/v1/launcher/sessions`) with 90-second expiry.
- Trusted service reporting path for future servers, plus the session agent in `session-agent/`.
- Deployment, backups and monitoring scaffolding in `/deployment`.

## 9. Recommended sequence

1. Stand up the platform on the VPS (done by `/deployment`).
2. Run player-hosted Syndicate lobbies and register them with `session-agent` (supported today).
3. Build/obtain a legitimate 10.40 dedicated server; start with a single Windows host.
4. Add the session service + join tickets + server-authoritative results.
5. Only then advertise "dedicated servers" publicly.
