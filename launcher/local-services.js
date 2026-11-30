"use strict";

/**
 * Local Nexium service supervisor.
 *
 * Owns the entire local stack so a player never opens a terminal:
 *   PostgreSQL (private cluster in the launcher's data folder)
 *     -> Nexium backend (HTTP :5555, XMPP :5434, matchmaker :5135)
 *
 * It deliberately has no Electron imports so the same code can be tested with
 * plain Node. The launcher passes Electron's executable + userData directory.
 */

const fs = require("node:fs");
const net = require("node:net");
const path = require("node:path");
const crypto = require("node:crypto");
const { spawn } = require("node:child_process");

const HOST = "127.0.0.1";
const DEFAULT_PORTS = {
  backend: 5555,
  postgres: 55432,
  xmpp: 5434,
  matchmaker: 5135,
};

const SECRETS_FILE = "local-secrets.json";
const MAX_LOG_BYTES = 5 * 1024 * 1024;

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function ensureDir(dir) {
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function safeUnlink(target) {
  try {
    fs.rmSync(target, { force: true });
  } catch {
    // best effort
  }
}

function tailFile(file, lines = 120) {
  try {
    const stat = fs.statSync(file);
    const start = Math.max(0, stat.size - 96 * 1024);
    const fd = fs.openSync(file, "r");
    const buffer = Buffer.alloc(stat.size - start);
    fs.readSync(fd, buffer, 0, buffer.length, start);
    fs.closeSync(fd);
    return buffer
      .toString("utf8")
      .split(/\r?\n/)
      .filter(Boolean)
      .slice(-lines)
      .join("\n");
  } catch {
    return "";
  }
}

function tcpCheck(port, timeoutMs = 900) {
  return new Promise((resolve) => {
    const socket = new net.Socket();
    let settled = false;
    const finish = (ok) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve(ok);
    };
    socket.setTimeout(timeoutMs);
    socket.once("connect", () => finish(true));
    socket.once("timeout", () => finish(false));
    socket.once("error", () => finish(false));
    socket.connect(port, HOST);
  });
}

async function httpJson(url, options = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), options.timeoutMs || 4000);
  try {
    const response = await fetch(url, {
      method: options.method || "GET",
      headers: options.body ? { "Content-Type": "application/json" } : undefined,
      body: options.body ? JSON.stringify(options.body) : undefined,
      signal: controller.signal,
    });
    const text = await response.text();
    let body = null;
    try {
      body = text ? JSON.parse(text) : null;
    } catch {
      body = null;
    }
    return { status: response.status, ok: response.ok, body };
  } finally {
    clearTimeout(timer);
  }
}

function encodeSecret(value, safeStorage) {
  try {
    if (safeStorage && safeStorage.isEncryptionAvailable()) {
      return { v: 1, data: safeStorage.encryptString(value).toString("base64") };
    }
  } catch {
    // fall through to the restricted-permission fallback
  }
  return { v: 0, data: value };
}

function decodeSecret(entry, safeStorage) {
  if (!entry || typeof entry.data !== "string") return null;
  if (entry.v === 1) {
    if (!safeStorage) return null;
    try {
      return safeStorage.decryptString(Buffer.from(entry.data, "base64"));
    } catch {
      return null;
    }
  }
  return entry.data;
}

function loadOrCreateSecrets(file, safeStorage) {
  let raw = null;
  try {
    raw = JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    raw = null;
  }

  const existing = raw && typeof raw === "object" ? raw : {};
  const pick = (key, generator) => {
    const value = decodeSecret(existing[key], safeStorage);
    if (value) return value;
    return generator();
  };

  const secrets = {
    version: 1,
    instanceId: existing.instanceId || crypto.randomUUID(),
    dbPassword: pick("dbPassword", () => crypto.randomBytes(24).toString("hex")),
    clientSecret: pick("clientSecret", () => crypto.randomBytes(32).toString("hex")),
    platformSecret: pick("platformSecret", () => crypto.randomBytes(32).toString("hex")),
    gameServerKey: pick("gameServerKey", () => crypto.randomBytes(32).toString("hex")),
  };

  const stored = {
    version: 1,
    instanceId: secrets.instanceId,
    dbPassword: encodeSecret(secrets.dbPassword, safeStorage),
    clientSecret: encodeSecret(secrets.clientSecret, safeStorage),
    platformSecret: encodeSecret(secrets.platformSecret, safeStorage),
    gameServerKey: encodeSecret(secrets.gameServerKey, safeStorage),
    createdAt: existing.createdAt || new Date().toISOString(),
  };

  ensureDir(path.dirname(file));
  const temp = `${file}.tmp`;
  fs.writeFileSync(temp, JSON.stringify(stored, null, 2), { mode: 0o600 });
  fs.renameSync(temp, file);

  return secrets;
}

