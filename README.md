# Nexium

**Nexium** is a local Windows launcher and backend for **Fortnite Chapter 2 — Season 2
(12.50 / CL-13137020)**. It gives you a single desktop app: sign in, press Play, and the launcher
starts the private database, game services and redirect needed to reach the lobby.

You supply the game build. Nexium distributes **no Epic Games files, assets or binaries**.

- Launcher: **Nexium**
- Community: **NexiumFN** — default invite [`discord.gg/NexiumFN`](https://discord.gg/NexiumFN)
  (configurable in Settings; see [Community invite](#community-invite))
- Game target: Chapter 2 Season 2, 12.50, CL-13137020

Nexium is the current identity of this project, built on the open-source **Velocity OGFN** launcher
(MIT) with this project's PostgreSQL backend. Upstream authorship and licences are unchanged; see
[Credits and licences](#credits-and-licences).

## What works

- The launcher starts its private PostgreSQL cluster, backend, XMPP presence and matchmaker
  automatically. No terminal, browser, website or VPS is needed.
- It detects this PC's `12.50 / CL-13137020` build, verifies the shipping executable, `Engine/`,
  content paks and build identity, and remembers the path.
- Email/password registration and login use the existing `users`/`sessions` tables. Accounts and
  saved sessions survive closing and reopening the launcher.
- PLAY requests a single-use exchange code and starts the client through the bundled Cobalt-derived
  redirect (`resources/redirect/ogfn-redirect.dll` + `ogfn-launch.exe`). The game reaches the loopback
  backend without hosts-file edits, a CA install, portproxy or administrator rights.
- **Verified end to end:** the client exchanged the code for an `eg1~` token, loaded the account,
  profile, content, friends and storefront services, and **logged in to the lobby over XMPP** against
  this backend.

Multiplayer is still not implemented: there is no dedicated server, relay or NAT traversal. Lobby
login works; playing a match with other players does not. Nothing in the UI claims otherwise.

## Install (players)

1. Run `launcher/release/Nexium-Setup-1.0.4.exe`.
2. The installer is **unsigned**, so Windows SmartScreen warns. Choose **More info → Run anyway** only
   if you trust the file and its published SHA-256.
3. It installs per-user (no administrator rights required) and includes the backend, migrations and a
   PostgreSQL 18 runtime. PostgreSQL does not need to be installed separately.
4. Open **Nexium** from the Start menu or desktop.
5. The first start initialises the private database cluster (20–60 seconds) and shows the Nexium boot
   screen. Later starts are faster.
6. Create an account with email, username and password, or sign in. Nexium auto-detects the build; if
   it cannot, use Settings → Fortnite executable → Browse. Then press **PLAY**.

The game must be a legally obtained 12.50 / CL-13137020 build. The launcher refuses an invalid root
and reports which required check failed.

### Installer

- `launcher/release/Nexium-Setup-1.0.4.exe` — NSIS, per-user, **unsigned**, 152,531,646 bytes (~145 MiB).
- SHA-256 `cecca955e6ba9cc01d0684e8954ff9b01647895742c9320152d0e8bc173b6ce5`.
- Results and the full evidence log: [`documentation/TEST-RESULTS.md`](documentation/TEST-RESULTS.md).

Regenerate the digest with `sha256sum Nexium-Setup-1.0.4.exe` and publish it next to the file. Sign it
with your own certificate before wide public distribution.

## Rebrand and upgrades

- The product name, window title, icons, onboarding, home screen, settings, About panel, installer,
  shortcuts, logs and service labels are Nexium.
- Settings are imported once from a pre-rename `velocity-launcher.json` / `ogfn-launcher.json`.
- An existing local accounts database (from the earlier launcher name) is copied forward on first run
  into the Nexium data folders, leaving the original untouched. If it is still in use by a running
  process, Nexium reuses it in place instead of copying.
- Internal identifiers that must not change for compatibility are documented in
  [`documentation/LICENCES.md`](documentation/LICENCES.md): the PostgreSQL role/database `ogfn`, the
  `/ogfn-panel` route prefix, `OGFN_*` variables read by the compiled redirect DLL, and legacy
  `X-OGFN-*` request headers. They are not user-facing branding.

## Build from source

Requirements: Windows 10/11 x64, Node.js 20+, PostgreSQL 16+ installed on the build machine (its
`bin`, `lib` and `share` are copied into the installer).

```bat
cd backend
npm install
npm run build

cd ..\launcher
npm install
set CSC_IDENTITY_AUTO_DISCOVERY=false
npm run dist
```

Or run `install-local.bat` from the repository root for the guided build.

`prepare:runtime` stages `backend/dist`, production `node_modules`, `database/migrations` and the
PostgreSQL runtime under `launcher/build/runtime`, then electron-builder writes
`launcher/release/Nexium-Setup-<version>.exe`. It deliberately excludes `backend/config/.env`, logs,
test data, database clusters and secrets.

The redirect DLL is built from the vendored Cobalt subset and must be rebuilt if that source changes:

```bat
cd launcher
node redirect/build.js
```

It needs a `clang++` that targets `x86_64-w64-windows-gnu` (for example
`.tools/llvm-mingw/bin/clang++.exe`, or set `OGFN_CLANGXX`) and the in-box .NET Framework `csc.exe` for
the injector. The build writes `resources/redirect/ogfn-redirect.dll` and `ogfn-launch.exe`, which
`npm run dist` then packages.

The Nexium app icon is generated reproducibly from `.tools/make-nexium-icons.py` (Python + Pillow):

```bat
python .tools/make-nexium-icons.py
```

For development only:

```bat
cd launcher
npm start
```

`launcher/ogfn-core.js` is the integration layer. It owns the local stack, registration/login,
exchange-code launch, build validation and IPC. The renderer (`launcher/renderer/`) provides the UI.

## Local services

| Component | Port | Owner |
| --- | --- | --- |
| PostgreSQL 18 (private cluster) | `127.0.0.1:55432` | Launcher: initdb, start, health, clean stop |
| Nexium backend | `127.0.0.1:5555` | Launcher: spawn, health, logs |
| XMPP presence | `127.0.0.1:5434` | Backend child |
| Matchmaker | `127.0.0.1:5135` | Backend child |

All services bind loopback only. The launcher generates per-install JWT, client and database secrets
on first run and never sends them to the renderer.

## Accounts and data

- Registration requires email, username and password; login is email or username plus password.
- Refresh tokens rotate on use. Concurrent startup refreshes are serialised, so a saved session is not
  invalidated by the UI bootstrap and the service supervisor racing each other.
- The refresh token is stored with Electron `safeStorage` (Windows DPAPI). If DPAPI is unavailable it
  stays in memory instead of being written in plain text.
- There is no self-service password reset: local mode has no email delivery. A signed-in user can change
  the password.

Default paths (new installations):

| Data | Path |
| --- | --- |
| PostgreSQL cluster, migrations and logs | `%LOCALAPPDATA%\Nexium\session\local-stack\` |
| Generated per-install secrets | `%APPDATA%\Nexium\local-stack-config\local-secrets.json` |
| Launcher settings and build path | `%APPDATA%\Nexium\nexium-launcher.json` |
| DPAPI-encrypted refresh token | `%APPDATA%\Nexium\session.bin` |
| Service logs | `%LOCALAPPDATA%\Nexium\session\local-stack\logs\` |

Uninstalling removes the program but leaves accounts and game data. Delete `local-stack` to reset the
local database; the next start creates a fresh one.

## Community invite

The Discord invite is a setting, not a hardcoded UI string. It defaults to `discord.gg/NexiumFN` and
can be changed in **Settings → Discord → Community invite**. Only `discord.gg` / `discord.com` links
are opened. Change the default for new installs in `launcher/main.js` (`DEFAULT_CONFIG.discordInvite`).

The invite is a placeholder until the NexiumFN server actually exists; do not advertise it as
claimable until it is confirmed.

## Security

- Renderer: context isolation, sandbox, no Node integration, CSP with no remote scripts; privileged
  work is in the main process.
- No passwords, private keys, Discord secrets, personal build paths or the local database are included
  in the installer.
- Local services are loopback-only. The developer web panel is not exposed as a shortcut.
- The redirect DLL is Cobalt-derived (BSD-3-Clause); its licence and notice ship in
  `resources/redirect/`. It contains no game code, credentials or certificate.
- The optional dedicated-server helper (`dll-inject.js`) contains DLL-injection code and some
  antivirus products quarantine it as a false positive. Normal game launch does not load it and is
  unaffected; add an exclusion for the install folder only if you use dedicated-server hosting.
- The installer is unsigned. See [`documentation/SECURITY.md`](documentation/SECURITY.md).

## Tests and limitations

Real results and evidence are in [`documentation/TEST-RESULTS.md`](documentation/TEST-RESULTS.md).
What was **not** verified: a hand click-through of every UI screen, Discord live OAuth, a signed
installer, and multiplayer matches. The optional "server runtime files" check reports a missing
Syndicate runtime DLL; it is not required for lobby login. Full gap list:
[`documentation/LIMITATIONS.md`](documentation/LIMITATIONS.md).

## Credits and licences

- **Velocity OGFN** (MIT) — the upstream Electron launcher foundation.
- **Sirius** (MIT) — backend base.
- **Cobalt** (BSD-3-Clause, copyright 2023 Milxnor) — local redirect.
- **Syndicate** (MIT) and **Astral Launcher** (MIT) — references only.
- **PostgreSQL** (PostgreSQL Licence) — shipped under `resources/pgsql/SERVER_LICENSE.txt`.

Fortnite and all game assets are Epic Games property. Nexium is not affiliated with or endorsed by
Epic Games. Details: [`documentation/LICENCES.md`](documentation/LICENCES.md).
