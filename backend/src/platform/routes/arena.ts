import { Router } from "express";
import { ArenaRules, divisionProgress, nextDivision } from "@ogfn/arena";
import { one, query } from "../../db/pool";
import {
  arenaStanding,
  divisionMeta,
  ensureArenaProfile,
  getActiveSeason,
  reportArenaMatch,
} from "../arenaService";
import { rateLimit, requireAuth, requestIp } from "../security";
import { intParam, optionalString, route, ValidationError } from "../validate";

function scoringView(seasonRules: ArenaRules, profile: any) {
  const division = divisionMeta(seasonRules, profile.division);
  return {
    division,
    next: nextDivision(division, seasonRules.divisions),
    progress: divisionProgress(profile.points, seasonRules),
  };
}

export default function arenaRoutes(): Router {
  const router = Router();

  router.get(
    "/me",
    requireAuth,
    route(async (req, res) => {
      const season = await getActiveSeason();
      if (!season) {
        res.status(503).json({ error: "No Arena season is active" });
        return;
      }

      const profile = await ensureArenaProfile(season.id, req.auth!.id, season.rules as ArenaRules);
      const standing = await arenaStanding(season.id, req.auth!.id);
      const recent = await query(
        `SELECT id, placement, eliminations, placement_pts, elimination_pts, bus_fare,
                points_delta, points_after, division_before, division_after, playlist, created_at
           FROM arena_matches WHERE user_id = $1 AND season_id = $2
          ORDER BY created_at DESC LIMIT 20`,
        [req.auth!.id, season.id]
      );

      res.setHeader("Cache-Control", "private, no-store");
      res.json({
        season: { slug: season.slug, name: season.name },
        profile: { ...profile, standing },
        ...scoringView(season.rules as ArenaRules, profile),
        recentMatches: recent.rows,
      });
    }, "arena-me")
  );

  router.get(
    "/matches",
    requireAuth,
    route(async (req, res) => {
      const limit = Math.min(100, Math.max(1, Number(req.query.limit || 25)));
      const rows = await query(
        `SELECT id, placement, eliminations, placement_pts, elimination_pts, bus_fare,
                points_delta, points_after, division_before, division_after, playlist, created_at
           FROM arena_matches WHERE user_id = $1 ORDER BY created_at DESC LIMIT $2`,
        [req.auth!.id, limit]
      );
      res.setHeader("Cache-Control", "private, no-store");
      res.json({ matches: rows.rows });
    }, "arena-matches")
  );

  /**
   * Records a finished Arena match.
   *
   * Two callers are supported:
   *  - a signed-in player reporting their own result (launcher/game bridge)
   *  - a trusted game service, authenticated with GAME_SERVER_API_KEY, which
   *    must supply accountId. This is the path a real dedicated server should
   *    use, because client-reported results are only as trustworthy as the
   *    client (see documentation/LIMITATIONS.md).
   */
  router.post(
    "/matches",
    rateLimit({ windowMs: 60 * 1000, max: 40 }),
    route(async (req, res) => {
      const serviceKey = process.env.GAME_SERVER_API_KEY;
      const providedKey = req.headers["x-ogfn-service-key"];
      const isService = Boolean(serviceKey && providedKey && providedKey === serviceKey);
      const allowClientReports = process.env.ALLOW_CLIENT_MATCH_REPORTS === "true";

      if (!isService && !allowClientReports) {
        res.status(403).json({
          error:
            "Arena results are accepted only from the trusted game service. Client-reported stats cannot award points.",
        });
        return;
      }
      if (!isService) {
        await new Promise<void>((resolve, reject) => {
          requireAuth(req, res, (error?: any) => (error ? reject(error) : resolve()));
        });
        if (!req.auth) return;
      }

      const placement = intParam(req.body.placement, "placement", 1, 100);
      const eliminations = intParam(req.body.eliminations, "eliminations", 0, 99);
      const playlist = optionalString(req.body.playlist, "playlist", 64) || "playlist_defaultsolo";
      const clientMatchId = optionalString(req.body.clientMatchId, "clientMatchId", 128) || null;
      if (isService && (!clientMatchId || clientMatchId.length < 8)) {
        throw new ValidationError("clientMatchId is required for trusted Arena reports");
      }

      let userId = req.auth?.id;
      if (isService) {
        const accountId = optionalString(req.body.accountId, "accountId", 64);
        if (!accountId) throw new ValidationError("accountId is required for service reports");
        const user = await one<{ id: string }>(`SELECT id FROM users WHERE account_id = $1`, [accountId]);
        if (!user) {
          res.status(404).json({ error: "Account not found" });
          return;
        }
        userId = user.id;
      }

      if (!userId) {
        res.status(401).json({ error: "Authentication required" });
        return;
      }

      const result = await reportArenaMatch({
        userId,
        placement,
        eliminations,
        playlist,
        clientMatchId,
        metadata: {
          reportedBy: isService ? "service" : "client",
          ip: requestIp(req),
          userAgent: req.headers["user-agent"] ?? null,
        },
      });

      const rules = result.season.rules as ArenaRules;
      res.status(result.duplicate ? 200 : 201).json({
        duplicate: result.duplicate,
        match: {
          placement: result.match.placement,
          eliminations: result.match.eliminations,
          placementPoints: result.match.placement_pts,
          eliminationPoints: result.match.elimination_pts,
          busFare: result.match.bus_fare,
          pointsDelta: result.match.points_delta,
          pointsAfter: result.match.points_after,
          divisionBefore: result.match.division_before,
          divisionAfter: result.match.division_after,
        },
        profile: {
          points: result.profile.points,
          highestPoints: result.profile.highest_points,
          division: result.profile.division,
          matches: result.profile.matches,
          wins: result.profile.wins,
          kills: result.profile.kills,
        },
        ...scoringView(rules, result.profile),
      });
    }, "arena-report")
  );

  return router;
}