function postgresCandidates({ resourcesDir, projectRoot }) {
  const candidates = [];
  if (process.env.OGFN_PGSQL_DIR) candidates.push(process.env.OGFN_PGSQL_DIR);
  if (resourcesDir) candidates.push(path.join(resourcesDir, "pgsql"));
  if (projectRoot) candidates.push(path.join(projectRoot, "pgsql"));

  const programFiles = process.env.ProgramFiles || "C:\\Program Files";
  const programFilesX86 = process.env["ProgramFiles(x86)"] || "C:\\Program Files (x86)";
  for (const base of [
    path.join(programFiles, "PostgreSQL"),
    path.join(programFilesX86, "PostgreSQL"),
    "C:\\PostgreSQL",
  ]) {
    try {
      const versions = fs
        .readdirSync(base, { withFileTypes: true })
        .filter((entry) => entry.isDirectory())
        .map((entry) => entry.name)
        .sort((a, b) => b.localeCompare(a, undefined, { numeric: true }));
      for (const version of versions) candidates.push(path.join(base, version));
    } catch {
      // not installed here
    }
  }
  return candidates;
}

function findPostgresRoot(options = {}) {
  for (const candidate of postgresCandidates(options)) {
    if (
      candidate &&
      fs.existsSync(path.join(candidate, "bin", "initdb.exe")) &&
      fs.existsSync(path.join(candidate, "share", "postgres.bki"))
    ) {
      return path.resolve(candidate);
    }
  }
  return null;
}

function tool(root, name) {
  const windows = path.join(root, "bin", `${name}.exe`);
  return fs.existsSync(windows) ? windows : path.join(root, "bin", name);
}

function runProcess(exe, args, options = {}) {
  return new Promise((resolve, reject) => {
    let child;
    try {
      child = spawn(exe, args, {
        cwd: options.cwd,
        env: options.env || process.env,
        windowsHide: true,
        stdio: ["ignore", "pipe", "pipe"],
      });
    } catch (error) {
      reject(error);
      return;
    }

    let stdout = "";
    let stderr = "";
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      try {
        child.kill();
      } catch {
        // ignore
      }
      reject(new Error(`${path.basename(exe)} timed out after ${options.timeoutMs || 60000} ms`));
    }, options.timeoutMs || 60000);

    child.stdout?.on("data", (chunk) => {
      stdout += chunk.toString();
      if (stdout.length > 128 * 1024) stdout = stdout.slice(-128 * 1024);
      options.onData?.(chunk.toString());
    });
    child.stderr?.on("data", (chunk) => {
      stderr += chunk.toString();
      if (stderr.length > 128 * 1024) stderr = stderr.slice(-128 * 1024);
      options.onData?.(chunk.toString());
    });
    child.once("error", (error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(error);
    });
    child.once("exit", (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (code === 0) resolve({ code, stdout, stderr });
      else {
        const detail = (stderr || stdout || `exit code ${code}`).trim().split(/\r?\n/).slice(-6).join("\n");
        reject(new Error(detail || `${path.basename(exe)} failed with exit code ${code}`));
      }
    });
  });
}

/**
 * Locates the launcher's own redirect runtime. It is a small BSD-3-Clause
 * Cobalt derivative that rewrites Epic service hostnames to the loopback
 * backend inside the game process; no game file or certificate is changed.
 */
function resolveRedirectRuntime(options = {}) {
  const candidates = [];
  if (process.env.OGFN_REDIRECT_DIR) candidates.push(process.env.OGFN_REDIRECT_DIR);
  if (options.resourcesDir) candidates.push(path.join(options.resourcesDir, "redirect"));
  if (options.projectRoot) candidates.push(path.join(options.projectRoot, "launcher", "resources", "redirect"));

  for (const directory of candidates) {
    if (!directory) continue;
    const dll = path.join(directory, "ogfn-redirect.dll");
    const launcher = path.join(directory, "ogfn-launch.exe");
    if (fs.existsSync(dll) && fs.existsSync(launcher)) {
      return { available: true, directory: path.resolve(directory), dll, launcher };
    }
  }

  return { available: false, directory: null, dll: null, launcher: null };
}

