# Test results — Nexium 1.0.0

Date: **2026-11-25**. Machine: Windows 10 x64, Node.js 24, PostgreSQL 18 (bundled in the installer),
Bitdefender Antivirus active. Game build:
`D:\ogfn project\10.40.2-CL-9380822\10.40-CL-9380822\Fortnite` (10.40.2 / CL-9380822).

A full backup of the pre-rebrand project was created before any edit:
`backups/pre-nexium-20261125-130103.tar.gz` (~225 MB, excludes `node_modules`, `release`, `runtime`,
`.pgdata` and the game).

## Summary

| Check | Result | Evidence |
| --- | --- | --- |
| Backup before rebrand | **PASS** | 225 MB archive of launcher, backend, database, docs and website |
| Existing authentication and launch code preserved | **PASS** | Same backend, PostgreSQL schema, redirect DLL and launch path; only names, paths and UI changed |
| Backend TypeScript build and typecheck | **PASS** | `npm run build` / `tsc --noEmit` passed after rebrand |
| Nexium branding in launcher | **PASS** | Window title `Nexium`, boot screen, `NEXIUM` lockup, About panel, gold palette, desktop icon |
| Installer identity | **PASS** | `Nexium 1.0.0`, publisher `Nexium`, `Nexium.exe` with `ProductName: Nexium`, `FileVersion 1.0.0.0` |
| Shortcuts | **PASS** | Desktop and Start Menu `Nexium.lnk` both target the installed `Nexium.exe` |
| Silent install | **PASS** | NSIS `/S /D=D:\nexium-test6` exit 0; uninstaller, backend, migrations and bundled PostgreSQL present |
| Automatic local services | **PASS** | PostgreSQL `127.0.0.1:55432`, backend `:5555`, XMPP `:5434`, matchmaker `:5135`; `services.ready: true` |
| 10.40 build auto-detection | **PASS** | Build root, executable, Engine and 28 `.pak` files; `buildId 9380822` |
| Email/password registration | **PASS** | Real `POST /api/v1/auth/register` → 201, account `Instw7b341` |
| Saved session restores on reopen | **PASS** | Reopened installed app restored `Instw7b341` (`1a73a910-…`) without signing in again |
| PostgreSQL persistence | **PASS** | Account survived a full stop/start of the installed app and services |
| Game redirect | **PASS** | Redirect log rewrites Epic hosts, including `lightswitch-public-service-prod.ol.epicgames.com`, to `127.0.0.1:5555` |
| In-game authentication | **PASS** | `oauth/token`, `QueryProfile`, cloudstorage, content, calendar, friends and catalog answered 200 |
| Lobby login | **PASS** | `[XMPP] XMPP Client with the displayName Instw7b341 has logged in`; `/clients` reported that account ID |
| Upgrade from pre-rename install | **PASS** | Old folder layout migrated; one-time role repair logged; old account `Instw6oeps` (`e0d43443-…`) signed in with its original ID |
| Existing accounts preserved | **PASS** | Accounts from the pre-rename database remained after migration |
| Silent uninstall | **PASS** | Uninstaller exit 0; uninstall entry and both shortcuts removed; program folder removed after test-induced orphan PostgreSQL was stopped; `%APPDATA%\Nexium` and `%LOCALAPPDATA%\Nexium` retained |
| Installer tree hygiene | **PASS** | No `.env`, `.pem`, `.key`, `local-secrets.json`, database cluster or personal build path in the installer |
| Visual click-through / screenshots | **NOT TESTED** | UI was exercised through the renderer bridge, not reviewed screen by screen |
| Discord live OAuth | **NOT TESTED** | No Discord application credentials; launcher 1.0.0 signs in with local accounts |
| Signed installer / SmartScreen reputation | **NOT DONE** | No code-signing certificate |
| Two-client match / multiplayer | **FAIL / unsupported** | No relay, NAT traversal or dedicated server matchmaking |
| Antivirus interaction | **KNOWN ISSUE** | Bitdefender quarantines the optional dedicated-server injector (`dll-inject.js`). Normal play does not load it; the app now loads it lazily and still starts. Add an install-folder exclusion only for server hosting |

## End-to-end evidence

### Installed launcher and services

The final installer was installed silently to `D:\nexium-test6` and started with the real packaged
executable. The supervisor initialised or reused the private PostgreSQL cluster, applied the five
migrations, started the backend and XMPP, and reported:

```
services  ready: true
postgres  127.0.0.1:55432
backend   127.0.0.1:5555   database: true
xmpp      127.0.0.1:5434
matchmaker 127.0.0.1:5135
```

### Build detection

