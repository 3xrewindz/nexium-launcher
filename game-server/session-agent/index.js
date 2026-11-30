#!/usr/bin/env node
"use strict";

/**
 * OGFN session agent.
 *
 * Advertises a player-hosted Fortnite lobby to the platform so the website,
 * launcher and status page show what is actually online. It does not host the
 * match and it does not pretend the lobby is a dedicated server: the game runs
 * on the host PC (Syndicate listen host or another compatible host).
 *
 * Environment:
 *   OGFN_API_BASE        https://your-domain.example   (required)
 *   OGFN_EMAIL           account email                 (required unless OGFN_REFRESH_TOKEN)
 *   OGFN_PASSWORD        account password              (required unless OGFN_REFRESH_TOKEN)
 *   OGFN_REFRESH_TOKEN   reuse an existing launcher refresh token
 *   OGFN_SESSION_NAME    lobby name                    (default "<username>'s lobby")
 *   OGFN_PLAYLIST        playlist id                   (default playlist_defaultsolo)
 *   OGFN_REGION          NAE|NAW|EU|BR|ASIA|OCE|ME     (default NAE)
 *   OGFN_MAX_PLAYERS     1..100                        (default 4)
 *   OGFN_ADDRESS         public host/IP to display     (optional)
 *   OGFN_PORT            game UDP port                 (optional, default 7777)
 *   OGFN_HEARTBEAT_MS    heartbeat interval            (default 45000, min 15000)
 *   OGFN_ALLOW_INSECURE  "1" allows http for local tests only
 *
 * Usage: node index.js [--config config.json] [--dry-run]
 */

const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");

const DEFAULT_INTERVAL = 45000;
const MIN_INTERVAL = 15000;

function log(event, fields = {}) {
  process.stdout.write(`${JSON.stringify({ ts: new Date().toISOString(), event, ...fields })}\n`);
}

function readConfigFile(file) {
  if (!file) return {};
  const target = path.resolve(file);
  const raw = JSON.parse(fs.readFileSync(target, "utf8"));
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error("Config file must contain a JSON object");
  }
  return raw;
}

function parseArgs(argv) {
  const args = { config: null, dryRun: false };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--config") args.config = argv[++index];
    else if (arg === "--dry-run") args.dryRun = true;
    else if (arg === "--help" || arg === "-h") args.help = true;
    else if (arg.startsWith("--config=")) args.config = arg.slice("--config=".length);
    else throw new Error(`Unknown argument: ${arg}`);
  }
  return args;
}

function loadConfig(argv) {
  const args = parseArgs(argv);
  if (args.help) {
    process.stdout.write(
      "node index.js [--config file.json] [--dry-run]\nSee README.md for the environment variables.\n"
    );
    process.exit(0);
  }

  const file = readConfigFile(args.config);
  const get = (key, envKey) => (process.env[envKey] !== undefined ? process.env[envKey] : file[key]);

  const apiBaseRaw = String(get("apiBase", "OGFN_API_BASE") || "").trim().replace(/\/+$/, "");
  if (!apiBaseRaw) throw new Error("OGFN_API_BASE is required");
  const apiBase = new URL(apiBaseRaw);
  const local = ["127.0.0.1", "localhost", "::1"].includes(apiBase.hostname);
  if (apiBase.protocol !== "https:" && !(local && process.env.OGFN_ALLOW_INSECURE === "1")) {
    throw new Error("OGFN_API_BASE must use https:// (set OGFN_ALLOW_INSECURE=1 only for localhost tests)");
  }

  const email = get("email", "OGFN_EMAIL");
  const password = get("password", "OGFN_PASSWORD");
  const refreshToken = get("refreshToken", "OGFN_REFRESH_TOKEN");
  if (!refreshToken && (!email || !password)) {
    throw new Error("Provide OGFN_EMAIL and OGFN_PASSWORD, or OGFN_REFRESH_TOKEN");
  }

  const playlist = String(get("playlist", "OGFN_PLAYLIST") || "playlist_defaultsolo");
  const allowedPlaylists = [
    "playlist_defaultsolo",
    "playlist_defaultduo",
    "playlist_defaultsquad",
    "playlist_showdownalt_solo",
    "playlist_showdownalt_duo",
    "playlist_showdownalt_squad",
  ];
  if (!allowedPlaylists.includes(playlist)) throw new Error(`Unsupported playlist: ${playlist}`);

  const region = String(get("region", "OGFN_REGION") || "NAE").toUpperCase();
  const allowedRegions = ["NAE", "NAW", "EU", "BR", "ASIA", "OCE", "ME"];
  if (!allowedRegions.includes(region)) throw new Error(`Unsupported region: ${region}`);

  const maxPlayers = Math.min(100, Math.max(1, Number(get("maxPlayers", "OGFN_MAX_PLAYERS") || 4)));
  const interval = Math.max(
    MIN_INTERVAL,
    Number(get("heartbeatMs", "OGFN_HEARTBEAT_MS") || DEFAULT_INTERVAL)
  );

  return {
    apiBase: apiBase.toString().replace(/\/+$/, ""),
    email: email ? String(email) : null,
    password: password ? String(password) : null,
    refreshToken: refreshToken ? String(refreshToken) : null,
    sessionName: get("sessionName", "OGFN_SESSION_NAME") || null,
    playlist,
    region,
    maxPlayers,
    address: get("address", "OGFN_ADDRESS") || null,
    port: Number(get("port", "OGFN_PORT") || 7777),
    heartbeatMs: interval,
    dryRun: args.dryRun,
  };
}

