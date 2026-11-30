#!/usr/bin/env node
/*
 * Nexium dedicated game-server agent.
 *
 * Run one agent next to each real Fortnite server process. It waits until the
 * game port is actually accepting TCP connections, registers the server with
 * the central Nexium backend, and refreshes the heartbeat. The backend refuses
 * loopback/private addresses in production unless explicitly opted in, so a
 * healthy agent row always represents a reachable public server.
 *
 * Required:
 *   NEXIUM_BACKEND_URL   https://api.example.com (no trailing slash)
 *   GAME_SERVER_API_KEY  the same service key configured on the backend
 *   SERVER_KEY           stable unique id, e.g. nae-solo-01
 *   SERVER_ADDRESS       public IP or DNS name players can reach
 *   SERVER_PORT          game UDP/TCP port (default 7777)
 *   SERVER_REGION        NAE | NAW | NAC | EU
 *   SERVER_PLAYLIST      playlist_defaultsolo | playlist_defaultduo | ...
 *   SERVER_BUILD_ID      ++Fortnite+Release-12.50-CL-13137020-Windows
 *
 * Optional:
 *   SERVER_NAME          display name
 *   SERVER_CAPACITY      player slots for one match (default 100)
 *   SERVER_STATUS_FILE   JSON file the game server updates with {"players":N}
 *   SERVER_READY_HOST    address to poll for readiness (default 127.0.0.1)
 *   SERVER_READY_PORT    readiness port (default SERVER_PORT)
 *   SERVER_COMMAND       executable to launch, if the agent owns the process
 *   SERVER_ARGS          JSON array of arguments for SERVER_COMMAND
 *
 * This agent never invents a server or reports ready before the port accepts a
 * connection. If the process dies, the backend marks the row offline after its
 * 90-second heartbeat timeout and the agent attempts to restart it.
 */
const http = require("http");
const https = require("https");
const net = require("net");
const fs = require("fs");
const { spawn } = require("child_process");

const backend = String(process.env.NEXIUM_BACKEND_URL || "").replace(/\/+$/, "");
const serviceKey = process.env.GAME_SERVER_API_KEY || "";
const serverKey = process.env.SERVER_KEY || "";
const address = process.env.SERVER_ADDRESS || "";
const port = Number(process.env.SERVER_PORT || 7777);
const region = String(process.env.SERVER_REGION || "").toUpperCase();
const playlist = process.env.SERVER_PLAYLIST || "playlist_defaultsolo";
const buildId = process.env.SERVER_BUILD_ID || "++Fortnite+Release-12.50-CL-13137020-Windows";
const capacity = Number(process.env.SERVER_CAPACITY || 100);
const name = process.env.SERVER_NAME || serverKey;
const statusFile = process.env.SERVER_STATUS_FILE || "";
const readyHost = process.env.SERVER_READY_HOST || "127.0.0.1";
const readyPort = Number(process.env.SERVER_READY_PORT || port);
const command = process.env.SERVER_COMMAND || "";
let args = [];
try {
  args = process.env.SERVER_ARGS ? JSON.parse(process.env.SERVER_ARGS) : [];
} catch {
  console.error("[agent] SERVER_ARGS must be a JSON array");
  process.exit(1);
}

if (!backend || !serviceKey || !serverKey || !address || !["NAE", "NAW", "NAC", "EU"].includes(region)) {
  console.error("[agent] Missing NEXIUM_BACKEND_URL, GAME_SERVER_API_KEY, SERVER_KEY, SERVER_ADDRESS or a valid SERVER_REGION.");
  process.exit(1);
}
if (!Number.isInteger(port) || port < 1 || port > 65535) {
  console.error("[agent] SERVER_PORT is invalid.");
  process.exit(1);
}

let child = null;
let heartbeatTimer = null;
let stopped = false;

