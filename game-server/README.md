# Game server — what is real, and what is not

This folder contains an honest assessment of the supplied **Syndicate** game server, plus the
session agent this project uses to publish player-hosted lobbies to the platform.

## Verdict in one paragraph

Syndicate 10.40 is **a client-injected listen server**, not a standalone dedicated server. Its
launcher starts a second copy of `FortniteClient-Win64-Shipping.exe` on the same PC with
`-nullrhi -nosound` (no renderer, no window), injects `Syndicate1040.dll` into it, and that process
becomes the match host. Bots, loot, vehicles and match flow live in the DLL. The host talks to
Syndicate's own Node backend on `127.0.0.1:3551` and a local MongoDB on `127.0.0.1:27028`. None of
that can be lifted to a VPS as-is: the "server" depends on a Windows Fortnite client, a Windows DLL
injection chain, and a loopback backend that ships with that launcher.

**Therefore this project does not claim a public central dedicated server, multiple remote players,
or server-authoritative Arena results.** It ships what is genuinely supported:

| Capability | State |
| --- | --- |
| Fortnite 10.40 protocol (OAuth, MCP, XMPP, matchmaker, profiles, storefront) | ✅ Implemented by the backend in `/backend` (Sirius, ported to PostgreSQL) |
| Accounts, sessions, friends, parties, cosmetics, Arena | ✅ Implemented by `/backend` + `/arena` |
| Launcher authentication and game-session handoff | ✅ Implemented and integration-tested (exchange code → `eg1~` token → athena profile) |
| Player-hosted listen-server lobby registration and heartbeat | ✅ Implemented in `session-agent/` and tested against the live backend |
| Remote players joining a host over the public internet | ⚠️ Not provided by Syndicate or by this project |
| Central dedicated Fortnite server process | ❌ Does not exist in the supplied sources; gaps are listed in `DEDICATED-SERVER-GAPS.md` |
| Server-authoritative match reporting | ❌ Reports are client/service submitted today; see the trust model below |

## What Syndicate actually is

Source evidence (`Syndicate-Source-Code-main/Syndicate-Source-Code-main`):

- `Launcher/SyndicateLauncher/Services/GameLauncher.cs` builds the host command line with
  `-nullrhi -nosound -nosplash -NoMovie -FORCELOGFLUSH -nothreadtimeout -NoHangDetection`.
  That is a **headless client**, not a UE dedicated-server binary.
- The same launcher injects `dlls/Syndicate1040.dll` and `SyndicateConsoleRecovery.dll` into the
  game process (`NativeLoader.cs`, `ModuleStartup.cs`). `ServerAndConsole/` builds
  `Syndicate1040.dll`; there is no `-server` target and no separate server executable.
- `SyndicateBackend.cs` starts a bundled Node backend on `127.0.0.1:3551` with MongoDB on
  `127.0.0.1:27028`, both local to the player's PC.
- Matchmaking reads that local backend's `Runtime/Server` state, so it only serves the machine that
  launched it.
- Reader-facing README calls it "game servers, bot AI, looting, vehicles, match flow" — accurate
  about the listen host, but it is not a public server fleet.

## How this project uses it, safely

There are two supported topologies:

### 1. Fully public platform, player-hosted matches (shipped)

```
Website / Launcher ──HTTPS──> /backend (VPS) <──HTTPS── session-agent (host PC)
                                    │
                                    └── PostgreSQL (accounts, Arena, sessions, social)
Player PC: Fortnite 10.40 + Syndicate DLL (local listen host + bots)
```

The platform, accounts, lobby browser, news and Arena live on the VPS. The actual match runs on the
host's PC. `session-agent/` advertises that lobby so the website/status page is truthful about what
exists. It never labels a listen server as a dedicated one.

### 2. Dedicated public servers (not shipped — needs work)

`DEDICATED-SERVER-GAPS.md` lists exactly what must be built: a dedicated server target, a session
service, matchmaker integration, join tickets, lifecycle, and server-authoritative reporting. Until
that exists, no amount of deployment automation turns a client DLL into a public dedicated server.

## Trust model for Arena results

`POST /api/v1/arena/matches` accepts either:

- a signed-in player (client-reported; fine for a community server, cheat-able), or
- a trusted game service presenting `X-OGFN-Service-Key` (`GAME_SERVER_API_KEY`) and an `accountId`
  (the correct path for a future dedicated server).

The website states this explicitly. The service key must be rotated if it leaks, and must never be
shipped to players.

## Files

- `COMPATIBILITY.md` — requirement-by-requirement audit of the Syndicate implementation.
- `DEDICATED-SERVER-GAPS.md` — engineering plan for real dedicated multiplayer.
- `session-agent/` — production-ready lobby publisher/heartbeat daemon (Node 20).
- `config.example.json` — session agent defaults.

Licences: Syndicate is MIT (see its `LICENSE`); this project's additions are MIT as well. No Epic
game files or Syndicate binaries are redistributed here.