/** Reports whether the client can be redirected, and by what. */
function detectGameRedirect(installRoot, options = {}) {
  const files = [];
  const roots = [
    installRoot,
    installRoot ? path.join(installRoot, "FortniteGame", "Binaries", "Win64") : null,
    installRoot ? path.join(installRoot, "dlls") : null,
  ].filter(Boolean);

  // xinput1_3.dll ships with the game and is not a redirect, so it is not a signal.
  for (const name of ["cobalt.dll", "version.dll", "winmm.dll", "dsound.dll", "d3d9.dll"]) {
    for (const root of roots) {
      const candidate = path.join(root, name);
      try {
        if (fs.statSync(candidate).isFile()) {
          files.push(candidate);
          break;
        }
      } catch {
        // not present
      }
    }
  }

  let hostsRedirect = false;
  const hostsFile = "C:\\Windows\\System32\\drivers\\etc\\hosts";
  try {
    const hosts = fs.readFileSync(hostsFile, "utf8");
    hostsRedirect = hosts
      .split(/\r?\n/)
      .map((line) => line.trim())
      .some((line) => {
        if (!line || line.startsWith("#")) return false;
        return /epicgames\.com/i.test(line) && /(^|\s)(127\.0\.0\.1|::1)(\s|$)/.test(line);
      });
  } catch {
    hostsRedirect = false;
  }

  const runtime = resolveRedirectRuntime(options);
  const external = files.length > 0 || hostsRedirect;
  const detected = runtime.available || external;

  return {
    detected,
    bundled: runtime.available,
    source: runtime.available ? "bundled" : external ? "external" : "none",
    runtime: runtime.available
      ? { directory: runtime.directory, dll: runtime.dll, launcher: runtime.launcher }
      : null,
    files,
    hostsRedirect,
    note: runtime.available
      ? "The bundled local redirect will be loaded into the 10.40 client at launch. It rewrites Epic service hostnames to the loopback backend without modifying game files or installing a certificate. It cannot reach Epic's live services."
      : external
        ? "A redirect component or hosts entry was found. This launcher did not install it, and the local backend only accepts requests aimed at it."
        : "The bundled local redirect is missing from this installation. Reinstall the launcher, or the vanilla 10.40 client will try Epic's real servers and cannot sign in to local services.",
  };
}

class LocalServiceManager {
  constructor(options = {}) {
    this.userDataDir = options.userDataDir;
    this.projectRoot = options.projectRoot || null;
    this.resourcesDir = options.resourcesDir || null;
    this.isPackaged = Boolean(options.isPackaged);
    this.nodePath = options.nodePath || process.execPath;
    this.electronNode = Boolean(options.electronNode);
    this.safeStorage = options.safeStorage || null;
    this.legacyMigrated = Boolean(options.legacyMigrated);
    this.log = options.logger || (() => {});
    this.onStatus = options.onStatus || (() => {});
    this.ports = { ...DEFAULT_PORTS, ...(options.ports || {}) };
    this.discord = options.discord || {};
    this.shopWebhookUrl = options.shopWebhookUrl || "";
    this.autoRestart = options.autoRestart !== false;

    // Large database files belong on the local disk, not a roaming profile.
    this.dataRoot = options.dataRoot || path.join(this.userDataDir, "local-stack");
    this.logsDir = options.logsDir || path.join(this.dataRoot, "logs");
    this.dataDir = path.join(this.dataRoot, "pgdata");
    this.backendDir = null;
    this.migrationsDir = null;
    this.pgRoot = null;
    this.secrets = null;
    this.backendChild = null;
    this.startPromise = null;
    this.stopping = false;
    this.restarts = 0;
    this.watchdog = null;
    this.startedAt = null;
    this.services = this.blankServices();
    this.lastError = null;
  }

  blankServices() {
    return {
      postgres: { state: "stopped", label: "PostgreSQL", detail: "Not started", port: this.ports.postgres },
      backend: { state: "stopped", label: "Nexium backend", detail: "Not started", port: this.ports.backend },
      xmpp: { state: "stopped", label: "XMPP presence", detail: "Not started", port: this.ports.xmpp },
      matchmaker: { state: "stopped", label: "Matchmaker", detail: "Not started", port: this.ports.matchmaker },
    };
  }

  appendLog(name, text) {
    try {
      ensureDir(this.logsDir);
      const file = path.join(this.logsDir, `${name}.log`);
      try {
        if (fs.statSync(file).size > MAX_LOG_BYTES) fs.renameSync(file, `${file}.1`);
      } catch {
        // no existing log
      }
      fs.appendFileSync(file, text, "utf8");
    } catch {
      // logging must never stop the launcher
    }
  }

  launcherLog(line) {
    this.appendLog("launcher", `${new Date().toISOString()} ${line}\n`);
    this.log(line);
  }

  mark(name, state, detail, extra = {}) {
    this.services[name] = { ...this.services[name], ...extra, state, detail };
    this.emit();
  }

  emit() {
    try {
      this.onStatus(this.snapshot());
    } catch {
      // listener problems are not fatal
    }
  }

