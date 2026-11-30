import crypto from "node:crypto";
import { Router } from "express";
import jwt from "jsonwebtoken";
import { DateTime } from "luxon";
import { one, query } from "../../db/pool";
import {
  clearRefreshCookie,
  generateRefreshToken,
  hashPassword,
  parseCookies,
  rateLimit,
  requestIp,
  requireAuth,
  setRefreshCookie,
  sha256,
  signAccessToken,
  verifyPassword,
  AuthUser,
} from "../security";
import { createAccount, updatePassword } from "../accountService";
import { discordAvatarUrl, discordConfig, exchangeDiscordCode, publicDiscordConfig } from "../discord";
import {
  assertEmail,
  assertPassword,
  assertUsername,
  asString,
  handleError,
  optionalString,
  ValidationError,
} from "../validate";

interface UserRow {
  id: string;
  account_id: string;
  email: string;
  username: string;
  display_name: string | null;
  role: "player" | "moderator" | "admin";
  banned: boolean;
  ban_reason: string | null;
  bio: string;
  country: string | null;
  avatar_url: string | null;
  created_at: Date;
  last_login_at: Date | null;
  password_hash: string;
  discord_id: string | null;
  discord_linked_at: Date | null;
  password_set: boolean;
}

function toAuthUser(row: UserRow): AuthUser {
  return {
    id: row.id,
    accountId: row.account_id,
    email: row.email,
    username: row.username,
    displayName: row.display_name || row.username,
    role: row.role,
    banned: row.banned,
  };
}

function publicUser(row: UserRow) {
  return {
    id: row.id,
    accountId: row.account_id,
    email: row.email,
    username: row.username,
    displayName: row.display_name || row.username,
    role: row.role,
    banned: row.banned,
    banReason: row.ban_reason,
    bio: row.bio,
    country: row.country,
    avatarUrl: row.avatar_url,
    createdAt: row.created_at,
    lastLoginAt: row.last_login_at,
    discordLinked: Boolean(row.discord_id),
    discordId: row.discord_id,
    passwordSet: row.password_set !== false,
  };
}

async function createSession(
  userId: string,
  req: Parameters<typeof requestIp>[0],
  remember: boolean
): Promise<{ accessToken: string; refreshToken: string; expiresAt: Date }> {
  const user = await one<UserRow>(`SELECT * FROM users WHERE id = $1`, [userId]);
  if (!user) throw new Error("User disappeared while creating session");

  const days = remember ? 30 : 7;
  const expiresAt = DateTime.utc().plus({ days }).toJSDate();
  const { token, hash } = generateRefreshToken();

  await query(
    `INSERT INTO sessions (user_id, refresh_hash, user_agent, ip, device_name, expires_at)
     VALUES ($1,$2,$3,$4,$5,$6)`,
    [
      userId,
      hash,
      String(req.headers["user-agent"] || "").slice(0, 500),
      requestIp(req),
      String(req.headers["x-ogfn-device"] || "").slice(0, 100),
      expiresAt,
    ]
  );

  return { accessToken: signAccessToken(toAuthUser(user)), refreshToken: token, expiresAt };
}

function wantsLauncher(req: { headers: Record<string, any>; body?: any }): boolean {
  return (
    String(req.headers["x-ogfn-client"] || "").toLowerCase() === "launcher" ||
    (req.body && req.body.client === "launcher")
  );
}

/** Browser clients receive the refresh token in JSON, never a cross-site cookie. */
function wantsWeb(req: { body?: any }): boolean {
  return String(req.body?.client || "").toLowerCase() === "web";
}

async function uniqueUsername(candidate: string): Promise<string> {
  const cleaned = String(candidate || "")
    .replace(/[^A-Za-z0-9_.]/g, "")
    .slice(0, 12);
  const base = cleaned.length >= 3 ? cleaned : `Player${crypto.randomInt(1000, 9999)}`;

  for (let attempt = 0; attempt < 60; attempt += 1) {
    const name = attempt === 0 ? base : `${base.slice(0, 12)}${attempt}`;
    const taken = await one(`SELECT 1 FROM users WHERE lower(username) = lower($1)`, [name]);
    if (!taken) return name;
  }
  throw new Error("Could not allocate a username for this Discord account");
}