function request(method, path, body) {
  return new Promise((resolve, reject) => {
    const url = new URL(backend + path);
    const payload = body ? JSON.stringify(body) : null;
    const transport = url.protocol === "https:" ? https : http;
    const req = transport.request(
      {
        method,
        hostname: url.hostname,
        port: url.port || (url.protocol === "https:" ? 443 : 80),
        path: url.pathname + url.search,
        headers: {
          Accept: "application/json",
          "Content-Type": "application/json",
          "X-OGFN-Service-Key": serviceKey,
          ...(payload ? { "Content-Length": Buffer.byteLength(payload) } : {}),
        },
      },
      (res) => {
        let data = "";
        res.on("data", (chunk) => (data += chunk));
        res.on("end", () => {
          let parsed = null;
          try {
            parsed = data ? JSON.parse(data) : null;
          } catch {
            parsed = data;
          }
          if (res.statusCode >= 200 && res.statusCode < 300) resolve(parsed);
          else reject(new Error(`${method} ${path} -> HTTP ${res.statusCode}: ${typeof parsed === "string" ? parsed : JSON.stringify(parsed)}`));
        });
      }
    );
    req.on("error", reject);
    req.setTimeout(10_000, () => req.destroy(new Error("request timed out")));
    if (payload) req.write(payload);
    req.end();
  });
}

function portReady() {
  return new Promise((resolve) => {
    const socket = net.connect({ host: readyHost, port: readyPort });
    const done = (ok) => {
      socket.destroy();
      resolve(ok);
    };
    socket.once("connect", () => done(true));
    socket.once("error", () => done(false));
    socket.setTimeout(1500, () => done(false));
  });
}

function playersFromStatusFile() {
  if (!statusFile) return undefined;
  try {
    const parsed = JSON.parse(fs.readFileSync(statusFile, "utf8"));
    const players = Number(parsed.players);
    return Number.isInteger(players) && players >= 0 ? players : undefined;
  } catch {
    return undefined;
  }
}

async function waitForPort() {
  for (let attempt = 1; !stopped; attempt++) {
    if (await portReady()) return true;
    if (attempt === 1 || attempt % 10 === 0) {
      console.log(`[agent] waiting for ${readyHost}:${readyPort} (attempt ${attempt})`);
    }
    await new Promise((resolve) => setTimeout(resolve, 3000));
  }
  return false;
}

async function register() {
  const result = await request("POST", "/api/v1/game-servers/register", {
    serverKey,
    name,
    address,
    port,
    region,
    playlist,
    buildId,
    capacity,
    players: 0,
    state: "online",
  });
  console.log(`[agent] registered ${result.server.server_key} as ${region}/${playlist} ${address}:${port}`);
}

async function heartbeat() {
  const players = playersFromStatusFile();
  try {
    await request("POST", `/api/v1/game-servers/${encodeURIComponent(serverKey)}/heartbeat`, {
      ...(players === undefined ? {} : { players }),
      state: "online",
    });
  } catch (error) {
    console.error(`[agent] heartbeat failed: ${error.message}`);
  }
}

function startCommand() {
  if (!command) return;
  console.log(`[agent] starting ${command} ${args.join(" ")}`);
  child = spawn(command, args, { stdio: "inherit", windowsHide: false });
  child.on("exit", (code, signal) => {
    child = null;
    console.error(`[agent] server exited code=${code} signal=${signal}`);
    if (!stopped) {
      setTimeout(async () => {
        if (stopped) return;
        startCommand();
        if (await waitForPort()) await register().catch((error) => console.error(`[agent] re-register failed: ${error.message}`));
      }, 5000);
    }
  });
}

async function stop() {
  if (stopped) return;
  stopped = true;
  if (heartbeatTimer) clearInterval(heartbeatTimer);
  try {
    await request("DELETE", `/api/v1/game-servers/${encodeURIComponent(serverKey)}`);
  } catch {
    /* backend may already be down */
  }
  if (child) {
    child.kill();
    child = null;
  }
  console.log("[agent] stopped");
  process.exit(0);
}

process.on("SIGINT", stop);
process.on("SIGTERM", stop);

(async () => {
  startCommand();
  if (!(await waitForPort())) return;
  await register();
  heartbeatTimer = setInterval(heartbeat, 15_000);
  await heartbeat();
})().catch((error) => {
  console.error(`[agent] fatal: ${error.stack || error.message}`);
  process.exit(1);
});
