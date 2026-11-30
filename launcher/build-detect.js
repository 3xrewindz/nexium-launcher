"use strict";

const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const { execFileSync } = require("node:child_process");

const EXPECTED = { version: "12.50", cl: "13137020" };
const SHIPPING_EXE = path.join(
  "FortniteGame",
  "Binaries",
  "Win64",
  "FortniteClient-Win64-Shipping.exe"
);

function isDir(target) {
  try {
    return fs.statSync(target).isDirectory();
  } catch {
    return false;
  }
}

function isFile(target) {
  try {
    return fs.statSync(target).isFile();
  } catch {
    return false;
  }
}

/**
 * Accepts the folder a player actually picks: either the install root that
 * contains FortniteGame, the wrapper that contains Fortnite/, or the
 * FortniteGame folder itself.
 */
function resolveInstallRoot(input) {
  if (!input) return null;
  const candidates = [];
  let base = path.resolve(String(input));

  // The launcher stores the executable the player selected. A Library verify
  // must accept that exact path, not only a folder, so walk up to the install
  // root before applying the folder checks.
  try {
    if (fs.statSync(base).isFile()) {
      base = path.dirname(base);
      for (let depth = 0; depth < 4; depth += 1) {
        if (isDir(path.join(base, "FortniteGame"))) return base;
        const parent = path.dirname(base);
        if (parent === base) break;
        base = parent;
      }
    }
  } catch {
    /* fall through to the folder checks */
  }

  const name = path.basename(base);

  if (name.toLowerCase().startsWith("fortnitegame")) candidates.push(path.dirname(base));
  candidates.push(
    base,
    path.join(base, "Fortnite"),
    path.join(base, "12.50-CL-13137020", "Fortnite"),
    path.join(base, "Fortnite v12.50", "Fortnite")
  );

  for (const candidate of candidates) {
    if (isDir(path.join(candidate, "FortniteGame")) && isDir(path.join(candidate, "Engine"))) {
      return candidate;
    }
  }
  for (const candidate of candidates) {
    if (isDir(path.join(candidate, "FortniteGame"))) return candidate;
  }
  return null;
}

function readExeVersion(exePath) {
  if (process.platform !== "win32" || !isFile(exePath)) return null;
  try {
    const command =
      "$v=(Get-Item -LiteralPath '" +
      exePath.replace(/'/g, "''") +
      "').VersionInfo; if ($v.FileVersion) { $v.FileVersion } elseif ($v.ProductVersion) { $v.ProductVersion }";
    const output = execFileSync("powershell", ["-NoProfile", "-NonInteractive", "-Command", command], {
      encoding: "utf8",
      timeout: 15000,
      windowsHide: true,
    }).trim();
    return output || null;
  } catch {
    return null;
  }
}

function countPaks(paksDir) {
  try {
    const files = fs.readdirSync(paksDir).filter((file) => file.toLowerCase().endsWith(".pak"));
    return files.length;
  } catch {
    return 0;
  }
}

function findServerRuntime(root) {
  const locations = [
    root,
    path.join(root, "FortniteGame", "Binaries", "Win64"),
    path.join(root, ".."),
  ];
  const wanted = ["Syndicate1040.dll", "lawinserver.exe", "Syndicate.dll"];
  const found = [];
  for (const location of locations) {
    for (const file of wanted) {
      if (isFile(path.join(location, file))) found.push(path.join(location, file));
    }
  }
  return found;
}

function validateInstallation(input) {
  const root = resolveInstallRoot(input);
  const checks = [];

  if (!root) {
    return {
      valid: false,
      root: null,
      executable: null,
      version: null,
      buildId: null,
      paks: 0,
      checks: [
        {
          id: "root",
          label: "Fortnite installation folder",
          ok: false,
          required: true,
          detail: "Select the folder that contains FortniteGame and Engine.",
        },
      ],
    };
  }

  const executable = path.join(root, SHIPPING_EXE);
  const paksDir = path.join(root, "FortniteGame", "Content", "Paks");
  const engineDir = path.join(root, "Engine");
  const paks = countPaks(paksDir);
  const version = readExeVersion(executable);
  const serverFiles = findServerRuntime(root);

  const identityText = `${root} ${version || ""}`;
  const identityMatch =
    identityText.includes(EXPECTED.cl) || identityText.includes(EXPECTED.version);

  checks.push({
    id: "root",
    label: "Fortnite installation folder",
    ok: true,
    required: true,
    detail: root,
  });
  checks.push({
    id: "executable",
    label: "FortniteClient-Win64-Shipping.exe",
    ok: isFile(executable),
    required: true,
    detail: isFile(executable) ? "Found" : `Missing at ${SHIPPING_EXE}`,
  });
  checks.push({
    id: "engine",
    label: "Unreal Engine runtime",
    ok: isDir(engineDir),
    required: true,
    detail: isDir(engineDir) ? "Engine folder present" : "Engine folder missing",
  });
  checks.push({
    id: "paks",
    label: "Game content packages",
    ok: paks > 0,
    required: true,
    detail: paks > 0 ? `${paks} .pak files` : "No .pak files in FortniteGame/Content/Paks",
  });
  checks.push({
    id: "build",
    label: `Build identity (${EXPECTED.version} / CL-${EXPECTED.cl})`,
    ok: identityMatch,
    required: false,
    detail: identityMatch
      ? version || `Matched from folder name`
      : version
      ? `Found ${version}; expected ${EXPECTED.version}`
      : "Executable has no version metadata and the folder name does not include the build id",
  });
  checks.push({
    id: "server-runtime",
    label: "Server runtime files",
    ok: serverFiles.length > 0,
    required: false,
    detail: serverFiles.length
      ? serverFiles.map((file) => path.basename(file)).join(", ")
      : "No Syndicate runtime DLL found; single-player listen sessions still work",
  });

  return {
    valid: checks.filter((check) => check.required).every((check) => check.ok),
    root,
    executable: isFile(executable) ? executable : null,
    version,
    buildId: identityMatch ? EXPECTED.cl : null,
    paks,
    serverFiles,
    checks,
  };
}

/** Common install locations, checked without walking entire drives. */
function candidateDirectories() {
  const list = [];
  const programFiles = process.env["ProgramFiles"] || "C:\\Program Files";
  const programFilesX86 = process.env["ProgramFiles(x86)"] || "C:\\Program Files (x86)";
  list.push(path.join(programFiles, "Epic Games", "Fortnite"));
  list.push(path.join(programFilesX86, "Epic Games", "Fortnite"));
  for (const drive of ["C:", "D:", "E:"]) {
    list.push(`${drive}\\Fortnite`);
    list.push(`${drive}\\Games\\Fortnite`);
    list.push(`${drive}\\Epic Games\\Fortnite`);
  }
  return list;
}

function autoDetect() {
  for (const candidate of candidateDirectories()) {
    const root = resolveInstallRoot(candidate);
    if (root) return validateInstallation(root);
  }
  return null;
}

function hashFile(filePath) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash("sha256");
    const stream = fs.createReadStream(filePath);
    stream.on("error", reject);
    stream.on("data", (chunk) => hash.update(chunk));
    stream.on("end", () => resolve(hash.digest("hex")));
  });
}

module.exports = {
  EXPECTED,
  SHIPPING_EXE,
  resolveInstallRoot,
  validateInstallation,
  readExeVersion,
  autoDetect,
  candidateDirectories,
  hashFile,
};
