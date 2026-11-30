const fs = require("fs");
const path = require("path");
const http = require("http");
const https = require("https");
const { spawn } = require("child_process");

const USER_AGENT =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36";

/**
 * Streams a mirror into `dest`. Progress includes a current speed and an ETA
 * derived from a smoothed transfer rate, so the library card can show an
 * honest hour/minute countdown instead of only a percentage.
 */
function downloadToFile(url, dest, options = {}) {
  const { onStart, onProgress } = options;
  const redirects = options.redirects || 0;
  return new Promise((resolve, reject) => {
    if (redirects > 5) return reject(new Error("Too many redirects"));
    const lib = url.startsWith("https") ? https : http;
    const req = lib.get(
      url,
      { headers: { "User-Agent": USER_AGENT, Accept: "*/*" } },
      (res) => {
        if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
          res.resume();
          return resolve(
            downloadToFile(new URL(res.headers.location, url).href, dest, {
              ...options,
              redirects: redirects + 1,
            })
          );
        }
        if (res.statusCode !== 200) {
          res.resume();
          return reject(new Error(`Server returned ${res.statusCode}`));
        }

        const total = parseInt(res.headers["content-length"] || "0", 10);
        const file = fs.createWriteStream(dest);
        if (onStart) onStart({ req, res, file });

        let received = 0;
        let lastEmit = Date.now();
        let lastBytes = 0;
        let smoothSpeed = 0;
        let lastDataAt = Date.now();
        const stallMs = 45000;
        const stallTimer = setInterval(() => {
          if (Date.now() - lastDataAt < stallMs) return;
          clearInterval(stallTimer);
          try {
            req.destroy();
          } catch {
            /* already closed */
          }
          try {
            file.close();
          } catch {
            /* already closed */
          }
          reject(new Error("Download stalled — trying next mirror…"));
        }, 5000);

        const emitProgress = (force = false) => {
          const now = Date.now();
          if (!force && now - lastEmit < 500) return;
          const elapsed = Math.max(0.001, (now - lastEmit) / 1000);
          const instant = Math.max(0, (received - lastBytes) / elapsed);
          smoothSpeed = smoothSpeed > 0 ? smoothSpeed * 0.72 + instant * 0.28 : instant;
          const remaining = Math.max(0, total - received);
          const etaSeconds =
            total > 0 && smoothSpeed > 1024 && remaining > 0
              ? Math.ceil(remaining / smoothSpeed)
              : null;
          if (onProgress) {
            onProgress({
              received,
              total,
              pct: total ? Math.min(100, Math.round((received / total) * 100)) : 0,
              speedBps: Math.round(smoothSpeed),
              etaSeconds,
            });
          }
          lastEmit = now;
          lastBytes = received;
        };

        res.on("data", (chunk) => {
          received += chunk.length;
          lastDataAt = Date.now();
          emitProgress();
        });

        res.pipe(file);
        file.on("finish", () => {
          clearInterval(stallTimer);
          emitProgress(true);
          file.close(() => resolve({ received, total }));
        });
        file.on("error", (err) => {
          clearInterval(stallTimer);
          reject(err);
        });
        res.on("error", (err) => {
          clearInterval(stallTimer);
          reject(err);
        });
        res.on("aborted", () => {
          clearInterval(stallTimer);
          reject(new Error("Download cancelled"));
        });
        emitProgress(true);
      }
    );
    req.on("error", reject);
    req.setTimeout(120000, () => {
      try {
        req.destroy();
      } catch {
        /* already closed */
      }
      reject(new Error("Connection timed out — trying next mirror…"));
    });
  });
}

function findSevenZip() {
  const installed = [
    "C:\\Program Files\\7-Zip\\7z.exe",
    "C:\\Program Files (x86)\\7-Zip\\7z.exe",
  ].find(fs.existsSync);
  if (installed) return installed;
  try {
    const bundled = require("7zip-bin").path7za;
    if (bundled && fs.existsSync(bundled)) return bundled;
  } catch {
    /* dependency unavailable in a source-only checkout */
  }
  return undefined;
}

