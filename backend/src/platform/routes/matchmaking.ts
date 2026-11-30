import crypto from "node:crypto";
import { Router } from "express";
import { query } from "../../db/pool";
import { config } from "../config";
import { requireAuth, optionalAuth, rateLimit } from "../security";
import { asString, optionalString, route, ValidationError } from "../validate";
import {
  availableServerCount,
  cancelTicket,
  cleanupMatchmaking,
  getAssignment,
  getPlayerRegion,
  getSessionForAccount,
  getSessionForResult,
  heartbeatServer,
  latestOpenTicket,
  markSessionEnded,
  normalizePlaylist,
  normalizeRegion,
  recordMatchResult,
  regionAvailability,
  registerServer,
  setPlayerRegion,
  unregisterServer,
} from "../matchmakingService";

function serviceKeyMatches(provided: unknown): boolean {
  const expected = process.env.GAME_SERVER_API_KEY;
  if (!expected || typeof provided !== "string" || !provided) return false;
  const a = Buffer.from(expected);
  const b = Buffer.from(provided);
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

function requireGameService(req: any, res: any): boolean {
  if (!serviceKeyMatches(req.headers["x-ogfn-service-key"])) {
    res.status(403).json({
      error: "A trusted game-service key is required for this endpoint.",
      code: "game_service_auth_required",
    });
    return false;
  }
  return true;
}

function buildId(): string {
  return (
    process.env.GAME_BUILD_ID ||
    `++Fortnite+Release-${process.env.GAME_BUILD_VERSION || config.gameBuild.version}-CL-${
      process.env.GAME_BUILD_CL || config.gameBuild.cl
    }-Windows`
  );
}

export default function matchmakingRoutes(): Router {
  const router = Router();

  /** Authenticated region availability for the launcher selector. */
  router.get(
    "/matchmaking/regions",
    requireAuth,
    route(async (req, res) => {
      const playlist = normalizePlaylist(req.query.playlist || "playlist_defaultsolo");
      const rows = await regionAvailability(playlist, String(req.query.buildId || buildId()));
      res.setHeader("Cache-Control", "private, no-store");
      res.json({
        buildId: String(req.query.buildId || buildId()),
        playlist,
        regions: rows,
      });
    }, "matchmaking-regions")
  );

  /** Current queue/assignment state for the signed-in player. */
  router.get(
    "/matchmaking/status",
    requireAuth,
    route(async (req, res) => {
      const ticket = await latestOpenTicket(req.auth!.accountId);
      if (!ticket) {
        res.json({ state: "idle", ticket: null, assignment: null });
        return;
      }
      const assignment = await getAssignment(ticket);
      res.setHeader("Cache-Control", "private, no-store");
      res.json({
        state: ticket.status === "matched" ? "matched" : "queued",
        ticket: {
          ticketId: ticket.ticket_id,
          playlist: ticket.playlist,
          region: ticket.region,
          status: ticket.status,
          createdAt: ticket.created_at,
          expiresAt: ticket.expires_at,
        },
        assignment: assignment
          ? {
              sessionId: assignment.sessionId,
              server: assignment.server.name,
              region: assignment.server.region,
              playlist: assignment.server.playlist,
            }
          : null,
      });
    }, "matchmaking-status")
  );

  /** Explicitly leave the queue. */
  router.post(
    "/matchmaking/leave",
    requireAuth,
    route(async (req, res) => {
      const ticket = await latestOpenTicket(req.auth!.accountId);
      if (ticket) await cancelTicket(ticket.ticket_id, req.auth!.accountId);
      res.json({ ok: true, left: Boolean(ticket) });
    }, "matchmaking-leave")
  );

  /** Persist the launcher's selected region so tickets use that server pool. */
  router.get(
    "/matchmaking/preference",
    requireAuth,
    route(async (req, res) => {
      const region = (await getPlayerRegion(req.auth!.id)) || "NAE";
      res.setHeader("Cache-Control", "private, no-store");
      res.json({ region });
    }, "matchmaking-preference")
  );

  router.patch(
    "/matchmaking/preference",
    requireAuth,
    route(async (req, res) => {
      const region = normalizeRegion(req.body.region);
      if (!region) throw new ValidationError("region must be NAE, NAW, NAC or EU");
      const available = await availableServerCount(region, "playlist_defaultsolo", buildId());
      // Save the preference even while a region is empty; the launcher shows
      // it as unavailable instead of silently redirecting to another region.
      await setPlayerRegion(req.auth!.id, region);
      res.json({ ok: true, region, available: available > 0 });
    }, "matchmaking-preference-set")
  );

  /** Trusted dedicated-server registration and heartbeat. */
  router.post(
    "/game-servers/register",
    rateLimit({ windowMs: 60_000, max: 60 }),
    route(async (req, res) => {
      if (!requireGameService(req, res)) return;
      const region = normalizeRegion(req.body.region);
      if (!region) throw new ValidationError("region must be NAE, NAW, NAC or EU");
      const address = asString(req.body.address, "address", 255)
        .replace(/^https?:\/\//i, "")
        .replace(/\/+$/, "");
      const port = Number(req.body.port);
      if (!Number.isInteger(port) || port < 1 || port > 65535) {
        throw new ValidationError("port must be between 1 and 65535");
      }
      const server = await registerServer({
        serverKey: asString(req.body.serverKey, "serverKey", 128),
        name: optionalString(req.body.name, "name", 120) || req.body.serverKey,
        address,
        port,
        region,
        playlist: normalizePlaylist(req.body.playlist || "playlist_defaultsolo"),
        buildId: optionalString(req.body.buildId, "buildId", 200) || buildId(),
        capacity: Number(req.body.capacity || 100),
        players: Number(req.body.players || 0),
        state: req.body.state,
      });
      res.status(201).json({ ok: true, server });
    }, "game-server-register")
  );

  router.post(
    "/game-servers/:key/heartbeat",
    rateLimit({ windowMs: 60_000, max: 240 }),
    route(async (req, res) => {
      if (!requireGameService(req, res)) return;
      const server = await heartbeatServer(String(req.params.key), {
        players: req.body.players === undefined ? undefined : Number(req.body.players),
        capacity: req.body.capacity === undefined ? undefined : Number(req.body.capacity),
        state: req.body.state,
      });
      if (!server) {
        res.status(404).json({ error: "Unknown game server. Register it again." });
        return;
      }
      res.json({ ok: true, server });
    }, "game-server-heartbeat")
  );

  router.delete(
    "/game-servers/:key",
    route(async (req, res) => {
      if (!requireGameService(req, res)) return;
      await unregisterServer(String(req.params.key));
      res.json({ ok: true });
    }, "game-server-unregister")
  );

  /** Service-only match results, used by a trusted dedicated server. */
  router.post(
    "/matchmaking/results",
    rateLimit({ windowMs: 60_000, max: 120 }),
    optionalAuth,
    route(async (req, res) => {
      const isService = serviceKeyMatches(req.headers["x-ogfn-service-key"]);
      const allowClient = String(process.env.ALLOW_CLIENT_MATCH_REPORTS || "") === "true";
      if (!isService && !(allowClient && req.auth)) {
        res.status(403).json({ error: "Match results must come from the game service." });
        return;
      }
      const accountId = isService
        ? asString(req.body.accountId, "accountId", 64)
        : req.auth!.accountId;
      const session = asString(req.body.sessionId, "sessionId", 128);
      const assignment = await getSessionForResult(session, accountId);
      if (!assignment) {
        res.status(404).json({ error: "That session is not assigned to this account." });
        return;
      }
      const placement = req.body.placement === undefined ? undefined : Number(req.body.placement);
      const eliminations =
        req.body.eliminations === undefined ? undefined : Number(req.body.eliminations);
      if (placement !== undefined && (!Number.isInteger(placement) || placement < 1)) {
        throw new ValidationError("placement must be a positive integer");
      }
      if (eliminations !== undefined && (!Number.isInteger(eliminations) || eliminations < 0)) {
        throw new ValidationError("eliminations must be zero or greater");
      }

      await recordMatchResult({
        sessionId: session,
        accountId,
        placement,
        eliminations,
        outcome: ["completed", "eliminated", "abandoned"].includes(String(req.body.outcome))
          ? req.body.outcome
          : "completed",
        payload: req.body.payload && typeof req.body.payload === "object" ? req.body.payload : {},
      });
      await markSessionEnded(session, accountId);
      res.status(201).json({ ok: true });
    }, "matchmaking-result")
  );

  /** Operator health view; no server addresses are exposed publicly. */
  router.get(
    "/matchmaking/servers",
    requireAuth,
    route(async (req, res) => {
      if (req.auth!.role !== "admin") {
        res.status(403).json({ error: "Administrator access required" });
        return;
      }
      const rows = await query(
        `SELECT server_key, name, region, playlist, build_id, capacity, players, state, last_heartbeat_at
           FROM game_servers ORDER BY region, name`
      );
      res.setHeader("Cache-Control", "private, no-store");
      res.json({ servers: rows.rows });
    }, "matchmaking-servers")
  );

  /** Internal cleanup can also be triggered by a scheduled operator job. */
  router.post(
    "/matchmaking/cleanup",
    route(async (req, res) => {
      if (!requireGameService(req, res)) return;
      await cleanupMatchmaking();
      res.json({ ok: true });
    }, "matchmaking-cleanup")
  );

  return router;
}
