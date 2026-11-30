"use strict";

/**
 * Nexium integration for the desktop launcher.
 *
 * The launcher supplies the window and UI. This module supplies the parts this
 * project actually runs locally:
 *   - the existing PostgreSQL + Express backend (same accounts as before),
 *   - email/password registration and login,
 *   - the bundled in-process redirect DLL (no hosts file, no CA, no admin),
 *   - the 10.40/CL-9380822 exchange-code launch arguments.
 */

const fs = require("node:fs");
const path = require("node:path");
const http = require("node:http");
const https = require("node:https");
const net = require("node:net");
const crypto = require("node:crypto");
const { spawn } = require("node:child_process");

const { createTokenStore } = require("./token-store");
const {
  LocalServiceManager,
  resolveRedirectRuntime,
  DEFAULT_PORTS,
} = require("./local-services");
const {
  validateInstallation,
  autoDetect,
  EXPECTED,
} = require("./build-detect");
const { isFortniteGameRunning } = require("./process-utils");

const HOST = "127.0.0.1";
const DEFAULT_PLATFORM_API = "https://nexiumfn.vercel.app";
const DEFAULT_GAME_API = "http://155.103.86.56:5555";
const BUILD_ARGS = [
  "-game",
  "-epicapp=Fortnite",
  "-epicenv=Prod",
  "-epiclocale=en-us",
  "-epicportal",
  "-nobe",
  "-fromfl=eac",
  "-fltoken=h1cdhchd10150221h130eB56",
  "-skippatchcheck",
  "-USEALLAVAILABLECORES",
  "-nosplash",
];