  overallState() {
    const values = Object.values(this.services);
    if (values.some((service) => service.state === "error")) return "error";
    if (values.some((service) => service.state === "starting")) return "starting";
    // PostgreSQL and the backend are the core; an XMPP/matchmaker warning is
    // surfaced in the UI but does not hide a usable local account system.
    const core = [this.services.postgres, this.services.backend];
    if (core.every((service) => service.state === "ready")) return "ready";
    if (values.every((service) => service.state === "stopped")) return "stopped";
    if (values.some((service) => service.state === "ready")) return "degraded";
    return "degraded";
  }

  snapshot() {
    const overall = this.overallState();
    return {
      mode: "local",
      state: overall,
      ready: overall === "ready",
      startedAt: this.startedAt,
      error: this.lastError,
      instanceId: this.secrets?.instanceId || null,
      ports: { ...this.ports },
      paths: {
        dataRoot: this.dataRoot,
        dataDir: this.dataDir,
        logsDir: this.logsDir,
        backendDir: this.backendDir,
        postgresRoot: this.pgRoot,
      },
      services: JSON.parse(JSON.stringify(this.services)),
      apiBase: `http://${HOST}:${this.ports.backend}`,
    };
  }

  resolveRuntime() {
    const packagedBackend = this.resourcesDir
      ? path.join(this.resourcesDir, "backend", "dist", "index.js")
      : null;
    const packagedMigrations = this.resourcesDir
      ? path.join(this.resourcesDir, "database", "migrations")
      : null;
    const devBackend = this.projectRoot
      ? path.join(this.projectRoot, "backend", "dist", "index.js")
      : null;
    const devMigrations = this.projectRoot
      ? path.join(this.projectRoot, "database", "migrations")
      : null;

    if (packagedBackend && fs.existsSync(packagedBackend)) {
      this.backendDir = path.dirname(path.dirname(packagedBackend));
      this.migrationsDir = packagedMigrations;
    } else if (devBackend && fs.existsSync(devBackend)) {
      this.backendDir = path.dirname(path.dirname(devBackend));
      this.migrationsDir = devMigrations;
    } else {
      throw new Error(
        "The backend build is missing. Build it with `npm run build` in backend/ (the installer bundles it)."
      );
    }

    if (!this.migrationsDir || !fs.existsSync(this.migrationsDir)) {
      throw new Error("Database migrations are missing from this installation.");
    }

    this.pgRoot = findPostgresRoot({ resourcesDir: this.resourcesDir, projectRoot: this.projectRoot });
    if (!this.pgRoot) {
      throw new Error(
        "PostgreSQL was not found. Use the bundled launcher installer, install PostgreSQL 16+ separately, or set OGFN_PGSQL_DIR to its folder."
      );
    }
  }

  async start() {
    if (this.startPromise) return this.startPromise;
    this.startPromise = this.startInternal().finally(() => {
      this.startPromise = null;
    });
    return this.startPromise;
  }

  async startInternal() {
    if (this.overallState() === "ready") return this.snapshot();
    this.stopping = false;
    this.lastError = null;
    this.restarts = 0;
    this.startedAt = new Date().toISOString();
    ensureDir(this.userDataDir);
    ensureDir(this.logsDir);

    try {
      this.resolveRuntime();
      this.secrets = loadOrCreateSecrets(path.join(this.userDataDir, SECRETS_FILE), this.safeStorage);
      this.launcherLog(
        `Local stack starting (backend :${this.ports.backend}, postgres :${this.ports.postgres}, xmpp :${this.ports.xmpp})`
      );

      await this.startPostgres();
      await this.ensureDatabase();
      await this.startBackend();
      await this.probeGameServices();

      this.mark("postgres", "ready", `Listening on ${HOST}:${this.ports.postgres}`, {
        dataDir: this.dataDir,
        pid: this.readPostmasterPid(),
      });
      this.startWatchdog();
      this.launcherLog("Local stack is ready");
      return this.snapshot();
    } catch (error) {
      this.lastError = error.message;
      this.launcherLog(`Local stack failed: ${error.message}`);
      this.appendLog("backend", `\n[launcher] start failed: ${error.message}\n`);
      this.mark("backend", "error", error.message);
      return this.snapshot();
    }
  }

