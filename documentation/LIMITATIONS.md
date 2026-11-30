# Unfinished features and compatibility limitations

This file exists so nothing is hidden behind a download button. Items marked **Blocked** cannot be
solved by configuration in this repository.

## What is verified

- The Nexium launcher starts the local PostgreSQL/backend/XMPP/matchmaker stack automatically.
- The real 10.40.2 / CL-9380822 client redirects its Epic requests to `127.0.0.1:5555` through the
  bundled Cobalt-derived redirect and **reaches the lobby** after exchanging the launcher's code.
- Email/password accounts, PostgreSQL persistence and DPAPI session restore were tested.

## Gameplay and multiplayer

1. **No dedicated Fortnite server.** The supplied Syndicate source hosts matches inside a second,
   headless Fortnite *client* with an injected DLL, backed by a loopback Node/Mongo backend. It cannot
   run on a Linux VPS and cannot serve many matches centrally. See `game-server/README.md` and
   `game-server/DEDICATED-SERVER-GAPS.md`.
2. **No public remote multiplayer.** Syndicate advertises no public host address, NAT traversal, relay
   or join ticket. Two players on the same PC could use a local listen host; players on different
   networks cannot join through this project. **No two-client gameplay was verified.** **Blocked** on
   new server software.
3. **Matchmaking tickets do not spawn servers.** The Sirius matchmaker assigns clients to rows in the
   `Servers` table; it does not allocate a playable dedicated instance. The launcher does not invent
   lobbies, players or "multiplayer ready" states.
4. **Arena results are not server-authoritative** unless submitted with the service key by a trusted
   server. Player-reported results can be forged.
5. **Lobby listings describe player-hosted sessions**, not dedicated capacity. They expire after 90
   seconds without a heartbeat.

## Launcher and local stack

6. **The installer is unsigned.** There is no code-signing certificate in this environment; Windows
   SmartScreen warns. Sign the installer with your own certificate before wide distribution.
7. **Windows only.** Build detection uses Windows paths, PowerShell version metadata and DPAPI.
8. **Only 10.40.2 / CL-9380822 is targeted.** Other builds may launch but are not validated.
9. **The launcher UI is verified functionally, not screen-by-screen.** Branding, boot flow,
   registration, login, detection, launch and session restore were driven through the renderer bridge;
   every screen and control has not been clicked through by hand.
10. **Discord live OAuth was not tested.** No Discord application credentials were available. The
    backend endpoints exist, but the launcher exposes no Discord login in 1.0.0; the local
    email/password account path is the supported one. Do not advertise Discord login until it is
    configured and tested end to end. Discord Rich Presence is a separate, non-authenticating feature.
11. **No self-service password reset.** Local mode has no mail provider, so no reset link is sent. A
    signed-in user can change the password; a locked-out account needs direct database administration.
12. **No email verification for local accounts.**
13. **First start is not instant.** A fresh private PostgreSQL cluster is created and migrations run,
    which can take 20–60 seconds. Later starts are faster.
14. **Disk space matters.** PostgreSQL and the game build need free space. The launcher does not
    relocate its data automatically in this build.
15. **The installer carries a PostgreSQL runtime.** It is roughly 145 MB compressed and installs
    per-user.
    Licensing is included under `resources/pgsql/SERVER_LICENSE.txt`.
16. **No in-launcher friends/party management.** Those live on the website and in game.
17. **Local mode has no administrator UI.** The admin website/VPS stack still exists, but a local
    install intentionally creates no bootstrap admin. Accounts are created through registration.

## Website / accounts (optional, not used by local play)

18. **No email verification, password reset or 2FA** without a configured mail provider.
19. **No moderation UI beyond bans and error triage.**
20. **No payments.** The storefront uses the game's own currency logic; no real-money checkout.
21. **No custom avatar upload.**
22. **Admin Arena rules editor is read-only in the UI.**

## Platform / operations

23. **Docker deployment was not executed in this workspace.** The Docker daemon is unavailable
    locally; `docker compose config` validates the production stack, but containers were not started.
24. **No TLS/domain test was possible** without a public domain. Caddy configuration is provided;
    certificate issuance must be observed on the VPS.
25. **No multi-server scaling.** One backend process, one PostgreSQL instance, in-memory rate limits,
    exchange codes and XMPP presence.
26. **Backups are host scripts, not a managed service.** Local data is only as safe as the PC; copy it
    off the machine if it matters.
27. **Monitoring is minimal.** Health endpoint, status view and optional Uptime Kuma; no metrics,
    tracing or alerting pipeline.

## Compatibility

28. **Fortnite 10.40 only.** Newer/older clients speak different protocols; the backend is built for
    build `++Fortnite+Release-10.40-CL-9380822-Windows`.
29. **No game files are distributed.** The build, paks, DLLs and any cosmetics extracted from the game
    remain the player's responsibility and remain Epic's property.
30. **Anti-cheat/anti-virus** may flag client injection. No evasion is implemented.
31. **Platform-level rate limits are per-process**, so a restart clears them.