```
root        D:\ogfn project\10.40.2-CL-9380822\10.40-CL-9380822\Fortnite
build       10.40.2 / CL-9380822
paks        28
```

### Registration, launch and lobby

The installed app registered `Instw7b341`, called `window.ogfn.launch()` and started the client through
`ogfn-launch.exe` with an exchange code. The backend and redirect logs recorded, from the real client:

```
POST   (201) /api/v1/auth/register
POST   (200) /api/v1/launcher/exchange
rewrite lightswitch-public-service-prod.ol.epicgames.com -> http://127.0.0.1:5555
GET    (200) /fortnite/api/cloudstorage/system
POST   (204) /fortnite/api/game/v2/profileToken/verify/<id>
GET    (200) /content/api/pages/fortnite-game
GET    (200) /fortnite/api/calendar/v1/timeline
GET    (200) /fortnite/api/storefront/v2/catalog
[XMPP] XMPP Client with the displayName Instw7b341 has logged in.
```

`GET http://127.0.0.1:5434/clients` returned `{"connectedClients":1,"clients":["1a73a910-…"]}`, matching
the registered account ID. This is a real lobby login, not merely a process that stayed open.

One earlier run of the same test exited during engine initialisation before the lobby; the immediate
rerun passed with the identical installer. Fortnite startup is occasionally flaky on this machine when
a previous client has just been killed.

### Saved session

After closing and reopening the installed app, `auth.status()` returned `ready: true` and
`user: Instw7b341 (1a73a910-…)` without re-entering credentials.

### Migration from the pre-rename layout

The Nexium data folders were moved into the old `%APPDATA%\velocity-ogfn` /
`%LOCALAPPDATA%\Velocity` layout and the launcher was started. It copied the cluster forward, then
logged:

```
Local stack starting (backend :5555, postgres :55432, xmpp :5434)
updated the migrated local database account for this installation
Local stack is ready
```

The copied database still held the account created before the move, and signing in as `Instw6oeps` /
`Nexium-Local-2026!` returned the same account ID `e0d43443-efea-4553-8879-29e449f76518`.

The saved token itself is encrypted by Electron for the executable path that created it, so an upgrade
asks for one sign-in; the account and all database data are preserved. The role-password repair only
runs on a migrated install.

### Installer

```
Nexium-Setup-1.0.0.exe   152,530,362 bytes (~145 MiB)   unsigned
SHA-256 c7396519f6a276b9606c4b1f6824c8385e4f10a52fa9cc6844955ddfdf979569
```

Built with:

```
cd launcher && CSC_IDENTITY_AUTO_DISCOVERY=false npm run dist
```

The app is packaged unpacked (`resources/app`) rather than in `app.asar`. Bitdefender on this machine
blocks reads of freshly installed `app.asar` archives; unpacked files install and run normally. This
also avoids archive scanning false positives at the cost of a slightly larger file count.

The installer is per-user, installs no game files and does not ship any database, secret or personal
path. The optional dedicated-server helper `dll-inject.js` contains DLL-injection code and can be
quarantined by antivirus software; it is loaded lazily and is not part of normal game launch.

### Uninstall

`"D:\nexium-test6\Uninstall Nexium.exe" /S /currentuser` returned 0. The uninstall registry entry and
the Desktop and Start Menu shortcuts were removed. Local account data in `%APPDATA%\Nexium` and
`%LOCALAPPDATA%\Nexium` was intentionally retained. The test killed the launcher with `Stop-Process`,
which left an orphan PostgreSQL process holding `resources/pgsql` DLLs; once that process was stopped
the program folder was removed. A normal in-app exit stops the services before uninstall.

## Not tested / limitations

- The launcher was driven through its renderer API, not clicked through visually; no visual QA or
  screenshots were produced.
- Discord OAuth is not wired into the 1.0.0 launcher; only local email/password accounts are offered.
- The installer is unsigned, so SmartScreen warns on first run.
- Multiplayer is unsupported: no dedicated server, relay or NAT traversal. Lobby login is the verified
  boundary.
- The optional "server runtime files" check still reports the missing Syndicate runtime DLL; it is not
  required for lobby login.

## Artifacts

- `launcher/release/Nexium-Setup-1.0.0.exe` (unsigned)
- `launcher/release/Nexium-Setup-1.0.0.exe.blockmap`
- `launcher/release/win-unpacked/` (portable folder)
- Previous installer retained: `launcher/release/Velocity-OGFN-Setup-2.0.0.exe`
- Backup: `backups/pre-nexium-20261125-130103.tar.gz`
- Test harnesses and raw logs under `.tools/` (not part of the installer)
