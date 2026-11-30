# Nexium Launcher

Windows desktop launcher for the Nexium Chapter 2 Season 2 project. It manages the
Fortnite **12.50 / CL-13137020** build, signs players in with Discord, starts the local
Nexium backend and game services, and launches the game.

> Nexium is a community project. It is not affiliated with Epic Games and distributes no
> Fortnite game files. You must supply your own compatible game build.

## Download

The latest installer is on the [Releases page](https://github.com/3xrewindz/nexium-launcher/releases/latest).

- **Installer:** `Nexium-Setup-1.0.4.exe`
- **Platform:** Windows 10 / 11, 64-bit
- **Size:** about 150 MB (the installer includes the local backend and PostgreSQL runtime)
- **SHA-256:** `cecca955e6ba9cc01d0684e8954ff9b01647895742c9320152d0e8bc173b6ce5`

The installer is not code-signed. Windows SmartScreen may show a warning; choose
**More info → Run anyway** only if you downloaded it from this repository's Releases page.

## Install

1. Download `Nexium-Setup-1.0.4.exe` from Releases.
2. Run the installer and choose an installation folder.
3. Start **Nexium** from the Start menu or desktop shortcut.
4. Sign in with Discord. The launcher opens Discord in your browser and returns to the app.
5. Open **Library**, select **Chapter 2 Season 2**, and use **Locate** if the launcher has
   not found your build. Point it at the folder containing
   `FortniteClient-Win64-Shipping.exe`.
6. Press **Play**.

The first launch creates a local PostgreSQL cluster and application secrets inside the
launcher's user-data folder. No database password or JWT secret is included in this
repository or the installer.

### Requirements

- Windows 10 or 11, 64-bit
- A legitimate Fortnite **12.50 (CL-13137020)** build (about 50 GB)
- Discord desktop or a browser session
- About 2 GB free for the launcher and its local services

## Discord sign-in

The launcher uses Discord OAuth2 with PKCE and a loopback callback:

```text
http://127.0.0.1:47823/callback
```

That exact URI must be listed under **OAuth2 → Redirects** in the Discord application
used by the launcher. No client secret is shipped to users. If Discord shows
`Invalid OAuth2 redirect_uri`, the callback is missing from the application; add it in
the Discord Developer Portal.

## Build from source

Prerequisites: Node.js 20+, npm, PostgreSQL 16+ (its `bin` folder is staged into the
installer) and Windows.

```bash
npm ci
npm ci --prefix ../backend
npm ci --prefix ../arena
npm run build --prefix ../backend
npm run dist
```

`npm run dist` runs `build/prepare-runtime.js`, which stages the compiled backend,
migrations and the PostgreSQL runtime, then builds the NSIS installer into
`release/Nexium-Setup-1.0.4.exe`.

To run the launcher without packaging:

```bash
npm start
```

### Repository layout

```text
launcher/        Electron main process, preload and renderer
backend/         Node/Express API used by the launcher and website
arena/           Shared Arena rating package
database/        PostgreSQL migrations
```

The website is published separately at
[3xrewindz/nexium-website](https://github.com/3xrewindz/nexium-website).

## Configuration and secrets

- Runtime secrets live in `backend/config/.env` for local development and in the
  launcher's generated user-data config for installed builds.
- Never commit `.env` files, Discord client secrets, bot tokens, database passwords or
  VPS credentials. `.gitignore` excludes them.
- The Discord client ID is public; the client secret is optional with PKCE and must stay
  server-side if configured.

## Licence

MIT. See [LICENSE](LICENSE). Fortnite and related assets are property of Epic Games, Inc.
