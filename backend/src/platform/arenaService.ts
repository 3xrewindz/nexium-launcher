import { divisionFor, scoreMatch, validateRules, ArenaRules } from "@ogfn/arena";
import { withTransaction } from "../db/pool";

export interface SeasonRow {
  id: string;
  slug: string;
  name: string;
  starts_at: Date;
  ends_at: Date | null;
  is_active: boolean;
  rules: ArenaRules;
}

export interface ArenaProfileRow {
  id: string;
  season_id: string;
  user_id: string;
  points: number;
  highest_points: number;
  division: string;
  matches: number;
  wins: number;
  kills: number;
  placement_pts: number;
  elimination_pts: number;
  updated_at: Date;
}

export async function getActiveSeason(client?: {
  query: (text: string, params?: unknown[]) => Promise<{ rows: any[] }>;
}): Promise<SeasonRow | null> {
  const runner = client ?? (await import("../db/pool")).getPool();
  const result = await runner.query(
    `SELECT id, slug, name, starts_at, ends_at, is_active, rules
       FROM arena_seasons WHERE is_active LIMIT 1`
  );
  return (result.rows[0] as SeasonRow) ?? null;
}

function lowestDivision(rules: ArenaRules): string {
  return [...rules.divisions].sort((a, b) => a.minPoints - b.minPoints)[0].key;
}

export async function ensureArenaProfile(
  seasonId: string,
  userId: string,
  rules: ArenaRules
): Promise<ArenaProfileRow> {
  const { one } = await import("../db/pool");
  await one(
    `INSERT INTO arena_profiles (season_id, user_id, division)
     VALUES ($1, $2, $3)
     ON CONFLICT (season_id, user_id) DO NOTHING`,
    [seasonId, userId, lowestDivision(rules)]
  );

  const profile = await one<ArenaProfileRow>(
    `SELECT * FROM arena_profiles WHERE season_id = $1 AND user_id = $2`,
    [seasonId, userId]
  );
  if (!profile) throw new Error("Failed to create Arena profile");
  return profile;
}

function playlistToMode(playlist: string): "solos" | "duos" | "squad" | "ltm" {
  const value = playlist.toLowerCase();
  if (value.includes("duo")) return "duos";
  if (value.includes("squad")) return "squad";
  if (value.includes("solo")) return "solos";
  return "ltm";
}

export interface ReportMatchInput {
  userId: string;
  placement: number;
  eliminations: number;
  playlist?: string;
  clientMatchId?: string | null;
  metadata?: Record<string, unknown>;
}

export async function reportArenaMatch(input: ReportMatchInput): Promise<{
  duplicate: boolean;
  season: SeasonRow;
  match: any;
  profile: ArenaProfileRow;
  score?: ReturnType<typeof scoreMatch>;
}> {
  const season = await getActiveSeason();
  if (!season) throw new Error("No active Arena season");
  validateRules(season.rules);

  const playlist = input.playlist || "playlist_defaultsolo";
  const mode = playlistToMode(playlist);

  return withTransaction(async (client) => {
    await client.query(
      `INSERT INTO arena_profiles (season_id, user_id, division)
       VALUES ($1, $2, $3) ON CONFLICT (season_id, user_id) DO NOTHING`,
      [season.id, input.userId, lowestDivision(season.rules)]
    );

    const locked = await client.query<ArenaProfileRow>(
      `SELECT * FROM arena_profiles WHERE season_id = $1 AND user_id = $2 FOR UPDATE`,
      [season.id, input.userId]
    );
    const profile = locked.rows[0];

    if (input.clientMatchId) {
      const previous = await client.query(
        `SELECT * FROM arena_matches WHERE user_id = $1 AND client_match_id = $2`,
        [input.userId, input.clientMatchId]
      );
      if (previous.rowCount && previous.rows[0]) {
        return {
          duplicate: true,
          season,
          match: previous.rows[0],
          profile,
        };
      }
    }

    const score = scoreMatch(
      { points: profile.points, division: profile.division },
      { placement: input.placement, eliminations: input.eliminations },
      season.rules
    );

    const inserted = await client.query(
      `INSERT INTO arena_matches
        (season_id, user_id, playlist, placement, eliminations, placement_pts,
         elimination_pts, bus_fare, points_delta, points_after, division_before,
         division_after, client_match_id, metadata)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14::jsonb)
       RETURNING *`,
      [
        season.id,
        input.userId,
        playlist,
        input.placement,
        input.eliminations,
        score.placementPoints,
        score.eliminationPoints,
        score.busFare,
        score.pointsDelta,
        score.pointsAfter,
        score.divisionBefore,
        score.divisionAfter,
        input.clientMatchId || null,
        JSON.stringify(input.metadata || {}),
      ]
    );
    const match = inserted.rows[0];

    const updated = await client.query<ArenaProfileRow>(
      `UPDATE arena_profiles SET
         points = $3,
         highest_points = GREATEST(highest_points, $3),
         division = $4,
         matches = matches + 1,
         wins = wins + $5,
         kills = kills + $6,
         placement_pts = placement_pts + $7,
         elimination_pts = elimination_pts + $8,
         updated_at = now()
       WHERE season_id = $1 AND user_id = $2
       RETURNING *`,
      [
        season.id,
        input.userId,
        score.pointsAfter,
        score.divisionAfter,
        input.placement === 1 ? 1 : 0,
        input.eliminations,
        score.placementPoints,
        score.eliminationPoints,
      ]
    );

    if (score.divisionBefore !== score.divisionAfter) {
      await client.query(
        `INSERT INTO arena_rank_events (season_id, user_id, match_id, division_from, division_to, points_after)
         VALUES ($1,$2,$3,$4,$5,$6)`,
        [
          season.id,
          input.userId,
          match.id,
          score.divisionBefore,
          score.divisionAfter,
          score.pointsAfter,
        ]
      );
    }

    // Career aggregates powering the website and in-game stats endpoint.
    await client.query(
      `INSERT INTO player_stats (user_id, mode, matches, wins, kills)
       VALUES ($1,$2,1,$3,$4)
       ON CONFLICT (user_id, mode) DO UPDATE SET
         matches = player_stats.matches + 1,
         wins = player_stats.wins + $3,
         kills = player_stats.kills + $4,
         updated_at = now()`,
      [input.userId, mode, input.placement === 1 ? 1 : 0, input.eliminations]
    );

    const account = await client.query<{ data: any }>(
      `SELECT data FROM game_documents WHERE collection = 'Accounts' AND id = $1 FOR UPDATE`,
      [input.userId]
    );
    if (account.rowCount && account.rows[0]) {
      const data = account.rows[0].data;
      data.stats = data.stats || {};
      data.stats[mode] = data.stats[mode] || { wins: 0, kills: 0, matchplayed: 0 };
      data.stats[mode].matchplayed = Number(data.stats[mode].matchplayed || 0) + 1;
      data.stats[mode].kills = Number(data.stats[mode].kills || 0) + input.eliminations;
      if (input.placement === 1) {
        data.stats[mode].wins = Number(data.stats[mode].wins || 0) + 1;
      }
      await client.query(
        `UPDATE game_documents SET data = $2::jsonb, updated_at = now()
          WHERE collection = 'Accounts' AND id = $1`,
        [input.userId, JSON.stringify(data)]
      );
    }

    return {
      duplicate: false,
      season,
      match,
      profile: updated.rows[0],
      score,
    };
  });
}

