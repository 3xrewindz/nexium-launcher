const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
const { spawn } = require("child_process");

const CHECK_INTERVAL = 6 * 60 * 60 * 1000;
const FIRST_CHECK_DELAY = 8 * 1000;

function parseVersion(value) {
  const match = String(value || "").trim().match(/^(\d+)\.(\d+)\.(\d+)/);
  if (!match) return null;
  return match.slice(1, 4).map(Number);
}

function isNewer(remote, local) {
  const a = parseVersion(remote);
  const b = parseVersion(local);
  if (!a || !b) return false;
  for (let index = 0; index < 3; index += 1) {
    if (a[index] > b[index]) return true;
    if (a[index] < b[index]) return false;
  }
  return false;
}

function safeUrl(value) {
  try {
    const url = new URL(String(value || ""));
    if (url.protocol === "https:") return url.toString();
    if (url.protocol === "http:" && ["127.0.0.1", "localhost"].includes(url.hostname)) return url.toString();
  } catch {
    // invalid URL
  }
  return null;
}

async function readJson(url) {
  const response = await fetch(url, {
    headers: { Accept: "application/json", "User-Agent": "Nexium-Updater/1.0" },
    redirect: "follow",
    signal: AbortSignal.timeout(20_000),
  });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  if (!safeUrl(response.url)) throw new Error("Update feed redirected to an insecure URL");
  return response.json();
}

async function download(url, destination, onProgress) {
  const response = await fetch(url, {
    headers: { "User-Agent": "Nexium-Updater/1.0" },
    redirect: "follow",
    signal: AbortSignal.timeout(30 * 60 * 1000),
  });
  if (!response.ok) throw new Error(`Download returned HTTP ${response.status}`);
  if (!safeUrl(response.url)) throw new Error("Update download redirected to an insecure URL");
  if (!response.body) throw new Error("Download returned an empty body");

  const total = Number(response.headers.get("content-length") || 0);
  const file = fs.createWriteStream(destination);
  const hash = crypto.createHash("sha256");
  let received = 0;

  try {
    const reader = response.body.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      const chunk = Buffer.from(value);
      received += chunk.length;
      hash.update(chunk);
      if (!file.write(chunk)) {
        await new Promise((resolve) => file.once("drain", resolve));
      }
      if (onProgress && total > 0) onProgress(Math.min(1, received / total), received, total);
    }
  } finally {
    await new Promise((resolve, reject) => {
      file.end((error) => (error ? reject(error) : resolve()));
    });
  }

  return { sha256: hash.digest("hex"), size: received, expectedSize: total };
}