  async ensureCluster() {
    ensureDir(this.dataDir);
    if (fs.existsSync(path.join(this.dataDir, "PG_VERSION"))) {
      this.mark("postgres", "starting", "Existing local cluster found");
      return;
    }

    try {
      const stats = fs.statfsSync(this.dataDir);
      const freeMb = Math.floor((stats.bavail * stats.bsize) / (1024 * 1024));
      if (freeMb < 300) {
        throw new Error(
          `The local data folder (${this.dataRoot}) has only ${freeMb} MB free. PostgreSQL needs at least 300 MB. ` +
            "Free space on that drive, or move the launcher/game to a drive with room, before starting the launcher."
        );
      }
    } catch (error) {
      if (error instanceof Error && error.message.includes("only")) throw error;
      // statfs is best-effort; initdb will report a real disk error if needed.
    }

    this.mark("postgres", "starting", "Creating the private database cluster");
    const passwordFile = path.join(this.userDataDir, `.pgpass-${crypto.randomUUID()}`);
    fs.writeFileSync(passwordFile, `${this.secrets.dbPassword}\n`, { mode: 0o600 });

    try {
      await runProcess(
        tool(this.pgRoot, "initdb"),
        [
          "-D",
          this.dataDir,
          "-U",
          "ogfn",
          "--auth=scram-sha-256",
          "--pwfile",
          passwordFile,
          "-E",
          "UTF8",
          "--locale=C",
        ],
        {
          timeoutMs: 120000,
          env: { ...process.env, PGPASSWORD: "" },
          onData: (text) => this.appendLog("postgres", text),
        }
      );
    } finally {
      safeUnlink(passwordFile);
    }

    fs.appendFileSync(
      path.join(this.dataDir, "postgresql.conf"),
      [
        "",
        "# ---- Nexium launcher local settings ----",
        `port = ${this.ports.postgres}`,
        `listen_addresses = '${HOST}'`,
        "max_connections = 60",
        "shared_buffers = 128MB",
        "logging_collector = off",
        "log_min_messages = warning",
        "",
      ].join("\n"),
      "utf8"
    );
    this.appendLog("postgres", `[launcher] initialised cluster at ${this.dataDir}\n`);
  }

  readPostmasterPid() {
    try {
      const raw = fs.readFileSync(path.join(this.dataDir, "postmaster.pid"), "utf8").split(/\r?\n/);
      const pid = Number(raw[0]);
      return Number.isFinite(pid) ? pid : null;
    } catch {
      return null;
    }
  }

  pgEnv() {
    return { ...process.env, PGPASSWORD: this.secrets.dbPassword };
  }

  async startPostgres() {
    if (!this.pgRoot) throw new Error("PostgreSQL runtime is not available");
    await this.ensureCluster();

    if (await tcpCheck(this.ports.postgres)) {
      this.mark("postgres", "starting", "Reusing the PostgreSQL process already on this port");
      this.mark("postgres", "ready", `Listening on ${HOST}:${this.ports.postgres}`, {
        dataDir: this.dataDir,
        pid: this.readPostmasterPid(),
      });
      return;
    }

    this.mark("postgres", "starting", "Starting PostgreSQL");
    try {
      await runProcess(
        tool(this.pgRoot, "pg_ctl"),
        [
          "-D",
          this.dataDir,
          "-l",
          path.join(this.logsDir, "postgres.log"),
          "-o",
          `-p ${this.ports.postgres} -h ${HOST}`,
          "-w",
          "-t",
          "60",
          "start",
        ],
        {
          timeoutMs: 90000,
          env: this.pgEnv(),
          onData: (text) => this.appendLog("postgres", text),
        }
      );
    } catch (error) {
      // A stale pid file after a crash can make pg_ctl report failure even
      // though the server is running; trust the port check over the message.
      if (!(await tcpCheck(this.ports.postgres))) throw error;
    }

    const ok = await this.waitForPort(this.ports.postgres, 30000);
    if (!ok) throw new Error("PostgreSQL did not start listening. See logs/postgres.log.");

    this.mark("postgres", "ready", `Listening on ${HOST}:${this.ports.postgres}`, {
      dataDir: this.dataDir,
      pid: this.readPostmasterPid(),
    });
  }

