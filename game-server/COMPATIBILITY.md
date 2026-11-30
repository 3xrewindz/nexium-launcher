# Syndicate 10.40 compatibility audit

Audited repository: `Sacttt/Syndicate-Source-Code`, extracted at
`Syndicate-Source-Code-main/Syndicate-Source-Code-main`, MIT licence, copyright
Unkn0wn (d4shyb0i), Joey, Sact, Trent, Alfie.

## 1. 10.40 compatibility

| Check | Result | Evidence |
| --- | --- | --- |
| Targets `10.40` | **Yes** | `ServerAndConsole/10.40.vcxproj`; launcher `BuildDetector`/`GameInstallation` accepts 10.40 builds |
| Build CL-9380822 specifically | **Yes, by client build detection** | Launcher reads the executable/product build; this project additionally validates `CL-9380822` from path/metadata |
| Ships a dedicated-server binary | **No** | Only `Syndicate1040.dll` + `SyndicateConsoleRecovery.dll`; host is a second `FortniteClient-Win64-Shipping.exe` |
| Supports other Chapter 1 seasons | **Yes** (Erbium-based builds, via `SyndicateClassic`) | `SyndicateClassic/README.md`; out of scope for this Season X deployment |

## 2. Game authentication

Syndicate's launcher asks its **own local backend** (`AccountClient.Exchange` against
`127.0.0.1:3551`) for a one-time exchange code, then passes it to the host/client with
`-AUTH_TYPE=exchangecode -AUTH_LOGIN=unused -AUTH_PASSWORD=<code>`.

- It does **not** authenticate against this project's backend.
- Sirius exposes the standard `/account/api/oauth/token` grants (password, client credentials,
  exchange code, refresh) and the platform now issues exchange codes at
  `POST /api/v1/launcher/exchange`.
- Verified end-to-end in `launcher/test/auth-flow.test.js`: launcher login → refresh rotation →
  exchange code → `eg1~` token → `/account/api/oauth/verify` → athena `QueryProfile`.

## 3. Session creation

| Path | Result |
| --- | --- |
| Syndicate host | Creates a local UWorld listen session inside the headless client; published only to its local backend |
| This project's backend | Creates platform parties and lobby registrations (`/api/v1/parties`, `/api/v1/launcher/sessions`); a *match* session is not created centrally |
| Central matchmaker | Sirius implements `/fortnite/api/game/v2/matchmakingservice/ticket/player/:accountId` and a matchmaker service on port 5135; it assigns clients to configured server addresses, it does not spawn servers |

## 4. Player connections

- Local: a second Fortnite client on the same PC connects to the listen host through loopback.
- Remote: nothing in Syndicate advertises a public address, NAT traversal, relay or join ticket.
  Remote play would need manual port forwarding and a client that can be pointed at the host — not
  exposed by the supplied launcher.
- Public website "live sessions" therefore represent **player-hosted lobbies**, explicitly labelled
  as such. They are not counted as dedicated capacity.

## 5. Multiple simultaneous players

| Scenario | Supported |
| --- | --- |
| Host + local client(s) on one PC | Yes (limited by hardware) |
| Multiple remote players on one host over the internet | **No** — no discovery, relay or NAT traversal |
| Many independent hosts, each with local players | Yes; each can register a lobby via `session-agent` |
| One central server hosting many matches | **No** — no dedicated server process |

## 6. Match lifecycle

The DLL owns the in-process lifecycle: map load, bot population, storm, looting, elimination,
end-of-match. The launcher starts the headless host and the player client and tears both down on
exit. There is no central authority, no crash recovery, and no server-side scoreboard.

Platform lifecycle (accounts, parties, lobby heartbeats) is handled by `/backend`; stale lobbies
expire after 90 seconds without a heartbeat.

## 7. Map and playlist support

- Maps and playlists are Fortnite 10.40 assets selected by the host's playlist configuration; the
  DLL implements Battle Royale flow and bot behaviour.
- The platform stores the playlist label (`playlist_defaultsolo`, `playlist_showdownalt_solo`, …)
  purely as metadata for the lobby list and Arena mode mapping.
- No custom map/playlist upload pipeline exists in Syndicate or here.

## 8. Backend compatibility

Syndicate's backend is a separate Node + MongoDB application bundled in its launcher. **It is not
used by this project.** This project's `/backend` is Sirius ported to PostgreSQL, with a new platform
API that shares identities with game accounts. Mixing the two would produce two account systems and
is intentionally avoided.

## 9. Anti-cheat and distribution

- Syndicate is a client-injected DLL. It will be flagged by anti-cheat/anti-virus heuristics; no
  evasion is implemented or recommended.
- This project redistributes no Syndicate binaries, no Fortnite files, and no Epic assets.
- Players must obtain the game build and any server DLLs themselves, legally.

## 10. Bottom line

Syndicate is a capable **local listen-server + bots** project for 10.40. It is **not** a public
dedicated server and cannot be deployed as one from a Linux VPS. Anything claiming otherwise would
be misrepresentation; see `DEDICATED-SERVER-GAPS.md` for the real work required.