export interface LeaderboardEntry {
  position: number;
  userId: string;
  username: string;
  displayName: string;
  avatarUrl: string | null;
  country: string | null;
  points: number;
  highestPoints: number;
  division: string;
  matches: number;
  wins: number;
  kills: number;
}

export async function arenaLeaderboard(options: {
  seasonId: string;
  division?: string;
  limit: number;
  offset: number;
}): Promise<{ entries: LeaderboardEntry[]; total: number }> {
  const { query, one } = await import("../db/pool");

  const params: unknown[] = [options.seasonId];
  let divisionFilter = "";
  if (options.division) {
    params.push(options.division);
    divisionFilter = `AND p.division = $${params.length}`;
  }

  const totalResult = await one<{ count: number }>(
    `SELECT count(*)::int AS count
       FROM arena_profiles p JOIN users u ON u.id = p.user_id
      WHERE p.season_id = $1 AND u.banned = false ${divisionFilter}`,
    params
  );

  params.push(options.limit, options.offset);
  const rows = await query(
    `WITH ranked AS (
       SELECT p.*, u.username, u.display_name, u.avatar_url, u.country,
              ROW_NUMBER() OVER (ORDER BY p.points DESC, p.wins DESC, p.matches ASC, p.user_id) AS position
         FROM arena_profiles p
         JOIN users u ON u.id = p.user_id
        WHERE p.season_id = $1 AND u.banned = false
     )
     SELECT * FROM ranked
      WHERE TRUE ${divisionFilter.replace("p.division", "ranked.division")}
      ORDER BY position
      LIMIT $${params.length - 1} OFFSET $${params.length}`,
    params
  );

  return {
    total: totalResult?.count ?? 0,
    entries: rows.rows.map((row: any) => ({
      position: Number(row.position),
      userId: row.user_id,
      username: row.username,
      displayName: row.display_name || row.username,
      avatarUrl: row.avatar_url,
      country: row.country,
      points: row.points,
      highestPoints: row.highest_points,
      division: row.division,
      matches: row.matches,
      wins: row.wins,
      kills: row.kills,
    })),
  };
}

export async function arenaStanding(seasonId: string, userId: string): Promise<number | null> {
  const { one } = await import("../db/pool");
  const row = await one<{ position: number }>(
    `SELECT position FROM (
       SELECT user_id, ROW_NUMBER() OVER (ORDER BY points DESC, wins DESC, matches ASC, user_id) AS position
         FROM arena_profiles p
        WHERE season_id = $1
          AND EXISTS (SELECT 1 FROM users u WHERE u.id = p.user_id AND u.banned = false)
     ) ranked WHERE user_id = $2`,
    [seasonId, userId]
  );
  return row?.position ?? null;
}

export function divisionMeta(rules: ArenaRules, key: string) {
  return rules.divisions.find((division) => division.key === key) ?? divisionFor(0, rules.divisions);
}

export async function rotateSeason(input: { slug: string; name: string }): Promise<SeasonRow> {
  const current = await getActiveSeason();
  if (!current) throw new Error("No active season to rotate");
  const rules = current.rules;

  return withTransaction(async (client) => {
    await client.query(
      `UPDATE arena_seasons SET is_active = false, ends_at = now() WHERE is_active`
    );
    const inserted = await client.query<SeasonRow>(
      `INSERT INTO arena_seasons (slug, name, starts_at, is_active, rules)
       VALUES ($1, $2, now(), true, $3::jsonb) RETURNING *`,
      [input.slug, input.name, JSON.stringify(rules)]
    );
    return inserted.rows[0];
  });
}
