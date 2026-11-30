# NexiumFN Windows Server VPS package

This package runs the **persistent** Nexium services only:

- Fortnite 12.50 game backend (HTTP on 5555 by default)
- XMPP on 5434
- Matchmaker on 5135
- Discord bot (Gateway, comma-prefix commands)

The website and normal website API remain on Vercel. The game services use the
same Neon PostgreSQL database as the website, so a shop rotation published in
the admin panel is served by the game backend.

## Requirements

- Windows Server 2019/2022 with Administrator access.
- Node.js 20 LTS (the installer can install it through winget if available).
- A public DNS name or static IPv4 for the VPS.
- Inbound TCP 5555, 5434 and 5135 open only as required by the launcher/game.
  Do **not** expose PostgreSQL.
- A Neon database containing the production schema. The package includes the
  complete migration set in `runtime\backend\database\migrations`, including
  `010_shop_admin.sql`; the backend applies any unapplied files on startup.

## 1. Upload and install

1. Upload the whole `Nexium-VPS` folder to the VPS, for example `C:\Nexium`.
2. Run `install.bat` as Administrator.
3. Enter the Neon PostgreSQL connection string when prompted. Input is hidden.
   The installer validates the URL and tests the connection before it writes
   anything.
4. Enter the public VPS hostname or IPv4 address. The installer builds
   `PUBLIC_BASE_URL`, `PUBLIC_XMPP_URL` and `PUBLIC_MATCHMAKER_URL` from it.
5. Enter the rotated Discord bot token when prompted. Input is hidden.

The installer then:

- installs production dependencies;
- generates independent CSPRNG values for `CLIENT_SECRET`,
  `PLATFORM_JWT_SECRET` and `GAME_SERVER_API_KEY`;
- writes `runtime\backend\config\.env` and `.env.bot` atomically;
- restricts both files to the well-known `SYSTEM` and `Administrators` SIDs;
- runs the packaged database migrations and stops if they fail;
- registers **Nexium Game Backend** and **Nexium Discord Bot** as `SYSTEM`
  startup tasks with crash restart, and verifies both tasks exist.

Never edit the config files by hand, commit them, or send them in chat. The
example files contain placeholders only; the installer replaces them privately.

Re-running `install.bat` offers to reuse a valid existing configuration. It
preserves valid secrets and the bot token. Choosing to replace them requires a
confirmation typed in full as `YES`.

Also set the following Vercel production variables to the same public game
endpoints, so `/api/v1/launcher/config` returns the VPS addresses to the
launcher: `PUBLIC_XMPP_URL` and `PUBLIC_MATCHMAKER_URL` (for example
`ws://YOUR_VPS_HOSTNAME:5434` and `ws://YOUR_VPS_HOSTNAME:5135`).

## 2. Start

Run `start.bat` as Administrator. It:

- checks Node, the compiled backend, both config files, required values and the
  permanent owner IDs;
- tells you to run `install.bat` if the configuration is missing or incomplete;
- checks the database before starting anything;
- refuses to start a duplicate if port 5555 is already healthy;
- starts the **Nexium Game Backend** and **Nexium Discord Bot** scheduled tasks;
- waits for `/healthz`, XMPP 5434 and matchmaker 5135;
- writes `logs\backend.log` and `logs\bot.log`.

The tasks run as `SYSTEM`, start at boot, ignore duplicate starts and restart
after a crash. Closing the batch window or logging out does not stop them.

## 3. Status, stop and restart

```bat
status.bat
stop.bat
restart.bat
```

`stop.bat` stops only the two Nexium scheduled tasks and any Node child
processes it verified were started by the Nexium wrappers. It does not kill
unrelated Node processes or stop PostgreSQL. `restart.bat` does the same
stop/start cycle.

## 4. Firewall

Open only the ports the launcher and game need:

```powershell
New-NetFirewallRule -DisplayName "Nexium Backend" -Direction Inbound -Action Allow -Protocol TCP -LocalPort 5555
New-NetFirewallRule -DisplayName "Nexium XMPP" -Direction Inbound -Action Allow -Protocol TCP -LocalPort 5434
New-NetFirewallRule -DisplayName "Nexium Matchmaker" -Direction Inbound -Action Allow -Protocol TCP -LocalPort 5135
```

Restrict these to the operator/game network where possible. Keep Neon and the
Discord bot token private. Do not disable TLS verification; the config template
uses `sslmode=verify-full`.

## 5. Updating the deployment

Stop the services, replace `runtime\backend\dist`, `runtime\backend\package.json`,
`runtime\backend\package-lock.json`, `runtime\arena\dist` and the task scripts from
a new **verified** build, run `install.bat` again and answer `Y` to reuse the
existing configuration, then run `start.bat`. The installer preserves the
config files and applies any new migrations. Back up the Neon database before
schema migrations.

## 6. Verification checklist

- `status.bat` reports backend `OK`, XMPP `OK`, matchmaker `OK`, both tasks
  `Running`.
- `logs\backend.log` contains `Nexium backend listening` and the XMPP/matchmaker
  listening lines.
- `logs\bot.log` shows the bot signed in as the Nexium bot account.
- The launcher reaches the backend; the shop endpoint matches the rotation
  published from the website admin panel.
- After a test reboot, both tasks start automatically and status is healthy.

No VPS is considered live until these checks have been run on the real host.