function createOgrnCore({ app, ipcMain, dialog, safeStorage, shell, getWindow, getConfig, saveConfig, logger }) {
  const log = logger || ((message) => console.log(`[Nexium] ${message}`));
  adoptLegacySession();
  const tokens = createTokenStore({ dir: app.getPath("userData"), safeStorage });
  let stack = null;
  let stackPromise = null;
  let accessToken = null;
  let refreshToken = null;
  let user = null;
  // "remote" means the current access token came from the game backend.
  // "platform" means only the website session is available because the game
  // backend is unreachable; account and locker calls can still use it.
  let sessionMode = "remote";
  let gameProcess = null;
  let gamePid = null;
  let gameStartedAt = null;
  let hostProcess = null;
  let hostPid = null;

  function clusterExists(root) {
    return Boolean(root) && fs.existsSync(path.join(root, "pgdata", "PG_VERSION"));
  }

  function secretsExist(dir) {
    return Boolean(dir) && fs.existsSync(path.join(dir, "local-secrets.json"));
  }

  function clusterLooksStopped(root) {
    try {
      const pid = Number(fs.readFileSync(path.join(root, "pgdata", "postmaster.pid"), "utf8").split(/\r?\n/)[0]);
      if (!Number.isFinite(pid) || !pid) return true;
      process.kill(pid, 0);
      return false;
    } catch {
      return true;
    }
  }

  /**
   * Nexium keeps its data under its own folders, but a player upgrading from a
   * pre-rename build must keep the same accounts. The old cluster and its
   * per-install secrets are copied forward once, without touching the originals.
   */
  function userDataRoots() {
    const roaming = process.env.APPDATA || app.getPath("appData");
    const local = process.env.LOCALAPPDATA || app.getPath("appData");
    const desired = {
      secretsDir: path.join(app.getPath("userData"), "local-stack-config"),
      dataRoot: path.join(local, "Nexium", "session", "local-stack"),
    };

    if (clusterExists(desired.dataRoot) && secretsExist(desired.secretsDir)) return desired;

    const legacyRoots = [
      {
        dataRoot: path.join(local, "Velocity", "session", "local-stack"),
        secretsDir: path.join(roaming, "velocity-ogfn", "local-stack-config"),
      },
      {
        dataRoot: path.join(local, "Velocity", "session", "local-stack"),
        secretsDir: path.join(roaming, "Velocity", "local-stack-config"),
      },
      {
        dataRoot: path.join(local, "Velocity", "session", "local-stack"),
        secretsDir: path.join(roaming, "velocity-app", "local-stack-config"),
      },
      {
        dataRoot: path.join(local, "OGFN Launcher", "session", "local-stack"),
        secretsDir: path.join(roaming, "ogfn-launcher"),
      },
    ];

    const source = legacyRoots.find((entry) => clusterExists(entry.dataRoot) && secretsExist(entry.secretsDir));
    if (!source) return desired;

    // Copying a live PostgreSQL cluster is unsafe. If a previous launcher still
    // owns it, keep using it in place until that process is closed.
    if (!clusterLooksStopped(source.dataRoot)) {
      log("an existing local database is running; reusing it in place");
      return source;
    }

    try {
      fs.mkdirSync(path.dirname(desired.dataRoot), { recursive: true });
      if (!clusterExists(desired.dataRoot)) {
        fs.cpSync(source.dataRoot, desired.dataRoot, { recursive: true, force: false, errorOnExist: false });
      }
      if (!clusterExists(desired.dataRoot)) throw new Error("the database copy did not complete");
      fs.mkdirSync(desired.secretsDir, { recursive: true });
      for (const name of fs.readdirSync(source.secretsDir)) {
        const from = path.join(source.secretsDir, name);
        const to = path.join(desired.secretsDir, name);
        if (fs.statSync(from).isFile() && !fs.existsSync(to)) fs.copyFileSync(from, to);
      }
      log("migrated the existing accounts and secrets into the Nexium data folders");
      return { ...desired, migrated: true };
    } catch (error) {
      log(`could not migrate the previous local database (${error.message}); using it in place`);
      return source;
    }
  }

  function adoptLegacySession() {
    const target = path.join(app.getPath("userData"), "session.bin");
    if (fs.existsSync(target)) return;
    const appData = process.env.APPDATA || app.getPath("appData");
    for (const folder of ["velocity-ogfn", "Velocity", "velocity-app"]) {
      const candidate = path.join(appData, folder, "session.bin");
      if (!fs.existsSync(candidate)) continue;
      try {
        fs.mkdirSync(path.dirname(target), { recursive: true });
        fs.copyFileSync(candidate, target);
      } catch {
        /* a saved session is a convenience; sign-in still works */
      }
      return;
    }
  }

  function normalizeBase(value) {
    const raw = String(value || "").trim();
    if (!raw) return "";
    const withScheme = /^https?:\/\//i.test(raw) ? raw : `http://${raw}`;
    return withScheme.replace(/\/+$/, "");
  }

  function platformBase() {
    const cfg = getConfig();
    return normalizeBase(
      process.env.NEXIUM_PLATFORM_API || cfg.platformApiBase || DEFAULT_PLATFORM_API
    );
  }

  /** The persistent VPS game backend, which shares Neon with the website. */
  function remoteGameBase() {
    const cfg = getConfig();
    const configured =
      process.env.NEXIUM_GAME_API ||
      cfg.gameApiBase ||
      (cfg.serverMode === "join" ? cfg.backendHost : "");
    // A packaged player install never falls back to the embedded loopback
    // stack, even if an old config file was saved without a backend host.
    if (!configured && app.isPackaged) {
      return normalizeBase(process.env.NEXIUM_GAME_API || DEFAULT_GAME_API);
    }
    return normalizeBase(configured);
  }

  function apiBase() {
    return remoteGameBase() || `http://${HOST}:${stack?.ports?.backend || DEFAULT_PORTS.backend}`;
  }

  function gameRedirectTarget() {
    const target = new URL(apiBase());
    return {
      host: target.hostname,
      port: Number(target.port || (target.protocol === "https:" ? 443 : 80)),
    };
  }

  function jsonRequest(url, { method = "GET", body, token, timeout = 20000 } = {}) {
    return new Promise((resolve, reject) => {
      const target = new URL(url);
      const lib = target.protocol === "https:" ? https : http;
      const payload = body === undefined ? null : Buffer.from(JSON.stringify(body));
      const req = lib.request(
        {
          protocol: target.protocol,
          hostname: target.hostname,
          port: target.port || (target.protocol === "https:" ? 443 : 80),
          path: `${target.pathname}${target.search}`,
          method,
          headers: {
            Accept: "application/json",
            "X-OGFN-Client": "launcher",
            ...(payload ? { "Content-Type": "application/json", "Content-Length": payload.length } : {}),
            ...(token ? { Authorization: `Bearer ${token}` } : {}),
          },
          timeout,
        },
        (res) => {
          const chunks = [];
          res.on("data", (chunk) => chunks.push(chunk));
          res.on("end", () => {
            const text = Buffer.concat(chunks).toString("utf8");
            let parsed = null;
            try {
              parsed = text ? JSON.parse(text) : null;
            } catch {
              parsed = null;
            }
            if (res.statusCode >= 200 && res.statusCode < 300) {
              resolve(parsed);
              return;
            }
            const reason =
              parsed?.error || parsed?.errorMessage || parsed?.message || `HTTP ${res.statusCode}`;
            const error = new Error(reason);
            error.status = res.statusCode;
            error.code = parsed?.code;
            reject(error);
          });
        }
      );
      req.on("timeout", () =>
        req.destroy(new Error(`The Nexium service at ${target.host} did not answer in time.`))
      );
      req.on("error", reject);
      if (payload) req.write(payload);
      req.end();
    });
  }

  function request(pathname, options = {}) {
    return jsonRequest(`${apiBase()}${pathname}`, options);
  }

  function platformRequest(pathname, options = {}) {
    return jsonRequest(`${platformBase()}${pathname}`, { timeout: 30000, ...options });
  }

  function sessionRequest(pathname, options = {}) {
    return sessionMode === "platform"
      ? platformRequest(pathname, options)
      : request(pathname, options);
  }

  function applySession(data, persist = true) {
    accessToken = data.accessToken || null;
    refreshToken = data.refreshToken || refreshToken || null;
    user = data.user || null;
    if (persist && refreshToken) tokens.save(refreshToken);
    return user;
  }

  let refreshPromise = null;

  /**
   * Refresh tokens rotate on every use. Startup has several callers (the UI
   * bootstrap and the service supervisor), so concurrent calls must share one
   * request; otherwise the first rotation succeeds and the rest look like a
   * revoked token and wipe the saved session.
   */
  function refresh(persist = true) {
    if (!refreshPromise) {
      refreshPromise = refreshInternal(persist).finally(() => {
        refreshPromise = null;
      });
    }
    return refreshPromise;
  }

  async function refreshInternal(persist) {
    const saved = refreshToken || tokens.load();
    if (!saved) throw new Error("No saved session");
    // The VPS and website share the same Neon session row, so either can rotate
    // the token. Prefer the game backend, but fall back to the website when the
    // VPS is down so a valid account is never turned into a login error.
    const order = sessionMode === "platform" ? ["platform", "remote"] : ["remote", "platform"];
    let authError = null;
    let networkError = null;
    for (const base of order) {
      try {
        const data =
          base === "platform"
            ? await platformRequest("/api/v1/auth/refresh", {
                method: "POST",
                body: { refreshToken: saved },
              })
            : await request("/api/v1/auth/refresh", {
                method: "POST",
                body: { refreshToken: saved },
                timeout: 6000,
              });
        sessionMode = base;
        return applySession(data, persist);
      } catch (error) {
        if (error.status === 401 || error.status === 403) authError = error;
        else networkError = error;
      }
    }
    accessToken = null;
    // Only clear a saved session when both services explicitly rejected it.
    // A network outage must leave the token in place for the next attempt.
    if (!networkError && authError) {
      refreshToken = null;
      user = null;
      tokens.clear();
    }
    throw networkError || authError;
  }

  /** Gets a game-backend access token even if the current token came from the website. */
  async function refreshRemote(persist = true) {
    if (refreshPromise) await refreshPromise.catch(() => undefined);
    const saved = refreshToken || tokens.load();
    if (!saved) throw new Error("Sign in before launching Fortnite.");
    const data = await request("/api/v1/auth/refresh", {
      method: "POST",
      body: { refreshToken: saved },
      timeout: 8000,
    });
    sessionMode = "remote";
    return applySession(data, persist);
  }

  async function authed(pathname, options = {}) {
    if (!accessToken) await refresh();
    try {
      return await sessionRequest(pathname, { ...options, token: accessToken });
    } catch (error) {
      if (error.status !== 401) throw error;
      await refresh();
      return sessionRequest(pathname, { ...options, token: accessToken });
    }
  }

  async function remoteAuthed(pathname, options = {}) {
    if (sessionMode !== "remote" || !accessToken) await refreshRemote();
    try {
      return await request(pathname, { ...options, token: accessToken });
    } catch (error) {
      if (error.status !== 401) throw error;
      await refreshRemote();
      return request(pathname, { ...options, token: accessToken });
    }
  }

  function snapshot() {
    const local = stack ? stack.snapshot() : null;
    return {
      ready: Boolean(local?.ready),
      state: local?.state || "stopped",
      error: local?.error || null,
      services: local?.services || null,
      ports: local?.ports || { ...DEFAULT_PORTS },
      paths: local?.paths || null,
      apiBase: apiBase(),
      sessionMode,
      user,
      gameRunning: Boolean(gameProcess) || Boolean(gamePid),
      gameStartedAt,
    };
  }

  function createRemoteHandle(base) {
    const target = new URL(base);
    const defaultPort = target.protocol === "https:" ? 443 : 80;
    const backendPort = Number(target.port || defaultPort);
    let ready = false;
    let error = null;
    const ports = { backend: backendPort, postgres: 0, xmpp: 0, matchmaker: 0 };
    const service = (state, detail) => ({ state, label: "Nexium game services", detail, port: backendPort });
    return {
      remote: true,
      remoteBase: base,
      ports,
      logsDir: path.join(app.getPath("userData"), "logs"),
      overallState() {
        return ready ? "ready" : error ? "error" : "starting";
      },
      snapshot() {
        return {
          ready,
          state: ready ? "ready" : error ? "error" : "starting",
          error,
          remote: true,
          apiBase: base,
          ports,
          paths: null,
          services: {
            backend: service(ready ? "ready" : error ? "error" : "starting", error || "Connected to the Nexium VPS"),
            postgres: { state: "remote", label: "Neon PostgreSQL", detail: "Managed by the Nexium game services", port: 0 },
            xmpp: { state: "remote", label: "XMPP", detail: "Served by the Nexium VPS", port: 0 },
            matchmaker: { state: "remote", label: "Matchmaker", detail: "Served by the Nexium VPS", port: 0 },
          },
        };
      },
      async start() {
        try {
          const health = await jsonRequest(`${base}/api/v1/health`, { timeout: 8000 });
          if (!health?.ok) throw new Error("The Nexium game backend reported that it is not healthy.");
          ready = true;
          error = null;
        } catch (cause) {
          ready = false;
          error = `Nexium game services are unreachable at ${base}: ${cause.message}`;
          throw new Error(error);
        }
        return this.snapshot();
      },
      async stop() {},
      logs() {
        return {
          backend: `Remote Nexium VPS backend: ${base}`,
          postgres: "Remote Neon PostgreSQL; no local database is started.",
          xmpp: "Remote XMPP service.",
          matchmaker: "Remote matchmaker service.",
        };
      },
    };
  }

  async function ensureStack() {
    const remote = remoteGameBase();
    if (remote) {
      if (!stack || !stack.remote || stack.remoteBase !== remote) stack = createRemoteHandle(remote);
      if (stack.overallState() === "ready") return stack.snapshot();
      if (!stackPromise) {
        stackPromise = stack.start().finally(() => {
          stackPromise = null;
        });
      }
      return stackPromise;
    }
    if (!stack) {
      const roots = userDataRoots();
      stack = new LocalServiceManager({
        userDataDir: roots.secretsDir,
        dataRoot: roots.dataRoot,
        resourcesDir: process.resourcesPath,
        projectRoot: path.resolve(__dirname, ".."),
        isPackaged: app.isPackaged,
        legacyMigrated: Boolean(roots.migrated),
        shopWebhookUrl: getConfig().shopWebhookUrl || "",
        discord: {
          clientId: getConfig().discordAuthClientId || "",
          redirectUri: `${platformBase()}/auth/callback`,
          webRedirectUri: `${platformBase()}/auth/callback`,
        },
        nodePath: process.execPath,
        electronNode: true,
        safeStorage,
        logger: log,
        onStatus: (status) => {
          getWindow()?.webContents?.send("ogfn:services", status);
        },
      });
    }
    if (stack.overallState() === "ready") return stack.snapshot();
    if (!stackPromise) {
      stackPromise = stack.start().finally(() => {
        stackPromise = null;
      });
    }
    return stackPromise;
  }

  async function start() {
    const result = await ensureStack();
    if (result.ready) {
      try {
        await refresh();
      } catch {
        // First run: no saved session yet.
      }
    }
    getWindow()?.webContents?.send("ogfn:services", result);
    return result;
  }

  async function stop() {
    stopGame();
    if (stack) {
      try {
        await stack.stop();
      } catch (error) {
        log(`stop failed: ${error.message}`);
      }
    }
  }

  function sanitizeExtraArgs(value) {
    return String(value || "")
      .split(/\s+/)
      .filter(Boolean)
      .filter((arg) => !/^(-AUTH_|-epic|epic|–HTTP=|-HTTP=|-noeac)/i.test(arg));
  }

  async function register(payload = {}) {
    await ensureStack();
    const data = await request("/api/v1/auth/register", {
      method: "POST",
      body: {
        email: String(payload.email || "").trim(),
        username: String(payload.username || "").trim(),
        password: String(payload.password || ""),
        remember: payload.remember !== false,
      },
    });
    applySession(data, payload.remember !== false);
    return { user, status: snapshot() };
  }

  async function login(payload = {}) {
    await ensureStack();
    const data = await request("/api/v1/auth/login", {
      method: "POST",
      body: {
        email: String(payload.identifier || payload.email || "").trim(),
        password: String(payload.password || ""),
        remember: payload.remember !== false,
      },
    });
    applySession(data, payload.remember !== false);
    return { user, status: snapshot() };
  }

  // ---- Discord sign-in through the shared website callback ----
  async function discordStatus() {
    try {
      const config = await platformRequest("/api/v1/auth/discord/config");
      return { ok: true, ...config };
    } catch (error) {
      return { ok: false, enabled: false, reason: error.message };
    }
  }

  function wait(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  /**
   * The launcher never sees an OAuth code or website session. The website
   * callback exchanges the code with the server-held PKCE verifier, and the
   * launcher polls with an in-memory one-time secret. The resulting platform
   * refresh token is immediately exchanged on the VPS, which shares Neon with
   * the website, so the game account is the same account. No token is put in
   * a URL, command line or log.
   */
  async function discordSignIn() {
    const gameBase = remoteGameBase();
    if (!shell) throw new Error("This build cannot open a browser window.");

    const started = await platformRequest("/api/v1/auth/launcher/start", {
      method: "POST",
      body: {},
    });
    if (!started?.authorizeUrl || !started?.requestId || !started?.pollToken) {
      throw new Error("The Nexium website did not start Discord sign-in correctly.");
    }

    await shell.openExternal(started.authorizeUrl);
    const deadline = Date.now() + 10 * 60 * 1000;
    let handoff = null;
    while (Date.now() < deadline) {
      let state;
      try {
        state = await platformRequest("/api/v1/auth/launcher/status", {
          method: "POST",
          body: { requestId: started.requestId, pollToken: started.pollToken },
        });
      } catch (error) {
        if (error.status === 404) throw new Error("The Discord sign-in request was not found. Start again.");
        throw error;
      }
      if (state?.status === "complete") {
        handoff = state;
        break;
      }
      if (state?.status === "error" || state?.status === "expired") {
        throw new Error(state.error || "Discord sign-in did not complete. Start again.");
      }
      await wait(1500);
    }
    if (!handoff?.refreshToken) {
      throw new Error("Discord sign-in timed out. Start again from Nexium.");
    }

    // Exchange the website-issued session for a VPS session when the backend is
    // reachable. If it is not, keep the valid website session so the account
    // still signs in; Play will request a VPS token again when services return.
    if (gameBase) {
      try {
        const data = await request("/api/v1/auth/refresh", {
          method: "POST",
          body: { refreshToken: handoff.refreshToken },
          timeout: 8000,
        });
        sessionMode = "remote";
        const account = applySession(data, true);
        return { ok: true, user: account, created: Boolean(handoff.created) };
      } catch (error) {
        log(`game services did not accept the new session: ${error.message}`);
      }
    }
    sessionMode = "platform";
    const account = applySession(handoff, true);
    return {
      ok: true,
      user: account,
      created: Boolean(handoff.created),
      offline: true,
      reason: gameBase
        ? `Game services at ${gameBase} are offline. You can sign in, but Play needs them back online.`
        : "No game backend is configured. You can sign in, but Play needs one.",
    };
  }

  /** The account's owned cosmetics, read through the platform session. */
  async function ownedCosmetics() {
    const locker = await authed("/api/v1/launcher/locker");
    return Array.isArray(locker?.owned) ? locker.owned : [];
  }

  async function logout() {
    try {
      if (accessToken) await sessionRequest("/api/v1/auth/logout", { method: "POST", token: accessToken, body: {} });
    } catch {
      // local logout still clears the launcher session
    }
    accessToken = null;
    refreshToken = null;
    user = null;
    tokens.clear();
    return { ok: true };
  }

  function buildIdentity(result) {
    const text = `${result.root || ""} ${result.version || ""}`;
    return text.includes(EXPECTED.cl) || text.includes(EXPECTED.version);
  }

  function describeBuild(result) {
    return {
      ok: Boolean(result.valid),
      root: result.root,
      executable: result.executable,
      version: result.version,
      buildId: result.buildId,
      paks: result.paks,
      checks: result.checks,
      expected: EXPECTED,
    };
  }

  function saveBuild(result) {
    if (!result.valid || !result.executable) return;
    const cfg = getConfig();
    saveConfig({
      ...cfg,
      gamePath: result.executable,
      buildRoot: result.root,
      buildVersion: result.version || EXPECTED.version,
      buildId: result.buildId || EXPECTED.cl,
      selectedVersion: "local-c2s2-1250",
      versions: [
        ...(Array.isArray(cfg.versions) ? cfg.versions : []).filter((v) => v.id !== "local-c2s2-1250"),
        {
          id: "local-c2s2-1250",
          name: "Chapter 2 Season 2 12.50",
          build: EXPECTED.version,
          root: result.root,
          exePath: result.executable,
          verified: true,
          seasonId: "c2s2",
          seasonLabel: "Chapter 2 Season 2",
          chapter: 2,
        },
      ],
    });
  }

  function validateBuild(input) {
    const result = validateInstallation(input);
    if (result.valid && !buildIdentity(result)) {
      return {
        ...describeBuild(result),
        ok: false,
        reason: `This folder is not the supported build. Expected 12.50 / CL-${EXPECTED.cl}.`,
      };
    }
    return { ...describeBuild(result), reason: result.valid ? null : "Choose the folder containing FortniteGame and Engine." };
  }

  async function pickBuild() {
    const result = await dialog.showOpenDialog(getWindow(), {
      title: "Select your Fortnite build folder (contains FortniteGame)",
      properties: ["openDirectory"],
    });
    if (result.canceled || !result.filePaths[0]) return { ok: false, cancelled: true };
    const validation = validateBuild(result.filePaths[0]);
    if (validation.ok) saveBuild(validateInstallation(result.filePaths[0]));
    return validation;
  }

  function driveCandidates() {
    const found = [];
    const skip = /^(windows|\$recycle\.bin|system volume information|programdata|appdata|node_modules|fortnitegame|engine|content)$/i;
    for (const letter of "CDEFGHIJKLMNOPQRSTUVWXYZ") {
      const root = `${letter}:\\`;
      if (!fs.existsSync(root)) continue;
      const queue = [{ dir: root, depth: 0 }];
      let visited = 0;
      while (queue.length && visited < 2500) {
        const { dir, depth } = queue.shift();
        visited += 1;
        let entries = [];
        try {
          entries = fs.readdirSync(dir, { withFileTypes: true });
        } catch {
          continue;
        }
        for (const entry of entries) {
          if (skip.test(entry.name)) continue;
          const full = path.join(dir, entry.name);
          try {
            // Builds are often mounted as junctions/symlinks; Dirent.isDirectory()
            // is false for those, so follow the link.
            if (!fs.statSync(full).isDirectory()) continue;
          } catch {
            continue;
          }
          if (/fortnite|12\.50/i.test(entry.name)) {
            found.push(
              full,
              path.join(full, "Fortnite"),
              path.join(full, "12.50-CL-13137020", "Fortnite"),
              path.join(full, "Fortnite v12.50", "Fortnite")
            );
          }
          // Stop descending into a recognized build, and keep the discovery
          // bounded so a drive scan cannot become a full disk walk.
          if (depth < 2 && !/fortnite|12\.50/i.test(entry.name)) {
            queue.push({ dir: full, depth: depth + 1 });
          }
        }
      }
    }
    return found;
  }

  function detectBuild() {
    const cfg = getConfig();
    if (cfg.gamePath) {
      const saved = validateBuild(cfg.gamePath);
      if (saved.ok) return saved;
    }
    const automatic = autoDetect();
    if (automatic?.valid && buildIdentity(automatic)) {
      saveBuild(automatic);
      return { ...describeBuild(automatic), reason: null };
    }
    for (const candidate of driveCandidates()) {
      const result = validateBuild(candidate);
      if (result.ok) {
        saveBuild(validateInstallation(result.root));
        return result;
      }
    }
    return { ok: false, reason: "Fortnite 12.50 was not found automatically. Use Browse to select the build folder." };
  }

  function redirectRuntime() {
    return resolveRedirectRuntime({
      resourcesDir: app.isPackaged ? process.resourcesPath : null,
      projectRoot: path.resolve(__dirname, ".."),
    });
  }

  function matchHostDllPath() {
    const cfg = getConfig();
    const candidates = [
      cfg.gameserverDll,
      app.isPackaged
        ? path.join(process.resourcesPath, "gameserver", "Syndicate1040.dll")
        : path.join(__dirname, "resources", "gameserver", "Syndicate1040.dll"),
    ].filter(Boolean);
    for (const candidate of candidates) {
      try {
        if (fs.existsSync(candidate)) return candidate;
      } catch {
        /* ignore unreadable candidate */
      }
    }
    return null;
  }

  function portOpen(port, timeoutMs = 1200) {
    return new Promise((resolve) => {
      const socket = new (require("node:net").Socket)();
      const done = (ok) => {
        socket.destroy();
        resolve(ok);
      };
      socket.setTimeout(timeoutMs);
      socket.once("connect", () => done(true));
      socket.once("timeout", () => done(false));
      socket.once("error", () => done(false));
      socket.connect(port, HOST);
    });
  }

  async function waitForHostPort(port, timeoutMs) {
    const started = Date.now();
    while (Date.now() - started < timeoutMs) {
      if (await portOpen(port)) return true;
      if (hostProcess && hostProcess.exitCode !== null) return false;
      await new Promise((resolve) => setTimeout(resolve, 1500));
    }
    return false;
  }

  function stopMatchHost() {
    const pid = hostPid;
    const child = hostProcess;
    hostProcess = null;
    hostPid = null;
    if (pid || child?.pid) {
      try {
        spawn("taskkill", ["/PID", String(pid || child.pid), "/T", "/F"], {
          windowsHide: true,
          stdio: "ignore",
        });
      } catch {
        /* best effort */
      }
    }
  }

  /**
   * Starts the local Athena listen host: the same 10.40 client executable with
   * the redirect DLL, plus the Syndicate 10.40 server DLL injected. It waits in
   * the frontend until the exchange-code login completes, then loads the map and
   * listens on 7777 for the player client the matchmaker assigns to it.
   */
  async function startMatchHost({ cfg, validation, redirect }) {
    const dll = matchHostDllPath();
    if (!dll) {
      return {
        ok: false,
        skipped: true,
        reason: "Local match host is not installed (Syndicate1040.dll missing).",
      };
    }
    if (await portOpen(7777)) {
      log("match host already listening on 7777; reusing it");
      return { ok: true, alreadyRunning: true, port: 7777 };
    }
    stopMatchHost();

    const exchange = await remoteAuthed("/api/v1/launcher/exchange", { method: "POST", body: {} });
    if (!exchange?.exchangeCode) {
      return { ok: false, reason: "The backend did not issue an exchange code for the match host." };
    }

    const args = [
      ...BUILD_ARGS.filter((arg) => arg !== "-game"),
      "-nullrhi",
      "-nosound",
      "-nosplash",
      "-NoMovie",
      "-FORCELOGFLUSH",
      "-nothreadtimeout",
      "-NoHangDetection",
      "-AUTH_TYPE=exchangecode",
      "-AUTH_LOGIN=unused",
      `-AUTH_PASSWORD=${exchange.exchangeCode}`,
      "-SyndicateBotsMin=0",
      "-SyndicateBotsMax=0",
    ];

    log(`starting match host: ${path.basename(validation.executable)} + ${path.basename(dll)}`);
    const child = spawn(
      redirect.launcher,
      ["--dll", redirect.dll, "--exe", validation.executable, "--cwd", validation.root, "--", ...args],
      {
        cwd: validation.root,
        env: {
          ...process.env,
          OGFN_REDIRECT_HOST: gameRedirectTarget().host,
          OGFN_REDIRECT_PORT: String(gameRedirectTarget().port),
          OGFN_REDIRECT_LOG: path.join(stack.logsDir, "redirect-host.log"),
        },
        stdio: ["ignore", "pipe", "pipe"],
        windowsHide: true,
      }
    );
    hostProcess = child;
    hostPid = null;

    child.stdout?.on("data", (chunk) => {
      const text = chunk.toString();
      const match = /GAME_PID=(\d+)/.exec(text);
      if (match) hostPid = Number(match[1]);
      log(`match host: ${text.trim()}`);
    });
    child.stderr?.on("data", (chunk) => log(`match host error: ${chunk.toString().trim()}`));
    child.on("exit", (code) => {
      log(`match host exited (${code})`);
      hostProcess = null;
      hostPid = null;
    });

    for (let waited = 0; !hostPid && waited < 20000; waited += 500) {
      if (child.exitCode !== null) break;
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
    if (!hostPid) {
      stopMatchHost();
      return { ok: false, reason: "The match host process did not start. Check the launcher log." };
    }

    // The server DLL waits for the frontend login to finish; inject it early so
    // its dispatcher is installed before the client leaves the login flow.
    await new Promise((resolve) => setTimeout(resolve, 6000));
    let injected = false;
    try {
      injected = await require("./dll-inject").injectDll(hostPid, dll);
    } catch (error) {
      log(`match host inject failed: ${error.message}`);
    }
    if (!injected) {
      stopMatchHost();
      return { ok: false, reason: "Could not inject the match host DLL. Antivirus may have blocked it." };
    }
    log(`match host DLL injected into pid ${hostPid}; waiting for port 7777`);

    if (!(await waitForHostPort(7777, 150000))) {
      stopMatchHost();
      return {
        ok: false,
        reason: "The match host did not open port 7777. Check the match host log in the launcher data folder.",
      };
    }
    log("match host ready on 127.0.0.1:7777");
    return { ok: true, port: 7777, pid: hostPid };
  }

  function stopGame() {
    stopMatchHost();
    const child = gameProcess;
    gameProcess = null;
    gamePid = null;
    gameStartedAt = null;
    if (child) {
      try {
        spawn("taskkill", ["/PID", String(child.pid), "/T", "/F"], { windowsHide: true, stdio: "ignore" });
      } catch {
        // best effort
      }
    }
  }

  async function killGame() {
    stopGame();
    await new Promise((resolve) => {
      const child = spawn(
        "taskkill",
        ["/F", "/IM", "FortniteClient-Win64-Shipping.exe", "/T"],
        { windowsHide: true, stdio: "ignore" }
      );
      child.on("exit", resolve);
      child.on("error", resolve);
    });
    return { ok: !(await isFortniteGameRunning()) };
  }

  async function launch() {
    await ensureStack();
    if (!stack?.snapshot().ready) {
      throw new Error("Local services are not ready. Check the Services log and try again.");
    }
    if (!user) throw new Error("Sign in before launching Fortnite.");

    const cfg = getConfig();
    // The selected season may be a build other than Season X (for example a
    // Chapter 2 Season 2 folder the user extracted themselves). Requiring the
    // 10.40 identity here would refuse to launch it, so fall back to checking
    // that the selected folder really contains a complete Fortnite install.
    let validation = validateBuild(cfg.buildRoot || cfg.gamePath || "");
    if (!validation.ok || !validation.executable) {
      const generic = validateInstallation(cfg.buildRoot || cfg.gamePath || "");
      if (!generic.valid || !generic.executable) {
        throw new Error(validation.reason || "Select your Fortnite build first.");
      }
      validation = { ...describeBuild(generic), reason: null };
    }

    const exchange = await remoteAuthed("/api/v1/launcher/exchange", { method: "POST", body: {} });
    if (!exchange?.exchangeCode) throw new Error("The local backend did not issue an exchange code.");

    const redirect = redirectRuntime();
    if (!redirect.available) {
      throw new Error("The bundled redirect runtime is missing from this installation.");
    }

    // The injected listen host is opt-in: the 10.40 client's integrity layer
    // closes the game once the server DLL hooks it (AppES code 1 +
    // UnsafeEnvironment), so Play must keep working without it.
    if (cfg.matchHost === true) {
      const host = await startMatchHost({ cfg, validation, redirect });
      if (!host.ok) log(`match host unavailable: ${host.reason}`);
    }

    fs.mkdirSync(stack.logsDir, { recursive: true });
    const args = [
      ...BUILD_ARGS,
      ...sanitizeExtraArgs(cfg.extraArgs),
      "-AUTH_TYPE=exchangecode",
      "-AUTH_LOGIN=unused",
      `-AUTH_PASSWORD=${exchange.exchangeCode}`,
    ];

    const child = spawn(
      redirect.launcher,
      ["--dll", redirect.dll, "--exe", validation.executable, "--cwd", validation.root, "--", ...args],
      {
        cwd: validation.root,
        env: {
          ...process.env,
          OGFN_REDIRECT_HOST: gameRedirectTarget().host,
          OGFN_REDIRECT_PORT: String(gameRedirectTarget().port),
          OGFN_REDIRECT_LOG: path.join(stack.logsDir, "redirect.log"),
        },
        stdio: ["ignore", "pipe", "pipe"],
        windowsHide: false,
        detached: false,
      }
    );

    gameProcess = child;
    gamePid = null;
    gameStartedAt = new Date().toISOString();
    child.stdout?.on("data", (chunk) => {
      const text = chunk.toString();
      const match = /GAME_PID=(\d+)/.exec(text);
      if (match) gamePid = Number(match[1]);
      log(`game launcher: ${text.trim()}`);
    });
    child.stderr?.on("data", (chunk) => log(`game launcher error: ${chunk.toString().trim()}`));
    child.on("exit", (code) => {
      log(`game launcher exited (${code})`);
      gameProcess = null;
      gamePid = null;
      gameStartedAt = null;
      getWindow()?.webContents?.send("game:state", { running: false });
    });

    return {
      ok: true,
      pid: child.pid,
      gamePid: null,
      build: validation.version || EXPECTED.version,
      root: validation.root,
    };
  }

  function netStatus() {
    const runtime = redirectRuntime();
    return {
      ready: Boolean(runtime.available),
      bundled: Boolean(runtime.available),
      certTrusted: true,
      certStale: false,
      hostsSet: true,
      hostsBroken: false,
      hostsIpv6Broken: false,
      hostsStale: false,
      portproxyOk: true,
      elevated: false,
      runtime,
      detail: runtime.available
        ? "Bundled redirect DLL loaded at launch. No hosts file, certificate or administrator setup."
        : "Redirect runtime missing from the installation.",
    };
  }

  async function platformAuthed(pathname, options = {}) {
    if (!accessToken) await refresh();
    try {
      return await platformRequest(pathname, { ...options, token: accessToken });
    } catch (error) {
      if (error.status !== 401) throw error;
      await refresh();
      return platformRequest(pathname, { ...options, token: accessToken });
    }
  }

  async function getRegionPreference() {
    try {
      return await platformAuthed("/api/v1/launcher/preferences");
    } catch (error) {
      return { region: "NAE", error: error.message };
    }
  }

  async function setRegionPreference(region) {
    const allowed = ["NAE", "NAW", "NAC", "EU"];
    if (!allowed.includes(String(region || "").toUpperCase())) {
      return { ok: false, reason: "Choose NA East, NA West, NA Central or EU." };
    }
    try {
      const saved = await platformAuthed("/api/v1/launcher/preferences", {
        method: "PATCH",
        body: { region: String(region).toUpperCase() },
      });
      return { ok: true, region: saved.region };
    } catch (error) {
      return { ok: false, reason: error.message };
    }
  }

  function pingAddress(host, port, timeout = 3000) {
    return new Promise((resolve) => {
      if (!host || !port) return resolve(null);
      const started = process.hrtime.bigint();
      const socket = net.createConnection({ host, port: Number(port) });
      let settled = false;
      const finish = (value) => {
        if (settled) return;
        settled = true;
        socket.destroy();
        resolve(value);
      };
      socket.setTimeout(timeout);
      socket.once("connect", () => {
        const ms = Number(process.hrtime.bigint() - started) / 1e6;
        finish(Math.round(ms));
      });
      socket.once("timeout", () => finish(null));
      socket.once("error", () => finish(null));
    });
  }

  async function listRegions() {
    try {
      const data = await remoteAuthed("/api/v1/matchmaking/regions");
      const regions = Array.isArray(data?.regions) ? data.regions : [];
      const measured = await Promise.all(
        regions.map(async (entry) => {
          if (!entry.available || !entry.ping?.host || !entry.ping?.port) {
            return { ...entry, latencyMs: null };
          }
          const samples = [];
          for (let i = 0; i < 3; i += 1) {
            const ms = await pingAddress(entry.ping.host, entry.ping.port);
            if (Number.isFinite(ms)) samples.push(ms);
          }
          samples.sort((a, b) => a - b);
          return {
            ...entry,
            latencyMs: samples.length ? samples[Math.floor(samples.length / 2)] : null,
          };
        })
      );
      return { ok: true, regions: measured, source: "central" };
    } catch (error) {
      return {
        ok: false,
        regions: [],
        reason: error.message || "Nexium game services are unreachable.",
      };
    }
  }

  function registerIpc() {
    ipcMain.handle("ogfn:start", () => start());
    ipcMain.handle("ogfn:status", () => snapshot());
    ipcMain.handle("ogfn:services", () => stack?.snapshot() || null);
    ipcMain.handle("ogfn:logs", (_event, lines) => stack?.logs(lines) || {});
    ipcMain.handle("ogfn:auth:status", async () => {
      // Do not make account restore depend on the game backend. The website
      // session is enough to show the account and owned cosmetics; launch will
      // still fail clearly if the game services are offline.
      if (!user && tokens.load()) {
        try {
          await refresh();
        } catch (error) {
          log(`saved session could not be restored: ${error.message}`);
        }
      }
      return { user, status: snapshot() };
    });
    ipcMain.handle("ogfn:auth:register", (_event, payload) => register(payload));
    ipcMain.handle("ogfn:auth:login", (_event, payload) => login(payload));
    ipcMain.handle("ogfn:auth:logout", () => logout());
    ipcMain.handle("ogfn:auth:refresh", () => refresh().then((next) => ({ user: next, status: snapshot() })));
    ipcMain.handle("ogfn:auth:discord", () => discordSignIn());
    ipcMain.handle("ogfn:auth:discord-status", () => discordStatus());
    ipcMain.handle("ogfn:cosmetics:owned", async () => {
      try {
        return { ok: true, owned: await ownedCosmetics() };
      } catch (error) {
        return { ok: false, reason: error.message };
      }
    });
    ipcMain.handle("ogfn:region:get", () => getRegionPreference());
    ipcMain.handle("ogfn:region:set", (_event, region) => setRegionPreference(region));
    ipcMain.handle("ogfn:regions:list", () => listRegions());
    ipcMain.handle("ogfn:build:pick", () => pickBuild());
    ipcMain.handle("ogfn:build:auto", () => detectBuild());
    ipcMain.handle("ogfn:build:validate", (_event, input) => validateBuild(input));
    ipcMain.handle("ogfn:launch", async () => {
      try {
        return await launch();
      } catch (error) {
        return { ok: false, reason: error.message };
      }
    });
    ipcMain.handle("ogfn:kill", () => killGame());
    ipcMain.handle("ogfn:net:status", () => netStatus());
    ipcMain.handle("ogfn:net:setup", () => ({ ok: netStatus().ready, bundled: true }));
    ipcMain.handle("ogfn:net:teardown", () => ({ ok: true, bundled: true }));
  }

  return {
    registerIpc,
    start,
    stop,
    snapshot,
    launch,
    killGame,
    discordSignIn,
    discordStatus,
    getRegionPreference,
    setRegionPreference,
    listRegions,
    detectBuild,
    validateBuild,
    get redirectRuntime() {
      return redirectRuntime();
    },
    get user() {
      return user;
    },
  };
}

module.exports = { createOgrnCore };
