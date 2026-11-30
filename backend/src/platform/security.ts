import crypto from "node:crypto";
import { NextFunction, Request, Response } from "express";
import jwt from "jsonwebtoken";
import bcrypt from "bcryptjs";
import log from "../utils/log";

export const BCRYPT_ROUNDS = 12;

export interface AuthUser {
  id: string;
  accountId: string;
  username: string;
  email: string;
  role: "player" | "moderator" | "admin";
  banned: boolean;
  displayName: string;
}

export interface AccessPayload {
  sub: string;
  aid: string;
  un: string;
  role: string;
}

export function hashPassword(password: string): Promise<string> {
  return bcrypt.hash(password, BCRYPT_ROUNDS);
}

export function verifyPassword(password: string, hash: string): Promise<boolean> {
  return bcrypt.compare(password, hash);
}

export function platformSecret(): string {
  const secret = process.env.PLATFORM_JWT_SECRET;
  if (!secret) throw new Error("PLATFORM_JWT_SECRET is not set");
  return secret;
}

export function signAccessToken(user: AuthUser): string {
  const payload: AccessPayload = {
    sub: user.id,
    aid: user.accountId,
    un: user.username,
    role: user.role,
  };
  return jwt.sign(payload, platformSecret(), {
    expiresIn: (process.env.ACCESS_TOKEN_TTL || "20m") as jwt.SignOptions["expiresIn"],
    issuer: "ogfn",
    audience: "ogfn-platform",
  });
}

export function generateRefreshToken(): { token: string; hash: string } {
  const token = crypto.randomBytes(48).toString("base64url");
  return { token, hash: sha256(token) };
}

export function sha256(value: string): string {
  return crypto.createHash("sha256").update(value).digest("hex");
}

export function requestIp(req: Request): string {
  return (req.headers["x-forwarded-for"] as string)?.split(",")[0].trim() || req.ip || "";
}

export function parseCookies(req: Request): Record<string, string> {
  const header = req.headers.cookie;
  if (!header) return {};
  return Object.fromEntries(
    header.split(";").map((part) => {
      const index = part.indexOf("=");
      return [
        decodeURIComponent(part.slice(0, index).trim()),
        decodeURIComponent(part.slice(index + 1).trim()),
      ];
    })
  );
}

export function setRefreshCookie(res: Response, token: string, maxAgeMs: number): void {
  const secure = process.env.COOKIE_SECURE !== "false";
  res.cookie("ogfn_refresh", token, {
    httpOnly: true,
    sameSite: "lax",
    secure,
    path: "/api/v1/auth",
    maxAge: maxAgeMs,
  });
}

export function clearRefreshCookie(res: Response): void {
  res.clearCookie("ogfn_refresh", { path: "/api/v1/auth" });
}

/** Simple fixed-window limiter; adequate for auth endpoints behind one VPS. */
const buckets = new Map<string, { count: number; resetAt: number }>();

export function rateLimit(options: {
  windowMs: number;
  max: number;
  key?: (req: Request) => string;
}) {
  return (req: Request, res: Response, next: NextFunction): void => {
    const key = `${req.path}:${options.key ? options.key(req) : requestIp(req)}`;
    const now = Date.now();
    const bucket = buckets.get(key);

    if (!bucket || bucket.resetAt <= now) {
      buckets.set(key, { count: 1, resetAt: now + options.windowMs });
      next();
      return;
    }

    bucket.count += 1;
    if (bucket.count > options.max) {
      res.setHeader("Retry-After", Math.ceil((bucket.resetAt - now) / 1000));
      res.status(429).json({ error: "Too many requests. Try again in a moment." });
      return;
    }

    next();
  };
}

// Periodic cleanup so the limiter map cannot grow without bound.
setInterval(() => {
  const now = Date.now();
  for (const [key, bucket] of buckets) {
    if (bucket.resetAt <= now) buckets.delete(key);
  }
}, 60_000).unref();

export function attachUser(payload: AccessPayload): AuthUser {
  return {
    id: payload.sub,
    accountId: payload.aid,
    username: payload.un,
    email: "",
    role: (payload.role as AuthUser["role"]) || "player",
    banned: false,
    displayName: payload.un,
  };
}

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      auth?: AuthUser;
    }
  }
}

/** Verifies the platform access token (Authorization: Bearer <jwt>). */
export function requireAuth(req: Request, res: Response, next: NextFunction): void {
  const header = req.headers.authorization;
  if (!header?.toLowerCase().startsWith("bearer ")) {
    res.status(401).json({ error: "Authentication required" });
    return;
  }

  try {
    const payload = jwt.verify(header.slice(7), platformSecret(), {
      issuer: "ogfn",
      audience: "ogfn-platform",
    }) as AccessPayload;

    req.auth = attachUser(payload);
    next();
  } catch (error) {
    if ((error as Error).name === "TokenExpiredError") {
      res.status(401).json({ error: "Access token expired", code: "token_expired" });
      return;
    }
    res.status(401).json({ error: "Invalid access token" });
  }
}

/** Optional auth: attaches the user when a valid token is present. */
export function optionalAuth(req: Request, _res: Response, next: NextFunction): void {
  const header = req.headers.authorization;
  if (header?.toLowerCase().startsWith("bearer ")) {
    try {
      const payload = jwt.verify(header.slice(7), platformSecret(), {
        issuer: "ogfn",
        audience: "ogfn-platform",
      }) as AccessPayload;
      req.auth = attachUser(payload);
    } catch {
      // ignore invalid tokens for public endpoints
    }
  }
  next();
}

export function requireRole(...roles: AuthUser["role"][]) {
  return (req: Request, res: Response, next: NextFunction): void => {
    if (!req.auth) {
      res.status(401).json({ error: "Authentication required" });
      return;
    }
    if (!roles.includes(req.auth.role)) {
      log.warn(`Denied ${req.method} ${req.path} to ${req.auth.username} (${req.auth.role})`, "Auth");
      res.status(403).json({ error: "Insufficient permissions" });
      return;
    }
    next();
  };
}