function readFileHeader(filePath, len = 16) {
  const fd = fs.openSync(filePath, "r");
  const buf = Buffer.alloc(len);
  fs.readSync(fd, buf, 0, len, 0);
  fs.closeSync(fd);
  return buf;
}

function detectArchiveExt(buf) {
  if (buf.length >= 2 && buf[0] === 0x50 && buf[1] === 0x4b) return ".zip";
  if (buf.length >= 4 && buf.toString("ascii", 0, 4) === "Rar!") return ".rar";
  if (
    buf.length >= 6 &&
    buf[0] === 0x37 &&
    buf[1] === 0x7a &&
    buf[2] === 0xbc &&
    buf[3] === 0xaf &&
    buf[4] === 0x27 &&
    buf[5] === 0x1c
  ) {
    return ".7z";
  }
  const text = buf.toString("utf8", 0, Math.min(buf.length, 32)).trim().toLowerCase();
  if (text.startsWith("<!doctype") || text.startsWith("<html") || text.startsWith("<")) return null;
  return null;
}

function prepareDownloadedArchive(filePath) {
  const stat = fs.statSync(filePath);
  if (stat.size < 50 * 1024 * 1024) {
    fs.rmSync(filePath, { force: true });
    throw new Error("Download too small to be a full Fortnite build (mirror may be broken).");
  }
  const header = readFileHeader(filePath, 16);
  const detected = detectArchiveExt(header);
  if (!detected) {
    fs.rmSync(filePath, { force: true });
    throw new Error("Mirror returned a web page instead of a game archive.");
  }
  const current = path.extname(filePath).toLowerCase();
  if (current !== detected) {
    const fixed = filePath.slice(0, -current.length) + detected;
    fs.renameSync(filePath, fixed);
    return fixed;
  }
  return filePath;
}

function findExtractor(ext) {
  const sevenZip = findSevenZip();
  if (sevenZip) {
    return {
      cmd: sevenZip,
      args: (src, dest) => ["x", "-y", `-o${dest.endsWith("\\") ? dest : `${dest}\\`}`, src],
    };
  }
  if (ext === ".zip") {
    return { cmd: "tar", args: (src, dest) => ["-xf", src, "-C", dest] };
  }
  const unrar = [
    "C:\\Program Files\\WinRAR\\UnRAR.exe",
    "C:\\Program Files (x86)\\WinRAR\\UnRAR.exe",
  ].find(fs.existsSync);
  if (unrar) {
    return {
      cmd: unrar,
      args: (src, dest) => ["x", "-y", src, dest.endsWith("\\") ? dest : dest + "\\"],
    };
  }
  return null;
}

function extractArchive(archivePath, destDir, options = {}) {
  return new Promise((resolve, reject) => {
    const ext = path.extname(archivePath).toLowerCase();
    const extractor = findExtractor(ext);
    if (!extractor) {
      const hint =
        ext === ".7z" || ext === ".rar"
          ? "Install 7-Zip (https://www.7-zip.org/) to extract this build, then retry or use Locate."
          : `Install 7-Zip to extract this ${ext} archive, then retry or use Locate.`;
      return reject(new Error(hint));
    }
    const child = spawn(extractor.cmd, extractor.args(archivePath, destDir), {
      windowsHide: true,
    });
    if (options.onSpawn) options.onSpawn(child);
    let stderr = "";
    child.stderr.on("data", (chunk) => (stderr += chunk));
    child.on("error", reject);
    child.on("exit", (code) => {
      const message = stderr.trim();
      if (code === 0) return resolve();
      if (/unrecognized archive format/i.test(message)) {
        return reject(
          new Error("Download is not a valid archive — try Locate if you already have the build.")
        );
      }
      reject(new Error(message || `Extraction failed (code ${code})`));
    });
  });
}

module.exports = {
  downloadToFile,
  findSevenZip,
  detectArchiveExt,
  prepareDownloadedArchive,
  findExtractor,
  extractArchive,
};