  async ensureDatabase() {
    const psql = tool(this.pgRoot, "psql");
    const base = [
      "-h",
      HOST,
      "-p",
      String(this.ports.postgres),
      "-U",
      "ogfn",
      "-d",
      "postgres",
      "-tAc",
    ];

    let existing = "";
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const result = await runProcess(psql, [...base, "SELECT 1 FROM pg_database WHERE datname='ogfn'"], {
          timeoutMs: 20000,
          env: this.pgEnv(),
        });
        existing = result.stdout.trim();
        break;
      } catch (error) {
        // A cluster imported from a pre-rename install carries a password that
        // was encrypted for the old executable path. Reset that role once to the
        // new per-install secret so the copied accounts stay reachable.
        if (attempt === 0 && this.legacyMigrated) {
          try {
            await this.repairMigratedRolePassword();
            continue;
          } catch (repairError) {
            this.appendLog("postgres", `[launcher] migration password repair failed: ${repairError.message}\n`);
          }
        }
        throw new Error(`PostgreSQL rejected the local account: ${error.message}`);
      }
    }

    if (existing === "1") return;

    this.mark("postgres", "starting", "Creating the ogfn database");
    try {
      await runProcess(
        tool(this.pgRoot, "createdb"),
        ["-h", HOST, "-p", String(this.ports.postgres), "-U", "ogfn", "-O", "ogfn", "ogfn"],
        { timeoutMs: 30000, env: this.pgEnv(), onData: (text) => this.appendLog("postgres", text) }
      );
    } catch (error) {
      if (!/already exists/i.test(error.message)) throw error;
    }
  }

  async repairMigratedRolePassword() {
    const hba = path.join(this.dataDir, "pg_hba.conf");
    const sqlFile = path.join(this.userDataDir, `.migration-${crypto.randomUUID()}.sql`);
    let original = null;
    try {
      original = fs.readFileSync(hba, "utf8");
      const trust = [
        "# Nexium legacy migration (temporary)",
        "host all all 127.0.0.1/32 trust",
        "host all all ::1/128 trust",
        "",
      ].join("\n");
      fs.writeFileSync(hba, trust + original);
      const password = this.secrets.dbPassword.replace(/'/g, "''");
      fs.writeFileSync(sqlFile, `ALTER ROLE ogfn WITH PASSWORD '${password}';\n`, { mode: 0o600 });
      await runProcess(tool(this.pgRoot, "pg_ctl"), ["-D", this.dataDir, "reload"], {
        timeoutMs: 20000,
        env: this.pgEnv(),
      });
      await new Promise((resolve) => setTimeout(resolve, 750));
      await runProcess(
        tool(this.pgRoot, "psql"),
        ["-h", HOST, "-p", String(this.ports.postgres), "-U", "ogfn", "-d", "postgres", "-v", "ON_ERROR_STOP=1", "-f", sqlFile],
        { timeoutMs: 20000, env: { ...process.env, PGPASSWORD: "" } }
      );
      this.launcherLog("updated the migrated local database account for this installation");
    } finally {
      safeUnlink(sqlFile);
      this.legacyMigrated = false;
      if (original !== null) {
        try {
          fs.writeFileSync(hba, original);
          await runProcess(tool(this.pgRoot, "pg_ctl"), ["-D", this.dataDir, "reload"], {
            timeoutMs: 20000,
            env: this.pgEnv(),
          });
        } catch {
          // the restored-hba reload is best effort; the file content is correct
        }
      }
    }
  }

  backendEnv() {
    const env = { ...process.env };
    // Never inherit operator secrets into an end-user install.
    for (const key of [
      "ADMIN_BOOTSTRAP_EMAIL",
      "ADMIN_BOOTSTRAP_PASSWORD",
      "ADMIN_BOOTSTRAP_USERNAME",
      "DISCORD_BOT_TOKEN",
      "CLIENT_ID",
      "GUILD_ID",
      "CHANNEL_ID",
      "webhookId",
      "webhookToken",
      "reportingWebhookId",
      "reportingWebhookToken",
      "DATABASE_URL",
      "NODE_OPTIONS",
      "SHOP_WEBHOOK_URL",
    ]) {
      delete env[key];
    }

    Object.assign(env, {
      NODE_ENV: "production",
      HOST,
      PORT: String(this.ports.backend),
      DATABASE_URL: `postgres://ogfn:${encodeURIComponent(this.secrets.dbPassword)}@${HOST}:${this.ports.postgres}/ogfn`,
      CLIENT_SECRET: this.secrets.clientSecret,
      PLATFORM_JWT_SECRET: this.secrets.platformSecret,
      GAME_SERVER_API_KEY: this.secrets.gameServerKey,
      PUBLIC_BASE_URL: `http://${HOST}:${this.ports.backend}`,
      CORS_ORIGINS: `http://${HOST}:${this.ports.backend}`,
      XMPP_PORT: String(this.ports.xmpp),
      XMPP_HOST: HOST,
      MATCHMAKER_PORT: String(this.ports.matchmaker),
      MATCHMAKER_HOST: HOST,
      PUBLIC_XMPP_URL: `ws://${HOST}:${this.ports.xmpp}`,
      PUBLIC_MATCHMAKER_URL: `ws://${HOST}:${this.ports.matchmaker}`,
      isXmppEnabled: "true",
      COOKIE_SECURE: "false",
      TRUST_PROXY: "false",
      ACCESS_TOKEN_TTL: "20m",
      REFRESH_TOKEN_TTL_DAYS: "30",
      GAME_BUILD_VERSION: "12.50",
      GAME_BUILD_CL: "13137020",
      MIN_LAUNCHER_VERSION: "1.2.0",
      MIGRATIONS_DIR: this.migrationsDir,
      LOG_DIR: this.logsDir,
      ENABLE_LOGS: "true",
      OGFN_INSTANCE_ID: this.secrets.instanceId,
      OGFN_LOCAL_MODE: "true",
      // The local shop rotates at 12:00 Europe/London and announces itself.
      AutoRotate: "true",
    });

    if (this.shopWebhookUrl) env.SHOP_WEBHOOK_URL = String(this.shopWebhookUrl);

    if (this.discord.clientId) env.DISCORD_CLIENT_ID = String(this.discord.clientId);
    if (this.discord.clientSecret) env.DISCORD_CLIENT_SECRET = String(this.discord.clientSecret);
    if (this.discord.redirectUri) env.DISCORD_REDIRECT_URI = String(this.discord.redirectUri);
    if (this.discord.webRedirectUri) env.DISCORD_WEB_REDIRECT_URI = String(this.discord.webRedirectUri);

    if (this.electronNode) env.ELECTRON_RUN_AS_NODE = "1";
    else delete env.ELECTRON_RUN_AS_NODE;

    return env;
  }

  backendHealthUrl() {
    return `http://${HOST}:${this.ports.backend}/api/v1/health`;
  }

  async health() {
    try {
      const result = await httpJson(this.backendHealthUrl(), { timeoutMs: 3500 });
      if (result.ok && result.body?.service === "ogfn-backend") return result.body;
      return null;
    } catch {
      return null;
    }
  }

  async startBackend() {
    this.mark("backend", "starting", "Starting the Nexium backend");
    ensureDir(this.logsDir);

    if (await tcpCheck(this.ports.backend)) {
      const existing = await this.health();
      if (!existing) {
        throw new Error(
          `Port ${this.ports.backend} is already used by another program. Close it, or change the local backend port.`
        );
      }
      this.mark("backend", "ready", "Reusing a Nexium backend already running on this port", {
        pid: null,
        external: true,
        uptimeSeconds: existing.uptimeSeconds ?? null,
      });
      return;
    }

    const entry = path.join(this.backendDir, "dist", "index.js");
    if (!fs.existsSync(entry)) throw new Error(`Backend entry point missing: ${entry}`);

    const child = spawn(this.nodePath, [entry], {
      cwd: this.backendDir,
      env: this.backendEnv(),
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
    });
    this.backendChild = child;

    child.stdout?.on("data", (chunk) => this.appendLog("backend", chunk.toString()));
    child.stderr?.on("data", (chunk) => this.appendLog("backend", chunk.toString()));
    child.once("error", (error) => {
      this.appendLog("backend", `\n[launcher] spawn error: ${error.message}\n`);
      this.mark("backend", "error", `Could not start the backend: ${error.message}`);
    });
    child.once("exit", (code, signal) => {
      if (this.backendChild === child) this.backendChild = null;
      if (this.stopping) return;
      this.appendLog("backend", `\n[launcher] backend exited (code ${code}, signal ${signal})\n`);
      this.mark("backend", "error", `Backend exited unexpectedly (code ${code ?? "null"})`);
      if (this.autoRestart && this.restarts < 3) {
        this.restarts += 1;
        this.launcherLog(`Restarting backend (attempt ${this.restarts}/3)`);
        setTimeout(() => {
          if (this.stopping) return;
          void this.startBackend().catch((error) => {
            this.mark("backend", "error", error.message);
          });
        }, 1500 * this.restarts);
      }
    });

    const deadline = Date.now() + 90000;
    let lastDetail = "Waiting for the backend to answer";
    while (Date.now() < deadline) {
      if (this.stopping) throw new Error("Startup cancelled");
      const health = await this.health();
      if (health) {
        this.mark("backend", "ready", `Listening on ${HOST}:${this.ports.backend}`, {
          pid: child.pid,
          healthLatencyMs: health.database?.latencyMs ?? null,
          database: health.database?.ok !== false,
        });
        return;
      }
      if (!this.backendChild) {
        throw new Error(`The backend stopped during startup. See logs/backend.log.\n${tailFile(path.join(this.logsDir, "backend.log"), 10)}`);
      }
      lastDetail = "Waiting for the backend to answer";
      this.mark("backend", "starting", lastDetail);
      await sleep(600);
    }
    throw new Error("The backend did not become healthy within 90 seconds. See logs/backend.log.");
  }

  async probeGameServices() {
    this.mark("xmpp", "starting", "Waiting for the XMPP listener");
    this.mark("matchmaker", "starting", "Waiting for the matchmaker listener");

    const deadline = Date.now() + 20000;
    let xmpp = false;
    let matchmaker = false;
    while (Date.now() < deadline) {
      [xmpp, matchmaker] = await Promise.all([
        tcpCheck(this.ports.xmpp),
        tcpCheck(this.ports.matchmaker),
      ]);
      if (xmpp && matchmaker) break;
      await sleep(500);
    }

    this.mark(
      "xmpp",
      xmpp ? "ready" : "warning",
      xmpp ? `Listening on ${HOST}:${this.ports.xmpp}` : "XMPP listener did not open"
    );
    this.mark(
      "matchmaker",
      matchmaker ? "ready" : "warning",
      matchmaker ? `Listening on ${HOST}:${this.ports.matchmaker}` : "Matchmaker listener did not open"
    );
  }

  startWatchdog() {
    if (this.watchdog) clearInterval(this.watchdog);
    this.watchdog = setInterval(async () => {
      if (this.stopping) return;
      const health = await this.health();
      if (health) {
        this.services.backend.state = "ready";
        this.services.backend.healthLatencyMs = health.database?.latencyMs ?? null;
        this.services.xmpp.state = (await tcpCheck(this.ports.xmpp)) ? "ready" : "warning";
        this.services.matchmaker.state = (await tcpCheck(this.ports.matchmaker)) ? "ready" : "warning";
        this.emit();
        return;
      }
      if (this.services.backend.state === "ready") {
        this.mark("backend", "error", "Backend stopped responding; restarting it");
        try {
          this.services.backend.state = "starting";
          this.restarts += 1;
          await this.startBackend();
          if (this.services.backend.state === "ready") {
            this.lastError = null;
            this.restarts = 0;
          }
        } catch (error) {
          this.mark("backend", "error", error.message);
        }
      }
    }, 20000);
    this.watchdog.unref?.();
  }

  waitForPort(port, timeoutMs) {
    const deadline = Date.now() + timeoutMs;
    return (async () => {
      while (Date.now() < deadline) {
        if (await tcpCheck(port)) return true;
        await sleep(400);
      }
      return false;
    })();
  }

  waitReady(timeoutMs = 45000) {
    const deadline = Date.now() + timeoutMs;
    return (async () => {
      while (Date.now() < deadline) {
        if (this.overallState() === "ready") return this.snapshot();
        if (this.overallState() === "error") return this.snapshot();
        await sleep(500);
      }
      return this.snapshot();
    })();
  }

  async stop() {
    this.stopping = true;
    if (this.watchdog) {
      clearInterval(this.watchdog);
      this.watchdog = null;
    }

    const child = this.backendChild;
    this.backendChild = null;
    if (child && !child.killed) {
      this.mark("backend", "starting", "Stopping the backend");
      try {
        child.kill();
      } catch {
        // already gone
      }
      const exited = await Promise.race([
        new Promise((resolve) => child.once("exit", () => resolve(true))),
        sleep(6000).then(() => false),
      ]);
      if (!exited) {
        try {
          child.kill("SIGKILL");
        } catch {
          // ignore
        }
      }
    }

    for (const name of ["xmpp", "matchmaker"]) {
      this.services[name] = { ...this.services[name], state: "stopped", detail: "Stopped" };
    }

    if (
      this.pgRoot &&
      fs.existsSync(path.join(this.dataDir, "PG_VERSION")) &&
      fs.existsSync(path.join(this.dataDir, "postmaster.pid"))
    ) {
      this.mark("postgres", "starting", "Stopping PostgreSQL");
      try {
        await runProcess(
          tool(this.pgRoot, "pg_ctl"),
          ["-D", this.dataDir, "-m", "fast", "-w", "-t", "30", "stop"],
          { timeoutMs: 40000, env: this.pgEnv(), onData: (text) => this.appendLog("postgres", text) }
        );
      } catch (error) {
        this.launcherLog(`PostgreSQL stop reported: ${error.message}`);
      }
    }

    this.services = this.blankServices();
    this.startedAt = null;
    this.mark("backend", "stopped", "Stopped");
    this.launcherLog("Local stack stopped");
    return this.snapshot();
  }

  async restart() {
    await this.stop();
    this.stopping = false;
    return this.start();
  }

  logs(lines = 120) {
    return {
      backend: tailFile(path.join(this.logsDir, "backend.log"), lines),
      postgres: tailFile(path.join(this.logsDir, "postgres.log"), lines),
      launcher: tailFile(path.join(this.logsDir, "launcher.log"), lines),
    };
  }
}

module.exports = {
  DEFAULT_PORTS,
  HOST,
  LocalServiceManager,
  detectGameRedirect,
  resolveRedirectRuntime,
  findPostgresRoot,
  loadOrCreateSecrets,
  tcpCheck,
};
