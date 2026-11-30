import crypto from "node:crypto";
import { Router } from "express";
import { one, query } from "../../db/pool";
import { Globals } from "../../xmpp/types/XmppTypes";
import { config } from "../config";
import { optionalAuth, rateLimit, requireAuth } from "../security";
import { asString, optionalString, route } from "../validate";

export default function launcherRoutes(): Router {
  const router = Router();

  router.get(
    "/config",
    route(async (_req, res) => {
      const build = await one<{ value: any }>(`SELECT value FROM platform_settings WHERE key = 'game_build'`);
      const settings = await one<{ value: any }>(`SELECT value FROM platform_settings WHERE key = 'site'`);
      const release = await one(`SELECT version FROM launcher_releases WHERE is_current = true LIMIT 1`);

      res.json({
        apiBase: process.env.PUBLIC_BASE_URL || "",
        xmppUrl: config.publicXmppUrl,
        matchmakerUrl: config.publicMatchmakerUrl,
        gameBuild: build?.value ?? {
          version: config.gameBuild.version,
          cl: config.gameBuild.cl,
        },
        maintenance: Boolean(settings?.value?.maintenance),
        registrationOpen: settings?.value?.registrationOpen !== false,
        latestLauncherVersion: (release as any)?.version ?? null,
        minimumLauncherVersion: process.env.MIN_LAUNCHER_VERSION || "1.0.0",
      });
    }, "launcher-config")
  );

  /**
   * Read-only locker for the signed-in player. The launcher uses this to show
   * what the account already owns; it deliberately has no write counterpart,
   * so a launcher cannot add cosmetics to an account.
   */
  router.get(
    "/locker",
    requireAuth,
    route(async (req, res) => {
      const row = await one<{ data: any }>(
        `SELECT data FROM game_documents WHERE collection = 'Accounts' AND id = $1`,
        [req.auth!.accountId]
      );

      const athena = row?.data?.athena;
      const items = athena?.items && typeof athena.items === "object" ? athena.items : {};
      const owned = new Set<string>();

      for (const item of Object.values<any>(items)) {
        if (typeof item?.templateId === "string" && item.templateId.includes(":")) {
          owned.add(item.templateId);
        }
        // Equipped cosmetics live in the locker's slot data, not always as an
        // item of their own, but the account still owns them.
        const slots = item?.attributes?.locker_slots_data?.slots;
        if (slots && typeof slots === "object") {
          for (const slot of Object.values<any>(slots)) {
            const equipped = Array.isArray(slot?.items) ? slot.items : [];
            for (const templateId of equipped) {
              if (typeof templateId === "string" && templateId.includes(":")) owned.add(templateId);
            }
          }
        }
      }

      res.setHeader("Cache-Control", "private, no-store");
      res.json({ owned: [...owned] });
    }, "locker")
  );

  /**
   * Issues a single-use, two-minute exchange code for the signed-in player.
   * The game client exchanges it at /account/api/oauth/token
   * (grant_type=exchange_code), which is how 10.40 expects a launcher to
   * hand off a session without ever putting a password on the command line.
   */
  router.post(
    "/exchange",
    requireAuth,
    route(async (req, res) => {
      const codes = Globals.exchangeCodes as any[];
      const now = Date.now();
      for (let index = codes.length - 1; index >= 0; index -= 1) {
        if (codes[index].expiresAt && Number(codes[index].expiresAt) <= now) codes.splice(index, 1);
      }

      const exchangeCode = crypto.randomBytes(20).toString("hex");
      codes.push({
        exchange_code: exchangeCode,
        accountId: req.auth!.accountId,
        createdAt: now,
        expiresAt: now + 120 * 1000,
      });

      res.setHeader("Cache-Control", "private, no-store");
      res.json({ exchangeCode, expiresIn: 120 });
    }, "launcher-exchange")
  );

  router.get(
    "/latest",
    route(async (req, res) => {
      const channel = ["stable", "beta"].includes(String(req.query.channel))
        ? String(req.query.channel)
        : "stable";

      const release = await one(
        `SELECT version, channel, notes, download_url, sha256, size_bytes, published_at
           FROM launcher_releases WHERE channel = $1 AND is_current = true LIMIT 1`,
        [channel]
      );
      if (!release) {
        res.status(404).json({ error: "No release published for this channel" });
        return;
      }
      res.json({ release });
    }, "launcher-latest")
  );

  router.post(
    "/errors",
    rateLimit({ windowMs: 60 * 60 * 1000, max: 30 }),
    optionalAuth,
    route(async (req, res) => {
      const message = asString(req.body.message, "message", 4000);
      const stack = optionalString(req.body.stack, "stack", 16000);
      const appVersion = optionalString(req.body.appVersion, "appVersion", 32);
      const source = ["launcher", "website", "backend", "game"].includes(String(req.body.source))
        ? String(req.body.source)
        : "launcher";
      const metadata =
        req.body.metadata && typeof req.body.metadata === "object" ? req.body.metadata : {};

      const row = await one(
        `INSERT INTO error_reports (user_id, source, message, stack, app_version, metadata)
         VALUES ($1,$2,$3,$4,$5,$6::jsonb) RETURNING id, created_at`,
        [req.auth?.id ?? null, source, message, stack ?? null, appVersion ?? null, JSON.stringify(metadata)]
      );

      res.status(201).json({ ok: true, report: row });
    }, "launcher-error")
  );

  router.post(
    "/sessions",
    requireAuth,
    route(async (req, res) => {
      const sessionKey = asString(req.body.sessionKey, "sessionKey", 128);
      const name = optionalString(req.body.name, "name", 64) || `${req.auth!.username}'s session`;
      const playlist = optionalString(req.body.playlist, "playlist", 64) || "playlist_defaultsolo";
      const region = optionalString(req.body.region, "region", 8) || "NAE";
      const buildId = optionalString(req.body.buildId, "buildId", 64) || `++Fortnite+Release-${config.gameBuild.version}-CL-${config.gameBuild.cl}-Windows`;
      const address = optionalString(req.body.address, "address", 255) || null;
      const port = req.body.port ? Number(req.body.port) : null;
      const players = Number(req.body.players || 1);
      const maxPlayers = Number(req.body.maxPlayers || 100);
      const state = ["starting", "online", "full", "offline"].includes(String(req.body.state))
        ? String(req.body.state)
        : "online";
      const mode = optionalString(req.body.mode, "mode", 32) || "listen";

      const row = await one(
        `INSERT INTO server_sessions
           (session_key, host_user_id, name, mode, playlist, region, build_id, address, port, players, max_players, state, last_heartbeat_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12, now())
         ON CONFLICT (session_key) DO UPDATE SET
           host_user_id = EXCLUDED.host_user_id, name = EXCLUDED.name, mode = EXCLUDED.mode,
           playlist = EXCLUDED.playlist, region = EXCLUDED.region, build_id = EXCLUDED.build_id,
           address = EXCLUDED.address, port = EXCLUDED.port, players = EXCLUDED.players,
           max_players = EXCLUDED.max_players, state = EXCLUDED.state, last_heartbeat_at = now()
         RETURNING *`,
        [
          sessionKey,
          req.auth!.id,
          name,
          mode,
          playlist,
          region,
          buildId,
          address,
          port,
          Math.max(0, players),
          Math.max(1, maxPlayers),
          state,
        ]
      );

      res.json({ ok: true, session: row });
    }, "session-heartbeat")
  );

  router.delete(
    "/sessions/:key",
    requireAuth,
    route(async (req, res) => {
      await query(
        `UPDATE server_sessions SET state = 'offline', last_heartbeat_at = now()
          WHERE session_key = $1 AND host_user_id = $2`,
        [req.params.key, req.auth!.id]
      );
      res.json({ ok: true });
    }, "session-close")
  );

  return router;
}
