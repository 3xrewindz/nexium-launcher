# Database

PostgreSQL 16+ schema for OGFN Season X. Migrations are plain SQL and are applied automatically by
the backend at startup (`src/db/migrate.ts`), tracked in `schema_migrations`.

```
migrations/
  001_init.sql              schema
  002_seed_listen_servers.sql  seed/demo lobby data (safe to skip in production)
```

## Tables

| Table | Purpose |
| --- | --- |
| `users` | Account identity shared by website, launcher and game (`account_id`) |
| `sessions` | Hashed refresh tokens, device/IP, revocation |
| `user_settings` | Theme/language/notification/launcher preferences |
| `game_documents` | JSONB documents for the game's five Mongo-shaped collections (`Users`, `Accounts`, `Friends`, `Profiles`, `Servers`) |
| `player_stats` | Career aggregates per mode |
| `friendships` | Requests, accepted, blocked |
| `parties`, `party_members` | Party state and join codes |
| `arena_seasons` | Rules, active flag, dates |
| `arena_profiles` | Points, peak, division, counters per season/user |
| `arena_matches` | Immutable match reports with point breakdown and metadata |
| `arena_rank_events` | Division promotions/demotions |
| `news_posts` | Markdown announcements |
| `launcher_releases` | Version, channel, HTTPS URL, SHA-256, current flag |
| `error_reports` | Launcher/website/game reports and triage status |
| `server_sessions` | Player-hosted lobby registry + heartbeat |
| `audit_log` | Admin actions |
| `platform_settings` | Site/build/downloads configuration JSON |

## Identity

`users.account_id` is a UUID string used verbatim by the game protocol. Registration creates the
`users` row plus the `Users` and `Accounts` documents in one transaction. Do not create game accounts
outside `createAccount()` or the two stores will diverge.

## Local setup

```bash
# project-local cluster example (port 5433)
initdb -D .pgdata -U ogfn --auth=trust
pg_ctl -D .pgdata -o "-p 5433" start
createdb -p 5433 -U ogfn ogfn
psql -p 5433 -U ogfn -d ogfn -f database/migrations/001_init.sql
```

Or simply start the backend with `DATABASE_URL` set; it creates `schema_migrations` and applies every
file in order.

## Backups

Production uses `deployment/scripts/backup.sh` (`pg_dump | gzip`, 14-day retention, checksum) and
`restore.sh` (refuses without `FORCE=1`). Test a restore before going public.

## Rules

- Never edit an applied migration; add a new numbered file.
- All application SQL is parameterised.
- Deleting a user cascades to sessions, stats, friendships, party membership and Arena rows.
- Deleting a season cascades to its profiles, matches and rank events; prefer archiving via rotation.
