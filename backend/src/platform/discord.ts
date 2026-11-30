import { URLSearchParams } from "node:url";
import { ClientError } from "./validate";

/**
 * Official Discord OAuth2 (authorization code + PKCE).
 *
 * The desktop launcher opens Discord in the user's browser with a loopback
 * redirect. No token or code is ever handled by the renderer, and the client
 * secret (when one is configured) stays in the backend process.
 */

export interface DiscordProfile {
  id: string;
  username: string;
  globalName: string | null;
  email: string | null;
  verified: boolean;
  /** Discord avatar hash, or null when the user has no custom avatar. */
  avatar: string | null;
}

/** Public CDN URL for a Discord profile picture. */
export function discordAvatarUrl(profile: { id: string; avatar: string | null }): string | null {
  if (!profile.avatar) return null;
  const ext = profile.avatar.startsWith("a_") ? "gif" : "png";
  return `https://cdn.discordapp.com/avatars/${profile.id}/${profile.avatar}.${ext}?size=128`;
}

export interface DiscordSettings {
  clientId: string;
  clientSecret: string;
  /** Launcher loopback callback (http://127.0.0.1:47823/callback). */
  redirectUri: string;
  /** Website callback, on the same Discord application. */
  webRedirectUri: string;
  enabled: boolean;
}

const DEFAULT_REDIRECT = "http://127.0.0.1:47823/callback";

export function discordConfig(): DiscordSettings {
  const clientId = String(process.env.DISCORD_CLIENT_ID || "").trim();
  const clientSecret = String(process.env.DISCORD_CLIENT_SECRET || "").trim();
  const redirectUri = String(process.env.DISCORD_REDIRECT_URI || DEFAULT_REDIRECT).trim();
  // Local launcher mode serves the local Vite site on 5173. Keeping this
  // fallback here makes the zero-config local stack work even when an older
  // launcher did not pass DISCORD_WEB_REDIRECT_URI to its backend.
  const localWebRedirect = process.env.OGFN_LOCAL_MODE === "true"
    ? "http://127.0.0.1:5173/auth/callback"
    : "";
  const webBase = String(
    process.env.DISCORD_WEB_REDIRECT_URI || process.env.PUBLIC_SITE_URL || localWebRedirect
  )
    .trim()
    .replace(/\/+$/, "");
  const webRedirectUri = webBase && !/\/auth\/callback$/.test(webBase)
    ? `${webBase}/auth/callback`
    : webBase;

  return {
    clientId,
    clientSecret,
    redirectUri,
    webRedirectUri,
    // Discord application (client) ids are snowflakes.
    enabled: /^\d{16,21}$/.test(clientId),
  };
}

export function publicDiscordConfig() {
  const config = discordConfig();
  return {
    enabled: config.enabled,
    clientId: config.enabled ? config.clientId : null,
    redirectUri: config.redirectUri,
    webRedirectUri: config.webRedirectUri || null,
    scopes: ["identify", "email"],
    // Desktop loopback clients use PKCE, so a client secret is optional.
    pkce: true,
    secretConfigured: Boolean(config.clientSecret),
  };
}

function allowedRedirects(): string[] {
  const config = discordConfig();
  return [config.redirectUri, config.webRedirectUri].filter(Boolean);
}

function assertRedirect(redirectUri: string): void {
  if (!allowedRedirects().includes(redirectUri)) {
    throw new ClientError("Discord redirect URI does not match a configured callback");
  }
}

async function discordRequest(
  pathname: string,
  init: { method: string; headers: Record<string, string>; body?: string }
): Promise<any> {
  let response: Response;
  try {
    response = await fetch(`https://discord.com/api/v10${pathname}`, {
      ...init,
      signal: AbortSignal.timeout(15_000),
    });
  } catch (error) {
    throw new ClientError(`Discord could not be reached: ${(error as Error).message}`, 502);
  }

  const text = await response.text();
  let payload: any = null;
  try {
    payload = text ? JSON.parse(text) : null;
  } catch {
    payload = null;
  }

  if (!response.ok) {
    const detail = payload?.error_description || payload?.message || payload?.error || `HTTP ${response.status}`;
    throw new ClientError(`Discord rejected the sign-in: ${detail}`);
  }
  return payload;
}

/**
 * Exchanges an authorization code for a Discord access token and returns the
 * profile. The access token is used once and discarded; it is never stored.
 */
export async function exchangeDiscordCode(input: {
  code: string;
  codeVerifier: string;
  redirectUri: string;
}): Promise<DiscordProfile> {
  const config = discordConfig();
  if (!config.enabled) throw new ClientError("Discord sign-in is not configured", 503);
  assertRedirect(input.redirectUri);

  const code = String(input.code || "").trim();
  const verifier = String(input.codeVerifier || "").trim();
  if (!/^[A-Za-z0-9._~-]{10,256}$/.test(code)) throw new ClientError("Discord authorization code is invalid");
  if (!/^[A-Za-z0-9._~-]{43,128}$/.test(verifier)) throw new ClientError("Discord PKCE verifier is invalid");

  const form = new URLSearchParams();
  form.set("client_id", config.clientId);
  if (config.clientSecret) form.set("client_secret", config.clientSecret);
  form.set("grant_type", "authorization_code");
  form.set("code", code);
  form.set("redirect_uri", input.redirectUri);
  form.set("code_verifier", verifier);

  const token = await discordRequest("/oauth2/token", {
    method: "POST",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
      Accept: "application/json",
    },
    body: form.toString(),
  });

  if (!token?.access_token) throw new ClientError("Discord did not return an access token", 502);

  const profile = await discordRequest("/users/@me", {
    method: "GET",
    headers: {
      Authorization: `Bearer ${token.access_token}`,
      Accept: "application/json",
    },
  });

  if (!profile?.id) throw new ClientError("Discord did not return an account id", 502);

  return {
    id: String(profile.id),
    username: String(profile.username || "discord"),
    globalName: profile.global_name ? String(profile.global_name) : null,
    email: profile.email ? String(profile.email).toLowerCase() : null,
    verified: Boolean(profile.verified),
    avatar: profile.avatar ? String(profile.avatar) : null,
  };
}
