# Licences, credits and third-party notices

## Upstream projects

### Velocity OGFN — desktop launcher

- Repository: `https://github.com/forevershy/Velocity-OGFN`
- Licence: **MIT**, copyright (c) 2026 Velocity / OGFN contributors (`launcher/LICENSE`).
- Used for: the entire Electron desktop launcher (`launcher/main.js`, `preload.js`, `renderer/`,
  build configuration and supporting modules). The local backend, account flow, 10.40 launch arguments
  and redirect are integrated into it through `launcher/ogfn-core.js`.
- Do not remove the Velocity copyright and MIT notice when redistributing the launcher. Nexium is
  the current product name; the upstream authorship and licence notice are unchanged.
- Nexium's branding (name, icon, theme) is new work layered over that launcher; it does not claim
  that Velocity OGFN authored the Nexium identity, and it does not claim Nexium authored Velocity.

### Sirius — backend base

- Repository: `https://github.com/vexxwyd/Sirius`
- Licence: **MIT**, copyright (c) 2023 Skies.
- Used for: Fortnite 10.40 game services (OAuth, MCP profiles, XMPP, matchmaker, parties, friends,
  storefront, presence, content), ported from MongoDB to PostgreSQL and extended with the platform API.

### Cobalt — local redirect

- Repository: `https://github.com/Milxnor/Cobalt`
- Licence: **BSD 3-Clause**, copyright (c) 2023 Milxnor.
- Used for: the modified VEH-only redirect DLL and injector in `launcher/resources/redirect/`.
  Modifications: VEH-only hooking, runtime host/port environment overrides, file logging, and removal
  of exit/popup hooks. The full licence is shipped as `resources/redirect/LICENSE-Cobalt.txt` and the
  modification notice as `NOTICE-redirect.txt`.
- Cobalt contains no game code, Epic credentials or certificate. It only redirects the local client's
  Epic service requests to loopback.

### Syndicate — game-server reference

- Repository: `https://github.com/Sacttt/Syndicate-Source-Code`
- Licence: **MIT**, copyright (c) 2026 Unkn0wn (d4shyb0i), Joey, Sact, Trent, and Alfie.
- Used for: compatibility analysis and the session-agent/heartbeat design. No Syndicate binaries are
  bundled; the optional `Syndicate1040.dll` is not shipped.

### Astral Launcher — reference only

- Repository: `https://github.com/P0x1c/Astral-Launcher`
- Licence: **MIT**, copyright (c) 2026 Astral Launcher Contributors.
- Reference only; no Astral code is bundled.

## Runtime dependencies

- Electron, Electron Builder — MIT.
- Node.js, Express, `pg`, `bcryptjs`, `jsonwebtoken`, `luxon`, `ws`, `helmet`, `cors`, `winston`,
  `node-cron`, `discord.js` (optional), `@napi-rs/canvas` — each under its own licence (mostly MIT,
  Apache-2.0 or BSD). Licence files remain in `node_modules` at install time.
- PostgreSQL — PostgreSQL Licence, shipped under `resources/pgsql/SERVER_LICENSE.txt`.
- Caddy — Apache-2.0 (deployment only).

Electron/Chromium notices are included in the installed app (`LICENSES.chromium.html`,
`LICENSE.electron.txt`). No GPL/AGPL code is knowingly included.

## Epic Games

Fortnite, its code, art, audio, fonts (including Burbank), maps and all related assets are the
property of **Epic Games, Inc.** This project:

- is **not affiliated with or endorsed by Epic Games**;
- distributes **no** game files, paks, executables, encryption keys or extracted assets;
- expects players to supply a legally obtained 10.40.2 / CL-9380822 build;
- does not grant any licence to Epic's intellectual property.

## This project's code

The original code in this repository (platform API, Arena engine, website, launcher integration,
Nexium branding, deployment and documentation) is released under the **MIT Licence**. Keep the
upstream notices above when you redistribute it.

Earlier builds of this project were published under the working name OGFN / Velocity OGFN. Some
internal identifiers keep those names for data and binary compatibility: the PostgreSQL role and
database (`ogfn`), the `/ogfn-panel` routes, the `OGFN_*` environment variables read by the compiled
redirect DLL, and legacy `X-OGFN-*` request headers. They are wire/format identifiers, not the
product name.
