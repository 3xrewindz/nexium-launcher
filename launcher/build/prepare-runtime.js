#!/usr/bin/env node
"use strict";

/**
 * Stages everything the launcher needs to run the project locally:
 *
 *   build/runtime/backend    backend dist + production node_modules
 *   build/runtime/database   SQL migrations
 *   build/runtime/pgsql      PostgreSQL bin/lib/share (redistributable)
 *
 * Deliberately excluded: backend/config/.env, logs, tests, .pgdata and every
 * secret. A packaged install generates its own database password and JWT
 * secrets on first run.
 */

const fs = require("node:fs");
const path = require("node:path");

const launcherDir = path.resolve(__dirname, "..");
const projectRoot = path.resolve(launcherDir, "..");
const runtimeDir = path.join(__dirname, "runtime");

function log(message) {
  process.stdout.write(`[prepare-runtime] ${message}\n`);
}

function reset(dir) {
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
}

function sizeOf(dir) {
  let total = 0;
  const stack = [dir];
  while (stack.length) {
    const current = stack.pop();
    let entries;
    try {
      entries = fs.readdirSync(current, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      const full = path.join(current, entry.name);
      try {
        const stat = fs.lstatSync(full);
        if (stat.isDirectory()) stack.push(full);
        else if (stat.isFile()) total += stat.size;
      } catch {
        // skip unreadable entries
      }
    }
  }
  return total;
}

function copyTree(source, destination, options = {}) {
  if (!fs.existsSync(source)) throw new Error(`Missing required path: ${source}`);
  fs.mkdirSync(destination, { recursive: true });
  fs.cpSync(source, destination, {
    recursive: true,
    dereference: true,
    filter: (from) => {
      const relative = path.relative(source, from);
      if (!relative) return true;
      const parts = relative.split(path.sep);
      if (options.exclude?.some((name) => parts.includes(name))) return false;
      return true;
    },
  });
}

function findPostgresRoot() {
  if (process.env.OGFN_PGSQL_DIR) {
    const candidate = path.resolve(process.env.OGFN_PGSQL_DIR);
    if (fs.existsSync(path.join(candidate, "bin", "initdb.exe"))) return candidate;
    throw new Error(`OGFN_PGSQL_DIR does not contain bin/initdb.exe: ${candidate}`);
  }

  const bases = [
    path.join(process.env.ProgramFiles || "C:\\Program Files", "PostgreSQL"),
    path.join(process.env["ProgramFiles(x86)"] || "C:\\Program Files (x86)", "PostgreSQL"),
    "C:\\PostgreSQL",
  ];

  for (const base of bases) {
    let versions = [];
    try {
      versions = fs
        .readdirSync(base, { withFileTypes: true })
        .filter((entry) => entry.isDirectory())
        .map((entry) => entry.name)
        .sort((a, b) => b.localeCompare(a, undefined, { numeric: true }));
    } catch {
      continue;
    }
    for (const version of versions) {
      const candidate = path.join(base, version);
      if (fs.existsSync(path.join(candidate, "bin", "initdb.exe"))) return candidate;
    }
  }

  throw new Error(
    "PostgreSQL was not found. Install PostgreSQL 16+ or set OGFN_PGSQL_DIR to its installation folder."
  );
}

function stageBackend() {
  log("staging backend dist, package metadata and node_modules");
  const backendSource = path.join(projectRoot, "backend");
  const backendTarget = path.join(runtimeDir, "backend");

  copyTree(path.join(backendSource, "dist"), path.join(backendTarget, "dist"));
  fs.copyFileSync(path.join(backendSource, "package.json"), path.join(backendTarget, "package.json"));
  fs.copyFileSync(path.join(projectRoot, "LICENSE"), path.join(backendTarget, "LICENSE"));

  const modulesSource = path.join(backendSource, "node_modules");
  const modulesTarget = path.join(backendTarget, "node_modules");
  log("copying backend node_modules (dereferencing local workspace links)");
  copyTree(modulesSource, modulesTarget, { exclude: [".cache", "@ogfn"] });

  // @ogfn/arena is a workspace symlink in development. Ship the compiled
  // package as a real directory so npm/pnpm link details never matter.
  const arenaTarget = path.join(modulesTarget, "@ogfn", "arena");
  fs.mkdirSync(arenaTarget, { recursive: true });
  copyTree(path.join(projectRoot, "arena", "dist"), path.join(arenaTarget, "dist"));
  fs.copyFileSync(path.join(projectRoot, "arena", "package.json"), path.join(arenaTarget, "package.json"));

  // Fail loudly if the native canvas binding is missing: the backend imports
  // it for storefront images and would otherwise crash after packaging.
  const canvas = path.join(modulesTarget, "@napi-rs", "canvas-win32-x64-msvc");
  if (!fs.existsSync(canvas)) {
    throw new Error("The Windows @napi-rs/canvas binary is missing from backend/node_modules");
  }

  const migrationsTarget = path.join(runtimeDir, "database", "migrations");
  copyTree(path.join(projectRoot, "database", "migrations"), migrationsTarget);

  return { backendTarget, migrationsTarget };
}

function stagePostgres() {
  const root = findPostgresRoot();
  log(`staging PostgreSQL runtime from ${root}`);
  const target = path.join(runtimeDir, "pgsql");

  for (const folder of ["bin", "lib", "share"]) {
    copyTree(path.join(root, folder), path.join(target, folder), {
      exclude: ["pgxs", "pkgconfig", "doc", "man"],
    });
  }

  const license = path.join(root, "server_license.txt");
  if (fs.existsSync(license)) {
    fs.copyFileSync(license, path.join(target, "SERVER_LICENSE.txt"));
  } else {
    fs.writeFileSync(
      path.join(target, "SERVER_LICENSE.txt"),
      "PostgreSQL is distributed under the PostgreSQL License. See https://www.postgresql.org/about/licence/\n"
    );
  }

  return target;
}

function main() {
  if (!fs.existsSync(path.join(projectRoot, "backend", "dist", "index.js"))) {
    throw new Error("Build the backend first: cd backend && npm run build");
  }
  if (!fs.existsSync(path.join(projectRoot, "launcher", "renderer", "index.html"))) {
    throw new Error("The Nexium renderer is missing: launcher/renderer/index.html");
  }

  reset(runtimeDir);
  const backend = stageBackend();
  const pgsql = stagePostgres();

  const manifest = {
    createdAt: new Date().toISOString(),
    backend: backend.backendTarget,
    migrations: backend.migrationsTarget,
    pgsql,
    sizesMb: {
      backend: Math.round(sizeOf(backend.backendTarget) / 1024 / 1024),
      database: Math.round(sizeOf(path.join(runtimeDir, "database")) / 1024 / 1024),
      pgsql: Math.round(sizeOf(pgsql) / 1024 / 1024),
    },
  };
  fs.writeFileSync(path.join(runtimeDir, "manifest.json"), JSON.stringify(manifest, null, 2));
  log(`staged ${JSON.stringify(manifest.sizesMb)} (total runtime)`);
}

try {
  main();
} catch (error) {
  console.error(`[prepare-runtime] ${error.message}`);
  process.exit(1);
}