/** Keeps the game's Users document aligned with the platform account. */
async function syncDiscordDocument(userId: string, accountId: string, discordId: string, email: string) {
  await query(
    `UPDATE game_documents
        SET data = jsonb_set(jsonb_set(data, '{discordId}', to_jsonb($3::text), true),
                             '{email}', to_jsonb($4::text), true),
            updated_at = now()
      WHERE collection = 'Users' AND id = $2`,
    [userId, accountId, discordId, email]
  );
}

export default function authRoutes(): Router {
  const router = Router();

  router.post(
    "/register",
    rateLimit({ windowMs: 60 * 60 * 1000, max: 10 }),
    async (req, res) => {
      try {
        const site = await one<{ value: any }>(
          `SELECT value FROM platform_settings WHERE key = 'site'`
        );
        if (site?.value?.registrationOpen === false) {
          res.status(403).json({ error: "Registration is currently closed" });
          return;
        }

        const email = assertEmail(req.body.email);
        const username = assertUsername(req.body.username);
        const password = assertPassword(req.body.password);
        const remember = req.body.remember !== false;

        if (await one(`SELECT 1 FROM users WHERE lower(email) = lower($1)`, [email])) {
          res.status(409).json({ error: "That email is already registered" });
          return;
        }
        if (await one(`SELECT 1 FROM users WHERE lower(username) = lower($1)`, [username])) {
          res.status(409).json({ error: "That username is taken" });
          return;
        }

        const passwordHash = await hashPassword(password);
        const created = await createAccount({ email, username, passwordHash });
        await query(`UPDATE users SET last_login_at = now() WHERE id = $1`, [created.id]);

        const session = await createSession(created.id, req, remember);
        const user = await one<UserRow>(`SELECT * FROM users WHERE id = $1`, [created.id]);

        const tokenClient = wantsLauncher(req) || wantsWeb(req);
        if (!tokenClient) {
          setRefreshCookie(res, session.refreshToken, remember ? 30 * 864e5 : 7 * 864e5);
        }

        res.status(201).json({
          accessToken: session.accessToken,
          refreshToken: tokenClient ? session.refreshToken : undefined,
          expiresAt: session.expiresAt,
          user: user ? publicUser(user) : null,
        });
      } catch (error) {
        if ((error as any)?.code === "23505") {
          res.status(409).json({ error: "That email or username is already registered" });
          return;
        }
        handleError(res, error, "register");
      }
    }
  );

  router.post(
    "/login",
    rateLimit({ windowMs: 15 * 60 * 1000, max: 20 }),
    async (req, res) => {
      try {
        const identifier = asString(req.body.email || req.body.username, "email", 254);
        const password = typeof req.body.password === "string" ? req.body.password : "";
        const remember = req.body.remember === true;

        const user = await one<UserRow>(
          `SELECT * FROM users WHERE lower(email) = lower($1) OR lower(username) = lower($1)`,
          [identifier]
        );

        // Always run a comparison to keep timing uniform for unknown accounts.
        const hash = user?.password_hash ?? "$2a$12$invalidinvalidinvalidinvalidinvalidinvalidinvalidinvalidinvalid";
        const valid = await verifyPassword(password, hash);

        if (!user || !valid) {
          res.status(401).json({ error: "Incorrect email/username or password" });
          return;
        }
        if (user.banned) {
          res.status(403).json({ error: user.ban_reason || "This account is banned" });
          return;
        }

        await query(`UPDATE users SET last_login_at = now() WHERE id = $1`, [user.id]);
        const session = await createSession(user.id, req, remember);
        const tokenClient = wantsLauncher(req) || wantsWeb(req);

        if (!tokenClient) {
          setRefreshCookie(res, session.refreshToken, remember ? 30 * 864e5 : 7 * 864e5);
        }

        res.json({
          accessToken: session.accessToken,
          refreshToken: tokenClient ? session.refreshToken : undefined,
          expiresAt: session.expiresAt,
          user: publicUser(user),
        });
      } catch (error) {
        handleError(res, error, "login");
      }
    }
  );

  /** Public capabilities for the launcher's Discord button (never the secret). */
  router.get("/discord/config", (_req, res) => {
    res.setHeader("Cache-Control", "private, no-store");
    res.json(publicDiscordConfig());
  });

  /**
   * Official Discord authorization-code exchange (PKCE). New Discord users get
   * an account automatically; a verified Discord email links to an existing
   * account with the same address instead of creating a duplicate.
   */
  router.post("/discord/exchange", rateLimit({ windowMs: 15 * 60 * 1000, max: 20 }), async (req, res) => {
    try {
      if (!discordConfig().enabled) {
        res.status(503).json({
          error:
            "Discord sign-in is not configured. Set DISCORD_CLIENT_ID (and optionally DISCORD_CLIENT_SECRET) for the backend.",
          code: "discord_not_configured",
        });
        return;
      }

      const profile = await exchangeDiscordCode({
        code: String(req.body.code || ""),
        codeVerifier: String(req.body.codeVerifier || ""),
        redirectUri: String(req.body.redirectUri || ""),
      });

      if (!profile.email || !profile.verified) {
        res.status(403).json({
          error: "Discord must share a verified email address before it can sign in here.",
          code: "discord_email_unverified",
        });
        return;
      }

      const remember = req.body.remember === true;
      let user = await one<UserRow>(`SELECT * FROM users WHERE discord_id = $1`, [profile.id]);
      let created = false;

      if (!user) {
        user = await one<UserRow>(`SELECT * FROM users WHERE lower(email) = lower($1)`, [profile.email]);
        if (user) {
          if (user.discord_id && user.discord_id !== profile.id) {
            res.status(409).json({ error: "That email is linked to a different Discord account" });
            return;
          }
          await query(
            `UPDATE users SET discord_id = $2, discord_linked_at = now(), updated_at = now() WHERE id = $1`,
            [user.id, profile.id]
          );
          await syncDiscordDocument(user.id, user.account_id, profile.id, user.email);
          user = await one<UserRow>(`SELECT * FROM users WHERE id = $1`, [user.id]);
        } else {
          const username = await uniqueUsername(profile.globalName || profile.username);
          const passwordHash = await hashPassword(crypto.randomBytes(32).toString("hex"));
          const account = await createAccount({
            email: profile.email,
            username,
            passwordHash,
            displayName: profile.globalName || profile.username,
            discordId: profile.id,
            passwordSet: false,
          });
          user = await one<UserRow>(`SELECT * FROM users WHERE id = $1`, [account.id]);
          created = true;
        }
      }

      if (!user) throw new Error("Discord account could not be resolved");

      // Keep the profile picture current on every sign-in, for every account.
      const avatarUrl = discordAvatarUrl(profile);
      if (avatarUrl && user.avatar_url !== avatarUrl) {
        await query(`UPDATE users SET avatar_url = $2, updated_at = now() WHERE id = $1`, [user.id, avatarUrl]);
        user.avatar_url = avatarUrl;
      }

      // The owner and their friends are configured by Discord id, so the first
      // sign-in on a fresh database already has a working administrator.
      const adminIds = String(process.env.DISCORD_ADMIN_IDS || process.env.DISCORD_OWNER_ID || "")
        .split(",")
        .map((id) => id.trim())
        .filter(Boolean);
      if (adminIds.includes(profile.id) && user.role !== "admin") {
        await query(`UPDATE users SET role = 'admin', updated_at = now() WHERE id = $1`, [user.id]);
        user.role = "admin";
      }

      if (user.banned) {
        res.status(403).json({ error: user.ban_reason || "This account is banned" });
        return;
      }

      await query(`UPDATE users SET last_login_at = now() WHERE id = $1`, [user.id]);
      const session = await createSession(user.id, req, remember);
      const tokenClient = wantsLauncher(req) || wantsWeb(req);
      if (!tokenClient) setRefreshCookie(res, session.refreshToken, remember ? 30 * 864e5 : 7 * 864e5);

      res.status(created ? 201 : 200).json({
        accessToken: session.accessToken,
        refreshToken: tokenClient ? session.refreshToken : undefined,
        expiresAt: session.expiresAt,
        user: publicUser(user),
        created,
        linked: true,
      });
    } catch (error) {
      const code = (error as any)?.code;
      if (code === "23505") {
        res.status(409).json({ error: "That Discord account is already linked" });
        return;
      }
      handleError(res, error, "discord-exchange");
    }
  });

  /** Links Discord to the signed-in account (rather than signing in as it). */
  router.post("/discord/link", requireAuth, rateLimit({ windowMs: 15 * 60 * 1000, max: 20 }), async (req, res) => {
    try {
      if (!discordConfig().enabled) {
        res.status(503).json({ error: "Discord sign-in is not configured", code: "discord_not_configured" });
        return;
      }
      const profile = await exchangeDiscordCode({
        code: String(req.body.code || ""),
        codeVerifier: String(req.body.codeVerifier || ""),
        redirectUri: String(req.body.redirectUri || ""),
      });

      if (!profile.email || !profile.verified) {
        res.status(403).json({ error: "Discord must share a verified email address" });
        return;
      }

      const owner = await one<{ id: string; username: string }>(
        `SELECT id, username FROM users WHERE discord_id = $1`,
        [profile.id]
      );
      if (owner && owner.id !== req.auth!.id) {
        res.status(409).json({ error: "That Discord account is already linked to another player" });
        return;
      }

      await query(
        `UPDATE users SET discord_id = $2, discord_linked_at = now(), updated_at = now() WHERE id = $1`,
        [req.auth!.id, profile.id]
      );
      await syncDiscordDocument(req.auth!.id, req.auth!.accountId, profile.id, profile.email);
      const linkedAvatar = discordAvatarUrl(profile);
      if (linkedAvatar) {
        await query(`UPDATE users SET avatar_url = $2, updated_at = now() WHERE id = $1`, [req.auth!.id, linkedAvatar]);
      }

      const user = await one<UserRow>(`SELECT * FROM users WHERE id = $1`, [req.auth!.id]);
      res.json({ user: user ? publicUser(user) : null, linked: true });
    } catch (error) {
      if ((error as any)?.code === "23505") {
        res.status(409).json({ error: "That Discord account is already linked" });
        return;
      }
      handleError(res, error, "discord-link");
    }
  });

  router.delete("/discord/link", requireAuth, async (req, res) => {
    try {
      const user = await one<UserRow>(`SELECT * FROM users WHERE id = $1`, [req.auth!.id]);
      if (!user) {
        res.status(404).json({ error: "Account not found" });
        return;
      }
      if (user.password_set === false) {
        res.status(409).json({
          error: "Set a launcher password before unlinking Discord, otherwise you could lose access.",
        });
        return;
      }

      await query(`UPDATE users SET discord_id = NULL, discord_linked_at = NULL, updated_at = now() WHERE id = $1`, [
        user.id,
      ]);
      await query(
        `UPDATE game_documents
            SET data = jsonb_set(data, '{discordId}', '""'::jsonb, true), updated_at = now()
          WHERE collection = 'Users' AND id = $1`,
        [user.account_id]
      );

      const next = await one<UserRow>(`SELECT * FROM users WHERE id = $1`, [user.id]);
      res.json({ user: next ? publicUser(next) : null, linked: false });
    } catch (error) {
      handleError(res, error, "discord-unlink");
    }
  });

  /**
   * Honest recovery information. This project ships no mail provider, so a
   * local install cannot send reset links; the launcher explains the actual
   * options instead of pretending an email was sent.
   */
  router.get("/recovery", (_req, res) => {
    const local = process.env.OGFN_LOCAL_MODE === "true";
    res.setHeader("Cache-Control", "private, no-store");
    res.json({
      emailDelivery: false,
      localMode: local,
      message:
        "No email provider is configured, so password reset emails cannot be sent. Sign-in still works with your password or Discord.",
      options: [
        "If you are signed in, change your password under Settings → Account.",
        "If you linked Discord, sign in with Discord instead.",
        local
          ? "Local mode has no email delivery, so there is no self-service reset link. Create a new local account, or have the person who administers this PC reset it with direct database access."
          : "Ask the server operator to reset the account.",
      ],
    });
  });

  router.post("/refresh", rateLimit({ windowMs: 15 * 60 * 1000, max: 60 }), async (req, res) => {
    try {
      const cookies = parseCookies(req);
      const token = req.body?.refreshToken || cookies.ogfn_refresh;
      if (!token) {
        res.status(401).json({ error: "No refresh token" });
        return;
      }

      const hash = sha256(String(token));
      const session = await one<{ id: string; user_id: string; expires_at: Date; revoked_at: Date | null }>(
        `SELECT id, user_id, expires_at, revoked_at FROM sessions WHERE refresh_hash = $1`,
        [hash]
      );

      if (!session || session.revoked_at || new Date(session.expires_at) < new Date()) {
        res.status(401).json({ error: "Refresh token is no longer valid" });
        return;
      }

      const user = await one<UserRow>(`SELECT * FROM users WHERE id = $1`, [session.user_id]);
      if (!user || user.banned) {
        res.status(403).json({ error: "This account cannot sign in" });
        return;
      }

      // Rotate the refresh token on every use.
      const next = generateRefreshToken();
      const days = Math.max(
        1,
        Math.round((new Date(session.expires_at).getTime() - Date.now()) / 864e5)
      );
      await query(
        `UPDATE sessions SET refresh_hash = $2, last_seen_at = now(), expires_at = $3 WHERE id = $1`,
        [session.id, next.hash, DateTime.utc().plus({ days }).toJSDate()]
      );

      const tokenClient = wantsLauncher(req) || wantsWeb(req);
      if (!tokenClient) setRefreshCookie(res, next.token, days * 864e5);

      res.json({
        accessToken: signAccessToken(toAuthUser(user)),
        refreshToken: tokenClient ? next.token : undefined,
        expiresAt: DateTime.utc().plus({ days }).toJSDate(),
        user: publicUser(user),
      });
    } catch (error) {
      handleError(res, error, "refresh");
    }
  });

  router.post("/logout", requireAuth, async (req, res) => {
    try {
      const cookies = parseCookies(req);
      const token = req.body?.refreshToken || cookies.ogfn_refresh;
      if (token) {
        await query(`UPDATE sessions SET revoked_at = now() WHERE refresh_hash = $1`, [sha256(String(token))]);
      }
      clearRefreshCookie(res);
      res.json({ ok: true });
    } catch (error) {
      handleError(res, error, "logout");
    }
  });

  router.get("/me", requireAuth, async (req, res) => {
    try {
      const user = await one<UserRow>(`SELECT * FROM users WHERE id = $1`, [req.auth!.id]);
      if (!user) {
        res.status(404).json({ error: "Account not found" });
        return;
      }
      const settings = await one(`SELECT theme, language, notifications, launcher FROM user_settings WHERE user_id = $1`, [
        user.id,
      ]);
      res.setHeader("Cache-Control", "private, no-store");
      res.json({ user: publicUser(user), settings: settings ?? null });
    } catch (error) {
      handleError(res, error, "me");
    }
  });

  router.patch("/account", requireAuth, async (req, res) => {
    try {
      const displayName = optionalString(req.body.displayName, "displayName", 32);
      const bio = optionalString(req.body.bio, "bio", 500);
      const country = optionalString(req.body.country, "country", 64);
      const email = req.body.email ? assertEmail(req.body.email) : undefined;

      if (email) {
        const conflict = await one(`SELECT 1 FROM users WHERE lower(email) = lower($1) AND id <> $2`, [
          email,
          req.auth!.id,
        ]);
        if (conflict) {
          res.status(409).json({ error: "That email is already registered" });
          return;
        }
      }

      await query(
        `UPDATE users SET
           display_name = COALESCE($2, display_name),
           bio = COALESCE($3, bio),
           country = COALESCE($4, country),
           email = COALESCE($5, email),
           updated_at = now()
         WHERE id = $1`,
        [req.auth!.id, displayName ?? null, bio ?? null, country ?? null, email ?? null]
      );

      if (email) {
        await query(
          `UPDATE game_documents SET data = jsonb_set(data, '{email}', to_jsonb($2::text), true), updated_at = now()
           WHERE collection = 'Users' AND id = $1`,
          [req.auth!.id, email]
        );
      }

      const user = await one<UserRow>(`SELECT * FROM users WHERE id = $1`, [req.auth!.id]);
      res.json({ user: user ? publicUser(user) : null });
    } catch (error) {
      if ((error as any)?.code === "23505") {
        res.status(409).json({ error: "That value is already in use" });
        return;
      }
      handleError(res, error, "update-account");
    }
  });

  router.post("/account/password", requireAuth, async (req, res) => {
    try {
      const current = typeof req.body.currentPassword === "string" ? req.body.currentPassword : "";
      const next = assertPassword(req.body.newPassword);
      const user = await one<UserRow>(`SELECT * FROM users WHERE id = $1`, [req.auth!.id]);
      if (!user) {
        res.status(404).json({ error: "Account not found" });
        return;
      }
      // Discord-created accounts have no password yet; allow setting one.
      const mustMatch = user.password_set !== false;
      if (mustMatch && !(await verifyPassword(current, user.password_hash))) {
        res.status(403).json({ error: "Current password is incorrect" });
        return;
      }

      await updatePassword(user.id, user.account_id, next);
      // A password change invalidates every existing refresh token.
      await query(`UPDATE sessions SET revoked_at = now() WHERE user_id = $1`, [user.id]);
      clearRefreshCookie(res);
      res.json({ ok: true, message: "Password changed. Sign in again." });
    } catch (error) {
      handleError(res, error, "change-password");
    }
  });

  router.get("/account/sessions", requireAuth, async (req, res) => {
    try {
      const rows = await query(
        `SELECT id, user_agent, ip, device_name, created_at, last_seen_at, expires_at
           FROM sessions WHERE user_id = $1 AND revoked_at IS NULL AND expires_at > now()
          ORDER BY last_seen_at DESC`,
        [req.auth!.id]
      );
      res.setHeader("Cache-Control", "private, no-store");
      res.json({ sessions: rows.rows });
    } catch (error) {
      handleError(res, error, "sessions");
    }
  });

  router.delete("/account/sessions", requireAuth, async (req, res) => {
    try {
      await query(`UPDATE sessions SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL`, [
        req.auth!.id,
      ]);
      clearRefreshCookie(res);
      res.json({ ok: true });
    } catch (error) {
      handleError(res, error, "revoke-sessions");
    }
  });

  router.patch("/account/settings", requireAuth, async (req, res) => {
    try {
      const theme = typeof req.body.theme === "string" ? req.body.theme.slice(0, 32) : undefined;
      const language = typeof req.body.language === "string" ? req.body.language.slice(0, 8) : undefined;
      const notifications =
        req.body.notifications && typeof req.body.notifications === "object"
          ? req.body.notifications
          : undefined;
      const launcher = req.body.launcher && typeof req.body.launcher === "object" ? req.body.launcher : undefined;

      await query(
        `INSERT INTO user_settings (user_id, theme, language, notifications, launcher)
         VALUES ($1, COALESCE($2,'ember'), COALESCE($3,'en'), COALESCE($4::jsonb,'{}'::jsonb), COALESCE($5::jsonb,'{}'::jsonb))
         ON CONFLICT (user_id) DO UPDATE SET
           theme = COALESCE($2, user_settings.theme),
           language = COALESCE($3, user_settings.language),
           notifications = COALESCE($4::jsonb, user_settings.notifications),
           launcher = COALESCE($5::jsonb, user_settings.launcher),
           updated_at = now()`,
        [
          req.auth!.id,
          theme ?? null,
          language ?? null,
          notifications ? JSON.stringify(notifications) : null,
          launcher ? JSON.stringify(launcher) : null,
        ]
      );

      const settings = await one(`SELECT theme, language, notifications, launcher FROM user_settings WHERE user_id = $1`, [
        req.auth!.id,
      ]);
      res.json({ settings });
    } catch (error) {
      handleError(res, error, "settings");
    }
  });

  return router;
}
