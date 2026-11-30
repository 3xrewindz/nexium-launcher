import path from "node:path";

function bool(name: string, fallback = false): boolean {
  const value = process.env[name];
  if (value === undefined) return fallback;
  return value === "true" || value === "1";
}

/** Public origin players reach (website + API). No trailing slash. */
export function publicBaseUrl(): string {
  return (process.env.PUBLIC_BASE_URL || "").replace(/\/+$/, "");
}

export function isProduction(): boolean {
  return process.env.NODE_ENV === "production";
}

export function corsOrigins(): string[] {
  const raw = process.env.CORS_ORIGINS || "";
  return raw
    .split(",")
    .map((origin) => origin.trim().replace(/\/+$/, ""))
    .filter(Boolean);
}

export function logDirectory(): string {
  return process.env.LOG_DIR || path.resolve(process.cwd(), "logs");
}

/**
 * Refuses to boot a production deployment with missing or placeholder secrets.
 * Local development only warns.
 */
export function assertSecrets(): void {
  const problems: string[] = [];
  const clientSecret = process.env.CLIENT_SECRET || "";
  const platformSecret = process.env.PLATFORM_JWT_SECRET || "";

  if (!process.env.DATABASE_URL) problems.push("DATABASE_URL is not set");
  if (clientSecret.length < 32) problems.push("CLIENT_SECRET must be at least 32 characters");
  if (platformSecret.length < 32) problems.push("PLATFORM_JWT_SECRET must be at least 32 characters");
  if (clientSecret && clientSecret === platformSecret) {
    problems.push("CLIENT_SECRET and PLATFORM_JWT_SECRET must be different");
  }
  if (["changeme", "secret", "password", "1a2b3c4d"].includes(platformSecret.toLowerCase())) {
    problems.push("PLATFORM_JWT_SECRET is a documented placeholder value");
  }
  if (!publicBaseUrl()) problems.push("PUBLIC_BASE_URL is not set");

  if (problems.length === 0) return;

  if (isProduction()) {
    throw new Error(`Refusing to start in production:\n- ${problems.join("\n- ")}`);
  }

  // eslint-disable-next-line no-console
  console.warn(`[config] development warnings:\n- ${problems.join("\n- ")}`);
}

export const config = {
  port: Number(process.env.PORT || 5555) || 5555,
  host: process.env.HOST || "0.0.0.0",
  xmppPort: Number(process.env.XMPP_PORT || 5433),
  matchmakerPort: Number(process.env.MATCHMAKER_PORT || 5135),
  xmppEnabled: bool("isXmppEnabled", true),
  publicXmppUrl: process.env.PUBLIC_XMPP_URL || "",
  publicMatchmakerUrl: process.env.PUBLIC_MATCHMAKER_URL || "",
  accessTokenTtl: process.env.ACCESS_TOKEN_TTL || "20m",
  refreshTokenTtlDays: Number(process.env.REFRESH_TOKEN_TTL_DAYS || 30),
  trustProxy: bool("TRUST_PROXY", true),
  gameBuild: {
    version: process.env.GAME_BUILD_VERSION || "12.50",
    cl: process.env.GAME_BUILD_CL || "13137020",
  },
};
