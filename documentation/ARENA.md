# Arena

Arena is a persistent, season-scoped ladder driven by `@ogfn/arena` and stored in PostgreSQL.

## Rules (Season X defaults)

Seeded into `arena_seasons.rules` and editable per season by an administrator.

- **Elimination:** 1 point each.
- **Placement points** (highest matching entry wins):

| Placement | Points |
| --- | --- |
| 1 | 20 |
| 2 | 16 |
| 3 | 13 |
| 4 | 11 |
| 5 | 10 |
| 6 | 9 |
| 7 | 8 |
| 8 | 7 |
| 9 | 6 |
| 10 | 5 |
| 11–15 | 4 |
| 16–25 | 2 |
| 26+ | 0 |

- **Bus fare** is charged based on the division the player was in **before** the match:

| Division | Bus fare |
| --- | --- |
| Open League I | 0 |
| Open League II | 1 |
| Open League III | 2 |
| Contender I–III | 3 |
| Champion I–III | 4 |

Formula: `delta = eliminations × eliminationPoints + placementPoints − busFare`.
Points can decrease; the peak (`highest_points`) only rises.

## Divisions

| Division | Key | Min points | Tier |
| --- | --- | --- | --- |
| Open League I | `open_1` | 0 | open |
| Open League II | `open_2` | 150 | open |
| Open League III | `open_3` | 300 | open |
| Contender League I | `contender_1` | 500 | contender |
| Contender League II | `contender_2` | 750 | contender |
| Contender League III | `contender_3` | 1000 | contender |
| Champion League I | `champion_1` | 1500 | champion |
| Champion League II | `champion_2` | 2200 | champion |
| Champion League III | `champion_3` | 3000 | champion |

Division changes write an `arena_rank_events` row. Progress to the next division is
`(points − current.minPoints) / (next.minPoints − current.minPoints)` clamped to 0–1.

## Reporting a match

`POST /api/v1/arena/matches`

- Player token: self-reported (community trust model).
- `X-OGFN-Service-Key` + `accountId`: trusted server report. Use this for any real dedicated server.
- `clientMatchId` (optional, ≤128 chars) makes the report idempotent: a duplicate returns the
  original result with HTTP 200 and `duplicate: true`.

In one transaction the backend inserts `arena_matches`, updates `arena_profiles` (points, peak,
division, match/win/kill counters, placement/elimination totals), writes a rank event when the
division changes, upserts `player_stats` for the playlist mode, and updates the game account's
`Accounts.stats` document so the in-game stats page matches the website.

## Season resets

`POST /api/v1/admin/arena/rotate {slug, name}`:

1. Marks the current season inactive and sets `ends_at`.
2. Creates the new season with the same rules and starts everyone at Open League I (profiles are
   created lazily on first read).
3. Keeps all previous matches and profiles for history; nothing is deleted.

The website and launcher always read the active season. Rotating during a live deployment is safe;
players keep their accounts, cosmetics and career stats.

## Reading the ladder

- `GET /api/v1/arena/season` — season + rules + divisions.
- `GET /api/v1/arena/me` — personal profile, standing, progress, recent matches.
- `GET /api/v1/leaderboards/arena?division=&page=&limit=` — ranked by points, wins, matches (stable
  tiebreak on user id), optionally filtered by division.
- `GET /api/v1/players/:username` — public Arena summary and history.

Ties are broken by wins, then fewer matches, then user id, so pagination is stable.

## Tests

```bash
cd arena && npm test          # scoring, placement ranges, bus fare, validation, division progress
cd backend && node test/api.test.js   # end-to-end reports, leaderboard updates, season rotation
```

The integration suite covers: a first report, a duplicate report, bus fare at a higher division,
leaderboard position changes, the trusted service path, and a season rotation resetting points.