function initAutoUpdate({ app, dialog, getWindow, feedUrl, channel = "stable" }) {
  if (!app.isPackaged) return null;
  const endpoint = safeUrl(feedUrl);
  if (!endpoint) {
    console.log("[update] No update URL configured; skipping launcher update checks.");
    return null;
  }

  let running = false;
  let timer = null;

  async function check() {
    if (running) return;
    running = true;
    try {
      const payload = await readJson(endpoint);
      const release = payload?.release || payload;
      const version = String(release?.version || "").trim();
      const url = safeUrl(release?.download_url || release?.url);
      const sha256 = String(release?.sha256 || "").trim().toLowerCase();
      const currentVersion = app.getVersion();

      if (!version || !url) {
        console.log("[update] Release feed has no version or download URL.");
        return;
      }
      if (!sha256 || !/^[a-f0-9]{64}$/.test(sha256)) {
        console.log("[update] Release feed has no valid SHA-256; refusing the update.");
        return;
      }
      if (!isNewer(version, currentVersion)) return;

      const parent = getWindow();
      const notes = String(release?.notes || "").slice(0, 1200);
      const prompt = await dialog.showMessageBox(parent, {
        type: "info",
        title: "Nexium update available",
        message: `Nexium ${version} is ready to install.`,
        detail: `You are on ${currentVersion}.${notes ? `\n\n${notes}` : ""}`,
        buttons: ["Download update", "Later"],
        defaultId: 0,
        cancelId: 1,
        noLink: true,
      });
      if (prompt.response !== 0) return;

      const destination = path.join(app.getPath("temp"), `Nexium-Setup-${version}.exe`);
      const result = await download(url, destination, (percent) => {
        parent?.webContents?.send("update:progress", { percent, version });
      });

      if (sha256 && sha256 !== result.sha256) {
        fs.rmSync(destination, { force: true });
        await dialog.showMessageBox(parent, {
          type: "error",
          title: "Update verification failed",
          message: "The downloaded installer did not match the published SHA-256.",
          detail: "Nothing was installed. Try again later or download the launcher from the website.",
        });
        return;
      }

      const ready = await dialog.showMessageBox(parent, {
        type: "info",
        title: "Update ready",
        message: `Nexium ${version} downloaded and verified.`,
        detail: "The launcher will close, install the update and reopen. Save anything you need first.",
        buttons: ["Install and restart", "Later"],
        defaultId: 0,
        cancelId: 1,
        noLink: true,
      });
      if (ready.response !== 0) return;

      const updater = path.join(__dirname, "apply-update.ps1");
      if (fs.existsSync(updater)) {
        const child = spawn(
          "powershell.exe",
          [
            "-NoProfile",
            "-ExecutionPolicy",
            "Bypass",
            "-File",
            updater,
            destination,
            app.getPath("exe"),
            String(process.pid),
          ],
          { detached: true, stdio: "ignore", windowsHide: true }
        );
        child.unref();
      } else {
        const installer = spawn(destination, ["/S"], { detached: true, stdio: "ignore", windowsHide: true });
        installer.unref();
      }
      setTimeout(() => app.quit(), 400);
    } catch (error) {
      console.error(`[update] ${error.message}`);
    } finally {
      running = false;
    }
  }

  // Delay the first check so startup, the local stack and the window stay fast.
  setTimeout(check, FIRST_CHECK_DELAY).unref?.();
  timer = setInterval(check, CHECK_INTERVAL);
  timer.unref?.();
  return { check, stop: () => timer && clearInterval(timer) };
}

async function bootstrap({ app, feedUrl, onStatus = () => {} }) {
  if (!app.isPackaged) return { checked: false, updated: false };
  const endpoint = safeUrl(feedUrl);
  if (!endpoint) throw new Error("No valid launcher update feed is configured");

  onStatus("checking");
  const payload = await readJson(endpoint);
  const release = payload?.release || payload;
  const version = String(release?.version || "").trim();
  const url = safeUrl(release?.download_url || release?.url);
  const sha256 = String(release?.sha256 || "").trim().toLowerCase();
  if (!version || !url) throw new Error("The release feed is missing a version or download URL");
  if (!sha256 || !/^[a-f0-9]{64}$/.test(sha256)) throw new Error("The release feed is missing a valid SHA-256");
  if (!isNewer(version, app.getVersion())) return { checked: true, updated: false, version };

  const destination = path.join(app.getPath("temp"), `Nexium-Setup-${version}.exe`);
  onStatus("downloading", { version, percent: 0 });
  const result = await download(url, destination, (percent) => onStatus("downloading", { version, percent }));
  if (result.sha256 !== sha256) {
    fs.rmSync(destination, { force: true });
    throw new Error("The downloaded installer did not match the published SHA-256");
  }

  const updater = path.join(__dirname, "apply-update.ps1");
  if (!fs.existsSync(updater)) throw new Error("The updater helper is missing from this installation");
  onStatus("installing", { version });
  const child = spawn(
    "powershell.exe",
    [
      "-NoProfile",
      "-ExecutionPolicy",
      "Bypass",
      "-File",
      updater,
      destination,
      app.getPath("exe"),
      String(process.pid),
    ],
    { detached: true, stdio: "ignore", windowsHide: true }
  );
  child.unref();
  return { checked: true, updated: true, version };
}

module.exports = { initAutoUpdate, bootstrap, isNewer, parseVersion };