class ApiError extends Error {
  constructor(message, status) {
    super(message);
    this.status = status;
  }
}

class PlatformClient {
  constructor(base) {
    this.base = base;
    this.accessToken = null;
    this.refreshToken = null;
    this.username = null;
  }

  async request(route, { method = "GET", body, auth = true } = {}) {
    const headers = {
      Accept: "application/json",
      "X-OGFN-Client": "launcher",
      "X-OGFN-Device": "session-agent",
    };
    if (body !== undefined) headers["Content-Type"] = "application/json";
    if (auth && this.accessToken) headers.Authorization = `Bearer ${this.accessToken}`;

    const response = await fetch(`${this.base}${route}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(20000),
    });
    const text = await response.text();
    let payload = null;
    try {
      payload = text ? JSON.parse(text) : null;
    } catch {
      payload = { error: text.slice(0, 200) };
    }
    if (!response.ok) {
      throw new ApiError(payload?.error || `HTTP ${response.status}`, response.status);
    }
    return payload;
  }

  async login(config) {
    if (config.refreshToken) {
      this.refreshToken = config.refreshToken;
      const data = await this.request("/api/v1/auth/refresh", {
        method: "POST",
        auth: false,
        body: { refreshToken: this.refreshToken },
      });
      this.accessToken = data.accessToken;
      this.refreshToken = data.refreshToken || this.refreshToken;
      this.username = data.user.username;
      return data.user;
    }

    const data = await this.request("/api/v1/auth/login", {
      method: "POST",
      auth: false,
      body: { email: config.email, password: config.password, remember: true },
    });
    this.accessToken = data.accessToken;
    this.refreshToken = data.refreshToken || null;
    this.username = data.user.username;
    return data.user;
  }

  async refresh() {
    if (!this.refreshToken) throw new Error("Session expired and no refresh token is available");
    const data = await this.request("/api/v1/auth/refresh", {
      method: "POST",
      auth: false,
      body: { refreshToken: this.refreshToken },
    });
    this.accessToken = data.accessToken;
    this.refreshToken = data.refreshToken || this.refreshToken;
    this.username = data.user.username;
  }

  async authed(route, options) {
    try {
      return await this.request(route, options);
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) {
        await this.refresh();
        return this.request(route, options);
      }
      throw error;
    }
  }
}

async function main() {
  const config = loadConfig(process.argv.slice(2));
  const client = new PlatformClient(config.apiBase);

  const body = (name) => ({
    sessionKey: config.sessionKey,
    name,
    mode: "listen",
    playlist: config.playlist,
    region: config.region,
    players: 1,
    maxPlayers: config.maxPlayers,
    address: config.address,
    port: config.port,
    state: "online",
  });

  config.sessionKey = crypto.randomUUID();

  if (config.dryRun) {
    log("dry-run", {
      apiBase: config.apiBase,
      playlist: config.playlist,
      region: config.region,
      maxPlayers: config.maxPlayers,
      address: config.address,
      port: config.port,
    });
    return;
  }

  const user = await client.login(config);
  const name = config.sessionName || `${user.username}'s lobby`;
  log("signed-in", { username: user.username, accountId: user.accountId });

  let stopped = false;
  let interval = null;
  let registered = false;

  const register = async () => {
    await client.authed("/api/v1/launcher/sessions", {
      method: "POST",
      body: body(name),
    });
    registered = true;
    log("session-online", {
      name,
      playlist: config.playlist,
      region: config.region,
      maxPlayers: config.maxPlayers,
      heartbeatMs: config.heartbeatMs,
    });
  };

  const beat = async () => {
    if (stopped) return;
    try {
      await register();
    } catch (error) {
      log("heartbeat-failed", { message: error.message, status: error.status || null });
    }
  };

  const shutdown = async (signal) => {
    if (stopped) return;
    stopped = true;
    if (interval) clearInterval(interval);
    log("shutting-down", { signal });
    if (registered) {
      try {
        await client.request(`/api/v1/launcher/sessions/${encodeURIComponent(config.sessionKey)}`, {
          method: "DELETE",
        });
        log("session-closed");
      } catch (error) {
        log("session-close-failed", { message: error.message });
      }
    }
    process.exit(0);
  };

  process.on("SIGINT", () => void shutdown("SIGINT"));
  process.on("SIGTERM", () => void shutdown("SIGTERM"));
  process.on("uncaughtException", (error) => {
    log("fatal", { message: error.message, stack: error.stack });
    void shutdown("uncaughtException");
  });

  await register();
  interval = setInterval(() => void beat(), config.heartbeatMs);
  log("agent-ready", { intervalMs: config.heartbeatMs });
}

main().catch((error) => {
  log("startup-failed", { message: error.message });
  process.exit(1);
});
