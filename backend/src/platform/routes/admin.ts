import { randomUUID } from "node:crypto";
import { Router } from "express";
import { validateRules, ArenaRules } from "@ogfn/arena";
import { one, query, withTransaction } from "../../db/pool";
import { getActiveSeason, rotateSeason } from "../arenaService";
import { cosmeticsCatalog, grantCosmetics } from "../cosmetics";
import { hashPassword, requireAuth, requireRole, requestIp } from "../security";
import { asString, handleError, optionalString, pagination, route, ValidationError } from "../validate";

async function audit(
  actorId: string,
  action: string,
  targetType: string,
  targetId: string,
  metadata: unknown,
  ip: string
): Promise<void> {
  await query(
    `INSERT INTO audit_log (actor_id, action, target_type, target_id, metadata, ip)
     VALUES ($1,$2,$3,$4,$5::jsonb,$6)`,
    [actorId, action, targetType, targetId, JSON.stringify(metadata ?? {}), ip]
  );
}

export default function adminRoutes(): Router {
  const router = Router();
  router.use(requireAuth, requireRole("admin"));

  router.get(
    "/overview",
    route(async (_req, res) => {
      const [users, banned, matches, errors, servers, season] = await Promise.all([
        one<{ count: number }>(`SELECT count(*)::int AS count FROM users WHERE deleted_at IS NULL`),
        one<{ count: number }>(
          `SELECT count(*)::int AS count FROM users WHERE banned = true AND deleted_at IS NULL`
        ),
        one<{ count: number }>(
          `SELECT count(*)::int AS count FROM arena_matches WHERE created_at > now() - interval '24 hours'`
        ),
        one<{ count: number }>(`SELECT count(*)::int AS count FROM error_reports WHERE status = 'open'`),
        one<{ count: number }>(
          `SELECT count(*)::int AS count FROM server_sessions WHERE last_heartbeat_at > now() - interval '90 seconds'`
        ),
        getActiveSeason(),
      ]);

      res.json({
        users: users?.count ?? 0,
        banned: banned?.count ?? 0,
        arenaMatches24h: matches?.count ?? 0,
        openErrorReports: errors?.count ?? 0,
        activeServers: servers?.count ?? 0,
        season: season ? { slug: season.slug, name: season.name } : null,
        uptimeSeconds: Math.floor(process.uptime()),
      });
    }, "admin-overview")
  );

  router.get(
    "/users",
    route(async (req, res) => {
      const { limit, offset } = pagination(req);
      const search = typeof req.query.search === "string" ? req.query.search.trim() : "";
      const pattern = `%${search}%`;

      const rows = await query(
        `SELECT id, account_id, email, username, display_name, avatar_url, discord_id,
                role, banned, ban_reason, created_at, last_login_at
           FROM users
          WHERE deleted_at IS NULL AND ($1 = '' OR username ILIKE $2 OR email ILIKE $2)
          ORDER BY created_at DESC LIMIT $3 OFFSET $4`,
        [search, pattern, limit, offset]
      );
      const total = await one<{ count: number }>(
        `SELECT count(*)::int AS count FROM users
          WHERE deleted_at IS NULL AND ($1 = '' OR username ILIKE $2 OR email ILIKE $2)`,
        [search, pattern]
      );

      res.json({ users: rows.rows, total: total?.count ?? 0 });
    }, "admin-users")
  );

  router.patch(
    "/users/:id",
    route(async (req, res) => {
      const target = await one<{ id: string; role: string }>(`SELECT id, role FROM users WHERE id::text = $1`, [
        req.params.id,
      ]);
      if (!target) {
        res.status(404).json({ error: "User not found" });
        return;
      }

      const role = req.body.role ? String(req.body.role) : undefined;
      if (role && !["player", "moderator", "admin"].includes(role)) {
        throw new ValidationError("Invalid role");
      }
      const banned = typeof req.body.banned === "boolean" ? req.body.banned : undefined;
      const banReason = optionalString(req.body.banReason, "banReason", 500);

      if (target.id === req.auth!.id && (banned || role === "player")) {
        res.status(400).json({ error: "You cannot demote or ban your own administrator account" });
        return;
      }

      if (target.role === "admin" && (role === "player" || banned)) {
        const admins = await one<{ count: number }>(
          `SELECT count(*)::int AS count FROM users WHERE role = 'admin' AND banned = false`
        );
        if ((admins?.count ?? 0) <= 1) {
          res.status(400).json({ error: "At least one active administrator is required" });
          return;
        }
      }

      await query(
        `UPDATE users SET
           role = COALESCE($2, role),
           banned = COALESCE($3, banned),
           ban_reason = CASE WHEN $3 THEN $4 ELSE ban_reason END,
           updated_at = now()
         WHERE id = $1`,
        [target.id, role ?? null, banned ?? null, banReason ?? null]
      );

      if (banned) {
        await query(`UPDATE sessions SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL`, [target.id]);
      }

      await audit(req.auth!.id, "user.update", "user", target.id, { role, banned, banReason }, requestIp(req));
      const updated = await one(
        `SELECT id, email, username, role, banned, ban_reason FROM users WHERE id = $1`,
        [target.id]
      );
      res.json({ user: updated });
    }, "admin-user-update")
  );

  /** Banned players, with the reason and the most recent login. */
  router.get(
    "/bans",
    route(async (_req, res) => {
      const rows = await query(
        `SELECT id, account_id, email, username, display_name, avatar_url, discord_id,
                role, banned, ban_reason, created_at, last_login_at
           FROM users
          WHERE banned = true AND deleted_at IS NULL
          ORDER BY ban_reason NULLS LAST, username ASC`
      );
      res.json({ users: rows.rows, total: rows.rowCount ?? rows.rows.length });
    }, "admin-bans")
  );

  /** One click ban/unban for every player; administrators are protected. */
  router.post(
    "/users/bulk-ban",
    route(async (req, res) => {
      const banned = req.body.banned === true;
      const includeAdmins = req.body.includeAdmins === true;
      const reason = optionalString(req.body.reason, "reason", 500) || (banned ? "Banned by an administrator" : null);

      const updated = await query(
        `UPDATE users SET
           banned = $1,
           ban_reason = CASE WHEN $1 THEN COALESCE($2, ban_reason, 'Banned by an administrator') ELSE ban_reason END,
           updated_at = now()
         WHERE deleted_at IS NULL AND id <> $3 ${includeAdmins ? "" : "AND role <> 'admin'"}
         RETURNING id`,
        [banned, reason, req.auth!.id]
      );

      if (banned) {
        await query(
          `UPDATE sessions SET revoked_at = now()
            WHERE revoked_at IS NULL AND user_id IN (
              SELECT id FROM users WHERE deleted_at IS NULL AND id <> $1
              ${includeAdmins ? "" : "AND role <> 'admin'"}
            )`,
          [req.auth!.id]
        );
      }

      const count = updated.rowCount ?? updated.rows.length;
      await audit(req.auth!.id, banned ? "user.ban_all" : "user.unban_all", "user", "*", { count, reason, includeAdmins }, requestIp(req));
      res.json({ banned, updated: count });
    }, "admin-users-bulk-ban")
  );

  /** Soft-deletes an account: removes it from the site, revokes every session. */
  router.delete(
    "/users/:id",
    route(async (req, res) => {
      const target = await one<{ id: string; account_id: string; role: string }>(
        `SELECT id, account_id, role FROM users WHERE id::text = $1 AND deleted_at IS NULL`,
        [req.params.id]
      );
      if (!target) {
        res.status(404).json({ error: "User not found" });
        return;
      }
      if (target.id === req.auth!.id) {
        res.status(400).json({ error: "You cannot delete your own account here" });
        return;
      }
      if (target.role === "admin") {
        const admins = await one<{ count: number }>(
          `SELECT count(*)::int AS count FROM users WHERE role = 'admin' AND banned = false AND deleted_at IS NULL`
        );
        if ((admins?.count ?? 0) <= 1) {
          res.status(400).json({ error: "At least one active administrator is required" });
          return;
        }
      }

      const tombstone = `deleted+${target.id}@nexium.invalid`;
      const username = `deleted_${target.id.replace(/-/g, "").slice(0, 10)}`;
      const passwordHash = await hashPassword(randomUUID());

      await withTransaction(async (client) => {
        await client.query(
          `UPDATE users SET
             deleted_at = now(), banned = true, ban_reason = 'Account deleted by an administrator',
             email = $2, username = $3, display_name = 'Deleted player',
             password_hash = $4, avatar_url = NULL, updated_at = now()
           WHERE id = $1`,
          [target.id, tombstone, username, passwordHash]
        );
        await client.query(
          `UPDATE sessions SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL`,
          [target.id]
        );
        await client.query(
          `UPDATE game_documents SET
             data = jsonb_set(jsonb_set(data, '{banned}', 'true'::jsonb, true), '{email}', to_jsonb($2::text), true),
             updated_at = now()
           WHERE collection = 'Users' AND id = $1`,
          [target.account_id, tombstone]
        );
      });

      await audit(req.auth!.id, "user.delete", "user", target.id, { username }, requestIp(req));
      res.json({ ok: true, deleted: target.id });
    }, "admin-user-delete")
  );

  /** The grant catalogue is cached in memory for an hour to be gentle on the API. */
  router.get(
    "/cosmetics",
    route(async (req, res) => {
      const items = await cosmeticsCatalog(req.query.refresh === "true");
      const search = typeof req.query.search === "string" ? req.query.search.trim().toLowerCase() : "";
      const type = typeof req.query.type === "string" ? req.query.type : "";
      const limit = Math.min(200, Math.max(1, Number(req.query.limit) || 60));
      const offset = Math.max(0, Number(req.query.offset) || 0);

      const filtered = items.filter((item) => {
        if (type && item.type !== type) return false;
        if (!search) return true;
        return (
          item.name.toLowerCase().includes(search) ||
          item.templateId.toLowerCase().includes(search) ||
          item.typeLabel.toLowerCase().includes(search)
        );
      });

      res.json({
        total: filtered.length,
        catalogSize: items.length,
        types: [...new Set(items.map((item) => item.type))].sort(),
        items: filtered.slice(offset, offset + limit),
      });
    }, "admin-cosmetics")
  );

  router.post(
    "/users/:id/cosmetics",
    route(async (req, res) => {
      const target = await one<{ id: string; account_id: string; username: string }>(
        `SELECT id, account_id, username FROM users WHERE id::text = $1 AND deleted_at IS NULL`,
        [req.params.id]
      );
      if (!target) {
        res.status(404).json({ error: "User not found" });
        return;
      }

      const wantsAll = req.body.all === true;
      const requested = Array.isArray(req.body.templateIds) ? req.body.templateIds.map(String) : [];
      let templateIds = requested;
      if (wantsAll) {
        const catalog = await cosmeticsCatalog();
        const allowedTypes = Array.isArray(req.body.types) && req.body.types.length
          ? new Set(req.body.types.map(String))
          : null;
        templateIds = catalog
          .filter((item) => !allowedTypes || allowedTypes.has(item.type))
          .map((item) => item.templateId);
      }
      if (!templateIds.length) {
        res.status(400).json({ error: "Choose at least one cosmetic" });
        return;
      }

      const result = await grantCosmetics(target.account_id, templateIds);
      await audit(
        req.auth!.id,
        "user.cosmetics",
        "user",
        target.id,
        { all: wantsAll, requested: templateIds.length, granted: result.granted, skipped: result.skipped },
        requestIp(req)
      );
      res.json({ user: target.username, requested: templateIds.length, ...result });
    }, "admin-user-cosmetics")
  );

  router.get(
    "/news",
    route(async (_req, res) => {
      const rows = await query(
        `SELECT id, slug, title, excerpt, body_md, cover_image, category, is_published, published_at, created_at
           FROM news_posts ORDER BY published_at DESC`
      );
      res.json({ posts: rows.rows });
    }, "admin-news")
  );

  router.post(
    "/news",
    route(async (req, res) => {
      const title = asString(req.body.title, "title", 160);
      const slug = (optionalString(req.body.slug, "slug", 160) || title)
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-+|-+$/g, "")
        .slice(0, 80);
      const excerpt = optionalString(req.body.excerpt, "excerpt", 400) || "";
      const body = optionalString(req.body.body_md, "body", 40000) || "";
      const category = optionalString(req.body.category, "category", 32) || "news";
      const published = req.body.isPublished !== false;
      const coverImage = optionalString(req.body.coverImage, "coverImage", 500) || null;

      const row = await one(
        `INSERT INTO news_posts (slug, title, excerpt, body_md, cover_image, category, author_id, is_published, published_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8, now()) RETURNING *`,
        [slug, title, excerpt, body, coverImage, category, req.auth!.id, published]
      );
      await audit(req.auth!.id, "news.create", "news", (row as any).id, { title }, requestIp(req));
      res.status(201).json({ post: row });
    }, "admin-news-create")
  );

  router.patch(
    "/news/:id",
    route(async (req, res) => {
      const existing = await one(`SELECT id FROM news_posts WHERE id::text = $1`, [req.params.id]);
      if (!existing) {
        res.status(404).json({ error: "Post not found" });
        return;
      }

      const row = await one(
        `UPDATE news_posts SET
           title = COALESCE($2, title),
           excerpt = COALESCE($3, excerpt),
           body_md = COALESCE($4, body_md),
           category = COALESCE($5, category),
           cover_image = COALESCE($6, cover_image),
           is_published = COALESCE($7, is_published),
           updated_at = now()
         WHERE id = $1 RETURNING *`,
        [
          req.params.id,
          optionalString(req.body.title, "title", 160) ?? null,
          optionalString(req.body.excerpt, "excerpt", 400) ?? null,
          optionalString(req.body.body_md, "body", 40000) ?? null,
          optionalString(req.body.category, "category", 32) ?? null,
          optionalString(req.body.coverImage, "coverImage", 500) ?? null,
          typeof req.body.isPublished === "boolean" ? req.body.isPublished : null,
        ]
      );
      await audit(req.auth!.id, "news.update", "news", req.params.id, {}, requestIp(req));
      res.json({ post: row });
    }, "admin-news-update")
  );

  router.delete(
    "/news/:id",
    route(async (req, res) => {
      await query(`DELETE FROM news_posts WHERE id::text = $1`, [req.params.id]);
      await audit(req.auth!.id, "news.delete", "news", req.params.id, {}, requestIp(req));
      res.json({ ok: true });
    }, "admin-news-delete")
  );

  router.get(
    "/arena",
    route(async (_req, res) => {
      const season = await getActiveSeason();
      const matches = await query(
        `SELECT m.id, u.username, m.placement, m.eliminations, m.points_delta, m.points_after,
                m.division_after, m.created_at, m.metadata
           FROM arena_matches m JOIN users u ON u.id = m.user_id
          ORDER BY m.created_at DESC LIMIT 50`
      );
      res.json({ season, recentMatches: matches.rows });
    }, "admin-arena")
  );

  router.patch(
    "/arena/rules",
    route(async (req, res) => {
      const season = await getActiveSeason();
      if (!season) {
        res.status(404).json({ error: "No active season" });
        return;
      }
      const rules = req.body.rules as ArenaRules;
      validateRules(rules);
      const updated = await one(
        `UPDATE arena_seasons SET rules = $2::jsonb WHERE id = $1 RETURNING id, slug, name, rules`,
        [season.id, JSON.stringify(rules)]
      );
      await audit(req.auth!.id, "arena.rules", "season", season.id, {}, requestIp(req));
      res.json({ season: updated });
    }, "admin-arena-rules")
  );

  router.post(
    "/arena/rotate",
    route(async (req, res) => {
      const slug = asString(req.body.slug, "slug", 60)
        .toLowerCase()
        .replace(/[^a-z0-9-]/g, "-");
      const name = asString(req.body.name, "name", 80);
      const season = await rotateSeason({ slug, name });
      await audit(req.auth!.id, "arena.rotate", "season", season.id, { slug, name }, requestIp(req));
      res.status(201).json({ season });
    }, "admin-arena-rotate")
  );

  router.get(
    "/errors",
    route(async (req, res) => {
      const { limit, offset } = pagination(req);
      const status = typeof req.query.status === "string" ? req.query.status : "";
      const rows = await query(
        `SELECT e.*, u.username FROM error_reports e LEFT JOIN users u ON u.id = e.user_id
          WHERE ($1 = '' OR e.status = $1) ORDER BY e.created_at DESC LIMIT $2 OFFSET $3`,
        [status, limit, offset]
      );
      res.json({ reports: rows.rows });
    }, "admin-errors")
  );

  router.patch(
    "/errors/:id",
    route(async (req, res) => {
      const status = String(req.body.status || "");
      if (!["open", "triaged", "fixed", "ignored"].includes(status)) {
        throw new ValidationError("Invalid status");
      }
      const row = await one(
        `UPDATE error_reports SET status = $2 WHERE id::text = $1 RETURNING id, status`,
        [req.params.id, status]
      );
      if (!row) {
        res.status(404).json({ error: "Report not found" });
        return;
      }
      await audit(req.auth!.id, "error.triage", "error_report", req.params.id, { status }, requestIp(req));
      res.json({ report: row });
    }, "admin-error-update")
  );

  router.get(
    "/releases",
    route(async (_req, res) => {
      const rows = await query(`SELECT * FROM launcher_releases ORDER BY published_at DESC`);
      res.json({ releases: rows.rows });
    }, "admin-releases")
  );

  router.post(
    "/releases",
    route(async (req, res) => {
      const version = asString(req.body.version, "version", 32);
      const channel = ["stable", "beta"].includes(String(req.body.channel)) ? String(req.body.channel) : "stable";
      const downloadUrl = asString(req.body.downloadUrl, "downloadUrl", 500);
      const sha256 = asString(req.body.sha256, "sha256", 64);
      const notes = optionalString(req.body.notes, "notes", 8000) || "";
      const sizeBytes = Math.max(0, Number(req.body.sizeBytes || 0));

      if (!/^https:\/\//i.test(downloadUrl)) throw new ValidationError("downloadUrl must be https");
      if (!/^[a-f0-9]{64}$/i.test(sha256)) throw new ValidationError("sha256 must be 64 hex characters");

      const created = await one(
        `INSERT INTO launcher_releases (channel, version, notes, download_url, sha256, size_bytes, is_current)
         VALUES ($1,$2,$3,$4,$5,$6,false) RETURNING *`,
        [channel, version, notes, downloadUrl, sha256.toLowerCase(), sizeBytes]
      );

      if (req.body.publish === true) {
        await query(`UPDATE launcher_releases SET is_current = false WHERE channel = $1`, [channel]);
        await query(`UPDATE launcher_releases SET is_current = true WHERE id = $1`, [(created as any).id]);
      }

      await audit(req.auth!.id, "release.create", "launcher_release", (created as any).id, { version, channel }, requestIp(req));
      res.status(201).json({ release: created });
    }, "admin-release-create")
  );

  router.post(
    "/releases/:id/publish",
    route(async (req, res) => {
      const release = await one<{ id: string; channel: string; download_url: string; sha256: string }>(
        `SELECT id, channel, download_url, sha256 FROM launcher_releases WHERE id::text = $1`,
        [req.params.id]
      );
      if (!release) {
        res.status(404).json({ error: "Release not found" });
        return;
      }
      if (!release.download_url || !release.sha256) {
        res.status(400).json({ error: "Set a download URL and SHA-256 before publishing" });
        return;
      }

      await query(`UPDATE launcher_releases SET is_current = false WHERE channel = $1`, [release.channel]);
      await query(`UPDATE launcher_releases SET is_current = true WHERE id = $1`, [release.id]);
      await audit(req.auth!.id, "release.publish", "launcher_release", release.id, {}, requestIp(req));
      res.json({ ok: true });
    }, "admin-release-publish")
  );

  router.get(
    "/audit",
    route(async (req, res) => {
      const { limit, offset } = pagination(req);
      const rows = await query(
        `SELECT a.*, u.username AS actor FROM audit_log a LEFT JOIN users u ON u.id = a.actor_id
          ORDER BY a.created_at DESC LIMIT $1 OFFSET $2`,
        [limit, offset]
      );
      res.json({ entries: rows.rows });
    }, "admin-audit")
  );

  router.patch(
    "/settings/:key",
    route(async (req, res) => {
      const value = req.body.value;
      if (!value || typeof value !== "object") throw new ValidationError("value must be an object");
      const row = await one(
        `INSERT INTO platform_settings (key, value) VALUES ($1, $2::jsonb)
         ON CONFLICT (key) DO UPDATE SET value = $2::jsonb, updated_at = now()
         RETURNING key, value`,
        [req.params.key, JSON.stringify(value)]
      );
      await audit(req.auth!.id, "settings.update", "setting", req.params.key, value, requestIp(req));
      res.json({ setting: row });
    }, "admin-settings")
  );

  return router;
}
