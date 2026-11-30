import { Router } from "express";
import { one, query } from "../../db/pool";
import { ArenaRules } from "@ogfn/arena";
import { divisionMeta, getActiveSeason, arenaLeaderboard } from "../arenaService";
import { handleError, pagination, route } from "../validate";

function siteSettings(value: any) {
  return {
    name: value?.name ?? "Nexium",
    tagline: value?.tagline ?? "Chapter 2 Season 2. 12.50. Rebuilt.",
    discordUrl: value?.discordUrl ?? "",
    supportEmail: value?.supportEmail ?? "",
    maintenance: Boolean(value?.maintenance),
    registrationOpen: value?.registrationOpen !== false,
  };
}

export default function publicRoutes(): Router {
  const router = Router();

  router.get(
    "/site",
    route(async (_req, res) => {
      const settings = await one<{ value: any }>(
        `SELECT value FROM platform_settings WHERE key = 'site'`
      );
      const build = await one<{ value: any }>(
        `SELECT value FROM platform_settings WHERE key = 'game_build'`
      );
      const downloads = await one<{ value: any }>(
        `SELECT value FROM platform_settings WHERE key = 'downloads'`
      );
      const release = await one(
        `SELECT version, channel, notes, download_url, sha256, size_bytes, published_at
           FROM launcher_releases WHERE is_current = true LIMIT 1`
      );

      res.json({
        site: siteSettings(settings?.value),
        gameBuild: build?.value ?? null,
        downloads: downloads?.value ?? null,
        launcher: release ?? null,
      });
    }, "site")
  );

  router.get(
    "/news",
    route(async (req, res) => {
      const { limit, offset } = pagination(req);
      const rows = await query(
        `SELECT id, slug, title, excerpt, cover_image, category, published_at
           FROM news_posts WHERE is_published = true
          ORDER BY published_at DESC LIMIT $1 OFFSET $2`,
        [limit, offset]
      );
      const total = await one<{ count: number }>(
        `SELECT count(*)::int AS count FROM news_posts WHERE is_published = true`
      );
      res.json({ posts: rows.rows, total: total?.count ?? 0 });
    }, "news")
  );

  router.get(
    "/news/:slug",
    route(async (req, res) => {
      const post = await one(
        `SELECT n.id, n.slug, n.title, n.excerpt, n.body_md, n.cover_image, n.category,
                n.published_at, u.username AS author
           FROM news_posts n LEFT JOIN users u ON u.id = n.author_id
          WHERE n.slug = $1 AND n.is_published = true`,
        [req.params.slug]
      );
      if (!post) {
        res.status(404).json({ error: "Post not found" });
        return;
      }
      res.json({ post });
    }, "news-post")
  );

  router.get(
    "/status",
    route(async (_req, res) => {
      const { databaseHealth } = await import("../../db/pool");
      const health = await databaseHealth();

      const [users, matchesToday, activeSessions, release] = await Promise.all([
        one<{ count: number }>(`SELECT count(*)::int AS count FROM users WHERE banned = false`),
        one<{ count: number }>(
          `SELECT count(*)::int AS count FROM arena_matches WHERE created_at > now() - interval '24 hours'`
        ),
        query(
          `SELECT session_key, name, playlist, region, players, max_players, state, mode, last_heartbeat_at
             FROM server_sessions WHERE last_heartbeat_at > now() - interval '90 seconds'
            ORDER BY players DESC LIMIT 50`
        ),
        one(`SELECT version FROM launcher_releases WHERE is_current = true LIMIT 1`),
      ]);

      let online = 0;
      try {
        const { Globals } = await import("../../xmpp/types/XmppTypes");
        online = Array.isArray((Globals as any).Clients) ? (Globals as any).Clients.length : 0;
      } catch {
        online = 0;
      }

      const settings = await one<{ value: any }>(
        `SELECT value FROM platform_settings WHERE key = 'site'`
      );

      res.json({
        status: health.ok ? "online" : "degraded",
        maintenance: Boolean(settings?.value?.maintenance),
        database: { ok: health.ok, latencyMs: health.latencyMs },
        uptimeSeconds: Math.floor(process.uptime()),
        registeredPlayers: users?.count ?? 0,
        onlinePlayers: online,
        arenaMatchesLast24h: matchesToday?.count ?? 0,
        launcherVersion: (release as any)?.version ?? null,
        gameBuild: `${process.env.GAME_BUILD_VERSION || "12.50"} (CL-${process.env.GAME_BUILD_CL || "13137020"})`,
        servers: activeSessions.rows,
        checkedAt: new Date().toISOString(),
      });
    }, "status")
  );

  router.get(
    "/servers",
    route(async (_req, res) => {
      const rows = await query(
        `SELECT session_key, name, playlist, region, players, max_players, state, mode, last_heartbeat_at
           FROM server_sessions WHERE last_heartbeat_at > now() - interval '90 seconds'
          ORDER BY players DESC, name ASC LIMIT 100`
      );
      res.json({ servers: rows.rows });
    }, "servers")
  );

  router.get(
    "/arena/season",
    route(async (_req, res) => {
      const season = await getActiveSeason();
      if (!season) {
        res.status(503).json({ error: "No Arena season is active" });
        return;
      }
      const rules = season.rules as ArenaRules;
      res.json({
        season: {
          id: season.id,
          slug: season.slug,
          name: season.name,
          startsAt: season.starts_at,
          endsAt: season.ends_at,
        },
        rules,
        divisions: rules.divisions,
      });
    }, "arena-season")
  );

  router.get(
    "/leaderboards/arena",
    route(async (req, res) => {
      const season = await getActiveSeason();
      if (!season) {
        res.status(503).json({ error: "No Arena season is active" });
        return;
      }
      const { limit, offset, page } = pagination(req);
      const division = typeof req.query.division === "string" ? req.query.division : undefined;
      const board = await arenaLeaderboard({ seasonId: season.id, division, limit, offset });

      res.json({
        season: { slug: season.slug, name: season.name },
        page,
        limit,
        total: board.total,
        entries: board.entries.map((entry) => ({
          ...entry,
          divisionMeta: divisionMeta(season.rules as ArenaRules, entry.division),
        })),
      });
    }, "arena-leaderboard")
  );

  router.get(
    "/leaderboards/career",
    route(async (req, res) => {
      const { limit, offset } = pagination(req);
      const metric = ["wins", "kills", "matches"].includes(String(req.query.metric))
        ? String(req.query.metric)
        : "wins";
      const mode = ["solos", "duos", "squad", "ltm"].includes(String(req.query.mode))
        ? String(req.query.mode)
        : "solos";

      const rows = await query(
        `SELECT u.username, u.display_name, u.avatar_url, u.country,
                s.matches, s.wins, s.kills,
                ROW_NUMBER() OVER (ORDER BY s.${metric} DESC, s.matches ASC) AS position
           FROM player_stats s JOIN users u ON u.id = s.user_id
          WHERE s.mode = $1 AND u.banned = false
          ORDER BY s.${metric} DESC, s.matches ASC
          LIMIT $2 OFFSET $3`,
        [mode, limit, offset]
      );

      res.json({ mode, metric, entries: rows.rows });
    }, "career-leaderboard")
  );

  router.get(
    "/players/:username",
    route(async (req, res) => {
      const username = String(req.params.username);
      const user = await one(
        `SELECT id, account_id, username, display_name, bio, country, avatar_url, created_at, role, banned
           FROM users WHERE lower(username) = lower($1)`,
        [username]
      );
      if (!user) {
        res.status(404).json({ error: "Player not found" });
        return;
      }

      const stats = await query(
        `SELECT mode, matches, wins, kills, deaths, damage, minutes FROM player_stats WHERE user_id = $1 ORDER BY mode`,
        [user.id]
      );

      const season = await getActiveSeason();
      const arena = season
        ? await one(
            `SELECT points, highest_points, division, matches, wins, kills, placement_pts, elimination_pts, updated_at
               FROM arena_profiles WHERE season_id = $1 AND user_id = $2`,
            [season.id, user.id]
          )
        : null;

      const recent = await query(
        `SELECT placement, eliminations, placement_pts, elimination_pts, bus_fare,
                points_delta, points_after, division_before, division_after, playlist, created_at
           FROM arena_matches WHERE user_id = $1 ORDER BY created_at DESC LIMIT 10`,
        [user.id]
      );

      res.json({
        player: {
          accountId: user.account_id,
          username: user.username,
          displayName: user.display_name || user.username,
          bio: user.bio,
          country: user.country,
          avatarUrl: user.avatar_url,
          createdAt: user.created_at,
        },
        stats: stats.rows,
        arena: season
          ? {
              season: { slug: season.slug, name: season.name },
              profile: arena,
              divisionMeta: arena ? divisionMeta(season.rules as ArenaRules, arena.division) : null,
            }
          : null,
        recentMatches: recent.rows,
      });
    }, "player")
  );

  return router;
}
