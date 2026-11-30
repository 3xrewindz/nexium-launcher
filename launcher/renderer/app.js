const $ = (sel) => document.querySelector(sel);

function toast(msg, kind = "ok") {
  const el = $("#toast");
  el.textContent = msg;
  el.className = `toast show ${kind}`;
  setTimeout(() => (el.className = "toast"), 2800);
}

// ---- Window controls ----
$("#btnMin").addEventListener("click", () => window.ogfn.minimize());
$("#btnClose").addEventListener("click", () => window.ogfn.close());

$("#railKill").addEventListener("click", async () => {
  const btn = $("#railKill");
  btn.disabled = true;
  const r = await window.ogfn.killGame();
  btn.disabled = false;
  gameRunning = false;
  launchPending = false;
  toast(r.reason, r.ok || !r.wasRunning ? "ok" : "err");
  refreshLaunchBar();
  refreshAnnouncement();
});

let config = {};
const DEFAULT_DISCORD_INVITE = "discord.gg/NexiumFN";

// The community invite is configuration, never baked into the UI.
function discordInviteUrl(value = config.discordInvite) {
  const raw = String(value || "").trim() || DEFAULT_DISCORD_INVITE;
  const address = /^https?:\/\//i.test(raw) ? raw : `https://${raw}`;
  try {
    const parsed = new URL(address);
    const host = parsed.hostname.toLowerCase();
    if (host === "discord.gg" || host === "discord.com" || host === "www.discord.com") {
      return parsed.href;
    }
  } catch {
    /* fall through */
  }
  return `https://${DEFAULT_DISCORD_INVITE}`;
}
let launchPending = false;
let gameRunning = false;
let currentUser = null;

// ---- Background ----
// The background is shipped art and intentionally not user-changeable.
function applyBackground() {
  document.documentElement.style.setProperty("--stage-bg", 'url("custom-bg.webp")');
}

// Discord profile picture for any user object the backend returns.
function setAvatar(el, user, name) {
  if (!el) return;
  const raw = String(user?.avatarUrl || user?.avatar_url || "");
  const initial = (name || "N").trim().charAt(0).toUpperCase() || "N";
  el.textContent = "";
  el.classList.remove("has-img");
  if (!raw) {
    el.textContent = initial;
    return;
  }
  const img = document.createElement("img");
  img.alt = "";
  img.addEventListener("error", () => {
    el.classList.remove("has-img");
    el.textContent = initial;
  });
  img.src = raw;
  el.classList.add("has-img");
  el.appendChild(img);
}

// ---- Discord sign-in ----
// Accounts are Discord only: there is no separate email/password sign-in.
function authErrorMessage(error) {
  return String(error?.message || error || "Authentication failed")
    .replace(/^Error invoking remote method '[^']+':\s*/, "")
    .replace(/^Error:\s*/, "");
}

async function signInWithDiscord() {
  const button = $("#discordSignIn");
  const errorEl = $("#obError");
  errorEl.textContent = "";
  button.disabled = true;
  const original = button.innerHTML;
  button.textContent = "Waiting for Discord…";
  try {
    const result = await window.ogfn.auth.discord();
    if (!result?.ok || !result.user) {
      throw new Error(result?.reason || "Discord sign-in did not complete.");
    }
    currentUser = result.user;
    config = await window.ogfn.saveConfig({
      username: currentUser.username || currentUser.displayName || "",
      email: currentUser.email || "",
      tosAccepted: true,
    });
    if (result.offline) {
      toast(
        `Signed in as ${currentUser.displayName || currentUser.username}. Game services are offline — Play will retry them.`,
        "info"
      );
    } else {
      toast(`Signed in as ${currentUser.displayName || currentUser.username}`);
    }
    showLauncher();
  } catch (error) {
    errorEl.textContent = authErrorMessage(error);
  } finally {
    button.disabled = false;
    button.innerHTML = original;
  }
}

$("#discordSignIn").addEventListener("click", signInWithDiscord);
$("#signinHelp").addEventListener("click", () => {
  window.ogfn.openExternal(discordInviteUrl());
  toast("Opened the NexiumFN Discord — ask for help there.", "info");
});

$("#announceMore").addEventListener("click", () => switchView("changelog"));

// ---- Launcher ----
function showLauncher() {
  $("#onboarding").classList.add("hidden");
  $("#launcher").classList.remove("hidden");
  $("#setUsernameText").textContent = currentUser?.displayName || currentUser?.username || config.username || "Signed out";
  refreshAnnouncement();
  window.ogfn.isGameRunning().then((running) => {
    gameRunning = !!running;
    refreshLaunchBar();
  });
  // No automatic Season X discovery: this installation runs Chapter 2 Season 2,
  // so Play uses whichever build was linked in Library.
  refreshLaunchBar();
  setTimeout(maybeShowWelcome, 450);
}

// A one-time "you're in" panel per account, matching the Nexium welcome style.
function maybeShowWelcome() {
  const welcome = $("#welcome");
  if (!welcome) return;
  const key = `nexium.welcome.${currentUser?.accountId || currentUser?.username || config.username || "local"}`;
  try {
    if (localStorage.getItem(key)) return;
  } catch {
    /* storage can be unavailable; show it anyway */
  }
  $("#welcomeName").textContent = currentUser?.displayName || currentUser?.username || config.username || "player";
  const close = () => {
    welcome.classList.add("hidden");
    try {
      localStorage.setItem(key, "1");
    } catch {
      /* best effort */
    }
  };
  $("#welcomeClose").onclick = close;
  welcome.onclick = (event) => {
    if (event.target === welcome) close();
  };
  welcome.classList.remove("hidden");
}

function getSelectedSeasonMeta() {
  const id = config.selectedVersion;
  if (!id) return null;
  const version = (config.versions || []).find((v) => v.id === id);
  if (!version) return null;
  const season = (window.NEXIUM_SEASONS || []).find((s) => s.id === version.seasonId);
  return { version, season };
}

const ICON_DOWNLOAD = `
  <path d="M12 3v12" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>
  <path d="M8 11l4 4 4-4" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>
  <path d="M4 19h16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>`;
const ICON_PLAY = `
  <path d="M8 5.5v13l11-6.5-11-6.5z" fill="currentColor" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round"/>`;

function refreshLaunchBar() {
  const meta = getSelectedSeasonMeta();
  const subEl = $("#launchSub");
  const textEl = $("#launchText");
  const iconEl = document.querySelector("#launchBtn .play-dl-icon");
  const btn = $("#launchBtn");

  if (launchPending) {
    textEl.textContent = "Starting…";
    btn.disabled = true;
    return;
  }

  if (gameRunning) {
    if (meta?.season) {
      subEl.textContent = `v${meta.version.build || meta.season.build} - ${chapterLabel(meta.season.chapter)}`;
    }
    textEl.textContent = "Running";
    if (iconEl) iconEl.innerHTML = ICON_PLAY;
    btn.disabled = true;
    return;
  }

  btn.disabled = false;

  if (!meta?.season) {
    subEl.textContent = "Select a season in Library";
    textEl.textContent = "Download";
    if (iconEl) iconEl.innerHTML = ICON_DOWNLOAD;
    return;
  }

  const chLabel = chapterLabel(meta.season.chapter);
  subEl.textContent = `v${meta.version.build || meta.season.build} - ${chLabel}`;
  textEl.textContent = meta.version.verified ? "Play" : "Download";
  if (iconEl) iconEl.innerHTML = meta.version.verified ? ICON_PLAY : ICON_DOWNLOAD;
}

// ---- Central announcements and news ----
// The website is the only source. Nothing is presented as live when the
// central API is unavailable.
let contentCache = null;
let contentPromise = null;
let contentLoadedAt = 0;

function escapeHtml(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function contentDate(value) {
  const date = value ? new Date(value) : null;
  if (!date || Number.isNaN(date.getTime())) return "";
  return date.toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" });
}

async function loadContent(force = false) {
  if (!force && contentCache && Date.now() - contentLoadedAt < 45_000) {
    renderAnnouncement();
    renderNews();
    return contentCache;
  }
  if (contentPromise) return contentPromise;
  contentPromise = (async () => {
    try {
      const content = await window.ogfn.getAnnouncement();
      contentCache = content;
      contentLoadedAt = Date.now();
    } catch (error) {
      contentCache = {
        online: false,
        announcements: [],
        news: [],
        error: error?.message || "Announcements could not be loaded.",
      };
    } finally {
      contentPromise = null;
      renderAnnouncement();
      renderNews();
    }
    return contentCache;
  })();
  return contentPromise;
}

function refreshAnnouncement() {
  void loadContent();
}

function renderAnnouncement() {
  const titleEl = $("#announceTitle");
  const bodyEl = $("#announceBody");
  if (!titleEl || !bodyEl) return;
  const content = contentCache;
  if (!content) {
    titleEl.textContent = "Announcements";
    bodyEl.textContent = "Loading announcements…";
    return;
  }
  if (!content.online) {
    titleEl.textContent = "Announcements unavailable";
    bodyEl.textContent = "Could not reach the NexiumFN website. Check your connection and try again.";
    return;
  }
  if (content.maintenance) {
    titleEl.textContent = "Maintenance";
    bodyEl.textContent = content.maintenanceMessage || "NexiumFN is in maintenance mode. Check back shortly.";
    return;
  }
  const announcements = Array.isArray(content.announcements) ? content.announcements : [];
  if (!announcements.length) {
    titleEl.textContent = "Announcements";
    bodyEl.textContent = "No announcements yet. Check the News tab for updates.";
    return;
  }
  const latest = announcements[0];
  titleEl.textContent = latest.title || "Announcement";
  const extra = announcements.length > 1 ? ` · ${announcements.length} active` : "";
  bodyEl.textContent = `${latest.summary || latest.body || ""}${extra}`;
}

$("#launchBtn").addEventListener("click", async () => {
  const meta = getSelectedSeasonMeta();
  if (!meta?.version?.verified) {
    switchView("library");
    toast("Install and verify a season in Library first.");
    return;
  }

  launchPending = true;
  refreshLaunchBar();

  let r = await window.ogfn.launch();
  if (!r.ok && r.needsSetup) {
    toast("Setting up Fortnite connection… Watch for the Administrator prompt at the bottom of your screen.", "info");
    const setup = await window.ogfn.setupNet();
    if (setup.ok) {
      r = await window.ogfn.launch();
    } else {
      toast(setup.reason || "Setup cancelled.", "err");
      openSettings();
    }
  }

  launchPending = false;

  if (r.ok) {
    gameRunning = await window.ogfn.isGameRunning();
    toast("Fortnite is launching!");
  } else if (!r.needsSetup) {
    toast(r.reason, "err");
    if (/executable|version/i.test(r.reason)) switchView("library");
  }

  refreshLaunchBar();
  refreshAnnouncement();
});

window.ogfn.onGameState((state) => {
  gameRunning = !!state.running;
  launchPending = false;
  refreshLaunchBar();
  refreshAnnouncement();
});

// ---- Settings ----
async function refreshAbout() {
  const info = await window.ogfn.appInfo().catch(() => null);
  $("#aboutVersion").textContent = info
    ? `Version ${info.version} · ${info.platform}`
    : "Version 1.0.0";
}

const REGION_LABELS = { NAE: "NA East", NAW: "NA West", NAC: "NA Central", EU: "Europe" };

async function loadRegionSettings() {
  const select = $("#setRegion");
  const status = $("#regionStatus");
  if (!select || !status) return;
  status.textContent = "Checking the official server pools…";
  select.disabled = true;
  try {
    const [preference, availability] = await Promise.all([
      window.ogfn.getRegion(),
      window.ogfn.listRegions(),
    ]);
    const available = new Map((availability.regions || []).map((r) => [r.id, r]));
    const chosen = preference?.region || "NAE";
    select.innerHTML = Object.entries(REGION_LABELS)
      .map(([id, label]) => {
        const region = available.get(id);
        const online = Boolean(region?.available);
        const detail = !availability.ok
          ? "status unavailable"
          : online
            ? region.latencyMs != null
              ? `${region.latencyMs} ms`
              : "servers online"
            : "no servers online";
        return `<option value="${id}" ${online ? "" : "disabled"}>${label} — ${detail}</option>`;
      })
      .join("");
    if (![...select.options].some((o) => o.value === chosen)) {
      select.value = "NAE";
    } else {
      select.value = chosen;
    }
    const onlineCount = [...available.values()].filter((r) => r.available).length;
    if (!availability.ok) {
      status.textContent = `${availability.reason || "Game services are offline."} The selector will not invent a region.`;
    } else if (!onlineCount) {
      status.textContent = "No region has an online server right now. Matchmaking will not start until one does.";
    } else {
      status.textContent = `${REGION_LABELS[chosen]} selected · ${onlineCount} region${onlineCount === 1 ? "" : "s"} online. Ping is measured from this PC.`;
    }
  } catch (error) {
    status.textContent = error?.message || "Could not load region availability.";
  } finally {
    select.disabled = false;
  }
}

function openSettings() {
  const user = currentUser || {};
  const name = user.displayName || user.username || config.username || "Signed out";
  $("#setUsernameText").textContent = name;
  $("#setAccountId").textContent = user.accountId || user.email || "Local account";
  setAvatar($("#setAvatar"), user, name);
  $("#setDiscordPresence").checked = config.discordPresence !== false;
  $("#setMobileBuilds").checked = config.mobileBuilds === true;
  $("#setBubbleBuilds").checked = config.bubbleBuilds === true;
  const pct = Math.round((config.launcherScale || 1) * 100);
  $("#setScale").value = pct;
  $("#scaleValue").textContent = `${pct}%`;
  const meta = getSelectedSeasonMeta();
  $("#settingsBuild").textContent = meta?.version?.build
    ? `${meta.season?.label || "Fortnite"} · v${meta.version.build}`
    : "No build selected";
  refreshAbout();
  void loadRegionSettings();
  $("#settings").classList.remove("hidden");
}
function closeSettings() {
  $("#settings").classList.add("hidden");
}
// Settings apply immediately; there is no Save button.

$("#setDiscordPresence").addEventListener("change", async (e) => {
  config = await window.ogfn.saveConfig({ discordPresence: e.target.checked });
  toast(e.target.checked ? "Rich Presence enabled." : "Rich Presence disabled.");
});

// Gameplay tweaks are stored now; the game side is wired up once in-game
// support for them exists.
$("#setMobileBuilds").addEventListener("change", async (e) => {
  config = await window.ogfn.saveConfig({ mobileBuilds: e.target.checked });
  toast(e.target.checked ? "Mobile Builds on — saved for when in-game support lands." : "Mobile Builds off.");
});

$("#setBubbleBuilds").addEventListener("change", async (e) => {
  config = await window.ogfn.saveConfig({ bubbleBuilds: e.target.checked });
  toast(e.target.checked ? "Bubble Builds on — saved for when in-game support lands." : "Bubble Builds off.");
});

$("#setRegion")?.addEventListener("change", async (e) => {
  const region = e.target.value;
  const saved = await window.ogfn.setRegion(region);
  if (!saved.ok) {
    toast(saved.reason || "Could not save the region.", "err");
  } else {
    toast(`Matchmaking region set to ${REGION_LABELS[region] || region}.`);
  }
  void loadRegionSettings();
});

const scaleInput = $("#setScale");
scaleInput.addEventListener("input", () => {
  const pct = Number(scaleInput.value);
  $("#scaleValue").textContent = `${pct}%`;
  window.ogfn.setZoom(pct / 100);
});
scaleInput.addEventListener("change", async () => {
  const scale = Number(scaleInput.value) / 100;
  config = await window.ogfn.saveConfig({ launcherScale: scale });
  toast(`Launcher scale set to ${Math.round(scale * 100)}%.`);
});

$("#logoutBtn").addEventListener("click", async () => {
  await window.ogfn.auth.logout();
  closeSettings();
  location.reload();
});
$("#railSettings").addEventListener("click", openSettings);
$("#settingsClose").addEventListener("click", closeSettings);

$("#railDiscord").addEventListener("click", () => {
  window.ogfn.openExternal(discordInviteUrl());
});
$("#openCommunity").addEventListener("click", () => {
  window.ogfn.openExternal(discordInviteUrl());
});

// ---- Mods ----
function openMods() {
  const m = config.mods || {};
  $("#modEditOnRelease").checked = !!m.editOnRelease;
  $("#modInstantReset").checked = !!m.instantReset;
  $("#modSprintDefault").checked = !!m.sprintDefault;
  $("#modDisablePreEdit").checked = !!m.disablePreEdit;
  $("#mods").classList.remove("hidden");
}
$("#modsWrench").addEventListener("click", openMods);
$("#modsClose").addEventListener("click", () => $("#mods").classList.add("hidden"));
$("#modsSave").addEventListener("click", async () => {
  config = await window.ogfn.saveConfig({
    mods: {
      editOnRelease: $("#modEditOnRelease").checked,
      instantReset: $("#modInstantReset").checked,
      sprintDefault: $("#modSprintDefault").checked,
      disablePreEdit: $("#modDisablePreEdit").checked,
    },
  });
  $("#mods").classList.add("hidden");
  toast("Mods saved!");
});

// ---- Rail navigation ----
function switchView(view) {
  document.querySelectorAll(".rail-btn[data-view]").forEach((b) =>
    b.classList.toggle("active", b.dataset.view === view)
  );
  document.querySelectorAll(".stage-view").forEach((v) =>
    v.classList.toggle("active", v.id === `view-${view}`)
  );
  document.querySelector(".stage")?.classList.toggle("panel-active", view !== "home");
  window.ogfn?.setDiscordView?.(view);
  if (view === "home") {
    refreshAnnouncement();
    refreshLaunchBar();
  }
  if (view === "library") loadLibrary();
  if (view === "changelog") {
    void loadContent();
    renderNews();
  }
  if (view === "cosmetics") loadCosmetics();
}

document.querySelectorAll(".rail-btn[data-view]").forEach((b) =>
  b.addEventListener("click", () => switchView(b.dataset.view))
);

// ---- Library (season catalog) ----
let libraryChapter = "all";
// seasonId -> latest progress payload while a download is running
const seasonDownloads = new Map();

function versionForSeason(seasonId) {
  return (config.versions || []).find((v) => v.seasonId === seasonId);
}

function fmtBytes(n) {
  if (!n) return "0 MB";
  const gb = n / (1024 * 1024 * 1024);
  if (gb >= 1) return `${gb.toFixed(1)} GB`;
  return `${Math.round(n / (1024 * 1024))} MB`;
}

function chapterLabel(ch) {
  return `Chapter ${ch}`;
}

function seasonBadge(s) {
  if (s.chapter === 1 && s.season === 10) return "SX";
  if (s.chapter === 1 && s.season === 11) return "OG";
  if (s.id === "c2remix") return "Remix";
  return `C${s.chapter}S${s.season}`;
}

function seasonArt(s) {
  const artClass = s.chapter >= 2 ? "c2" : "c1";
  const artLabel = seasonBadge(s);
  if (s.icon) {
    return `<div class="season-art ${artClass} has-img"><img src="${s.icon}" alt="${artLabel}" loading="lazy" onerror="var p=this.parentElement;this.remove();p.classList.remove('has-img');p.textContent='${artLabel}'"></div>`;
  }
  return `<div class="season-art ${artClass}">${artLabel}</div>`;
}

let seasonIconsReady = false;
async function ensureSeasonIcons() {
  if (seasonIconsReady || !window.ogfn?.resolveAsset) return;
  const seasons = window.NEXIUM_SEASONS || [];
  await Promise.all(
    seasons.map(async (s) => {
      if (!s.icon || s.icon.startsWith("file:") || s.icon.startsWith("http")) return;
      const url = await window.ogfn.resolveAsset(s.icon);
      if (url) s.icon = url;
    })
  );
  seasonIconsReady = true;
}

function fmtEta(seconds) {
  if (!Number.isFinite(seconds) || seconds <= 0) return "";
  const total = Math.round(seconds);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const sec = total % 60;
  if (h > 0) return `${h}h ${m}m left`;
  if (m > 0) return `${m}m ${sec}s left`;
  return `${sec}s left`;
}

function renderSeasonCard(s) {
  const v = versionForSeason(s.id);
  const selected = v && config.selectedVersion === v.id;
  const installed = !!v;
  const verified = v?.verified;
  const dl = seasonDownloads.get(s.id);

  // Downloading state takes over the whole card body.
  if (dl) {
    const pct = dl.pct || 0;
    let phaseText = "Starting…";
    if (dl.phase === "downloading") {
      const speed = dl.speedBps ? ` · ${fmtBytes(dl.speedBps)}/s` : "";
      const eta = fmtEta(dl.etaSeconds);
      phaseText = `${fmtBytes(dl.received)} / ${dl.total ? fmtBytes(dl.total) : "?"}${speed}${eta ? ` · ${eta}` : ""}`;
    } else if (dl.phase === "extracting") phaseText = "Extracting files…";
    else if (dl.phase === "verifying") phaseText = "Verifying…";

    const indeterminate = dl.phase !== "downloading";
    return `<article class="season-card downloading" data-season="${s.id}">
      <div class="season-top">
        ${seasonArt(s)}
        <div class="season-meta">
          <div class="season-chapter">${chapterLabel(s.chapter)}</div>
          <div class="season-name">${s.label}</div>
          <div class="season-build">v${s.build}</div>
        </div>
      </div>
      <div class="dl-progress ${indeterminate ? "indeterminate" : ""}">
        <div class="dl-bar" style="width:${indeterminate ? 100 : pct}%"></div>
      </div>
      <div class="season-status status-pending"><span class="status-dot"></span>${phaseText}${dl.phase === "downloading" ? ` · ${pct}%` : ""}</div>
      <div class="season-actions">
        <button class="season-btn ghost" data-cancel="${s.id}">Cancel</button>
      </div>
    </article>`;
  }

  let status = "Not installed";
  let statusClass = "status-none";
  if (installed && verified) {
    const pakCount = Number(v.paks || 0);
    const detail = pakCount ? ` · ${pakCount.toLocaleString()} paks` : "";
    status = (selected ? "Ready · selected" : "Installed · verified") + detail;
    statusClass = selected ? "status-selected" : "status-ready";
  } else if (installed) {
    status = "Needs verification";
    statusClass = "status-pending";
  }

  let actions = "";
  if (!installed) {
    const canDownload = window.NEXIUM_SEASON_DOWNLOADS?.has(s.id);
    const manual = s.manualUrls?.length;
    if (canDownload) {
      actions = `
      <button class="season-btn primary" data-install="${s.id}">Download${s.sizeGB ? ` · ~${s.sizeGB} GB` : ""}</button>
      <button class="season-btn" data-import="${s.id}" title="Import a .zip, .rar or .7z build you already downloaded.">Import file</button>
      <button class="season-btn" data-locate="${s.id}" title="Point Nexium at an extracted build folder.">Locate</button>`;
    } else if (manual) {
      actions = `
      <button class="season-btn primary" data-manual="${s.id}" title="Open download page in your browser (~${s.sizeGB || "?"} GB)">Get build</button>
      <button class="season-btn" data-locate="${s.id}" title="After downloading, extract the build and point Nexium at the folder.">Locate</button>`;
    } else {
      actions = `
      <button class="season-btn primary" data-import="${s.id}" title="Import a .zip, .rar or .7z build you already downloaded.">Import file</button>
      <button class="season-btn" data-locate="${s.id}">Locate build</button>`;
    }
  } else if (!verified) {
    actions = `
      <button class="season-btn primary" data-verify="${v.id}">Verify</button>
      <button class="season-btn" data-open="${v.id}">Open folder</button>
      <button class="season-btn ghost" data-remove="${v.id}">Remove</button>`;
  } else {
    actions = selected
      ? `<button class="season-btn primary" disabled>Selected</button><button class="season-btn" data-open="${v.id}">Open folder</button>`
      : `<button class="season-btn primary" data-select="${v.id}">Select</button><button class="season-btn" data-open="${v.id}">Open folder</button><button class="season-btn ghost" data-remove="${v.id}">Remove</button>`;
  }

  return `<article class="season-card ${installed ? "installed" : ""} ${selected ? "selected" : ""}" data-season="${s.id}">
    <div class="season-top">
      ${seasonArt(s)}
      <div class="season-meta">
        <div class="season-chapter">${chapterLabel(s.chapter)}</div>
        <div class="season-name">${s.label}</div>
        <div class="season-build">v${v?.build || s.build}</div>
      </div>
    </div>
    <div class="season-status ${statusClass}"><span class="status-dot"></span>${status}</div>
    <div class="season-actions">${actions}</div>
  </article>`;
}

async function loadLibrary() {
  await ensureSeasonIcons();
  const seasons = window.NEXIUM_SEASONS || [];
  // This installation runs Chapter 2 Season 2 (12.50), installed from the
  // user's own extracted build, so that is the only season shown here.
  const filtered = seasons.filter((s) => s.id === "c2s2");
  libraryChapter = "all";
  $("#seasonGrid").innerHTML = filtered.map(renderSeasonCard).join("");

  $("#seasonGrid").querySelectorAll("[data-manual]").forEach((btn) =>
    btn.addEventListener("click", () => {
      const season = seasons.find((x) => x.id === btn.dataset.manual);
      if (!season?.manualUrls?.length) return;
      const pick = season.manualUrls[0];
      window.ogfn.openExternal(pick.url);
      const alt = season.manualUrls[1];
      toast(
        alt
          ? `Opened ${pick.label} — download v${season.build}, extract, then Locate. If that link fails, try ${alt.label}.`
          : `Opened ${pick.label} — download v${season.build}, extract, then Locate.`
      );
    })
  );

  $("#seasonGrid").querySelectorAll("[data-install]").forEach((btn) =>
    btn.addEventListener("click", async () => {
      const season = seasons.find((x) => x.id === btn.dataset.install);
      if (!season) return;
      seasonDownloads.set(season.id, { phase: "starting", pct: 0 });
      loadLibrary();
      toast(`Downloading ${season.label} — keep the launcher open.`);
      const r = await window.ogfn.downloadSeason(season);
      seasonDownloads.delete(season.id);
      config = await window.ogfn.getConfig();
      loadLibrary();
      refreshLaunchBar();
      if (r.ok) toast(`${season.label} installed and ready to play!`);
      else if (r.cancelled) toast("Download cancelled.");
      else toast(`${r.reason || "Download failed"} — try Locate if you already have the build.`, "err");
    })
  );

  $("#seasonGrid").querySelectorAll("[data-locate]").forEach((btn) =>
    btn.addEventListener("click", async () => {
      const season = seasons.find((x) => x.id === btn.dataset.locate);
      if (!season) return;
      const r = await window.ogfn.installSeason(season);
      config = await window.ogfn.getConfig();
      loadLibrary();
      refreshLaunchBar();
      if (r.cancelled) toast("Install folder opened — add your build, then click Verify.");
      else if (r.ok && r.verified) toast(`${season.label} linked and selected!`);
      else if (r.ok) toast("Folder linked — drop in your build files, then Verify.");
      else toast(r.reason || "Failed to link folder", "err");
    })
  );

  $("#seasonGrid").querySelectorAll("[data-import]").forEach((btn) =>
    btn.addEventListener("click", async () => {
      const season = seasons.find((x) => x.id === btn.dataset.import);
      if (!season) return;
      seasonDownloads.set(season.id, { phase: "extracting", pct: 0 });
      loadLibrary();
      toast(`Importing ${season.label} — extracting the archive now.`);
      const r = await window.ogfn.importArchive(season);
      seasonDownloads.delete(season.id);
      config = await window.ogfn.getConfig();
      loadLibrary();
      refreshLaunchBar();
      if (r.ok) toast(`${season.label} imported, verified and selected!`);
      else if (r.cancelled) toast("Import cancelled.");
      else toast(r.reason || "Import failed", "err");
    })
  );

  $("#seasonGrid").querySelectorAll("[data-cancel]").forEach((btn) =>
    btn.addEventListener("click", () => window.ogfn.cancelDownload(btn.dataset.cancel))
  );

  $("#seasonGrid").querySelectorAll("[data-verify]").forEach((btn) =>
    btn.addEventListener("click", async () => {
      const r = await window.ogfn.verifyVersion(btn.dataset.verify);
      config = await window.ogfn.getConfig();
      const v = (config.versions || []).find((x) => x.id === btn.dataset.verify);
      if (r.ok && v) await window.ogfn.selectVersion(v.id);
      config = await window.ogfn.getConfig();
      loadLibrary();
      refreshLaunchBar();
      toast(r.ok ? r.reason || "Verified and selected!" : r.reason || "Verification failed.", r.ok ? "ok" : "err");
    })
  );

  $("#seasonGrid").querySelectorAll("[data-select]").forEach((btn) =>
    btn.addEventListener("click", async () => {
      await window.ogfn.selectVersion(btn.dataset.select);
      config = await window.ogfn.getConfig();
      loadLibrary();
      refreshLaunchBar();
      toast("Season selected!");
    })
  );

  $("#seasonGrid").querySelectorAll("[data-open]").forEach((btn) =>
    btn.addEventListener("click", () => window.ogfn.openVersionFolder(btn.dataset.open))
  );

  $("#seasonGrid").querySelectorAll("[data-remove]").forEach((btn) =>
    btn.addEventListener("click", async () => {
      await window.ogfn.removeVersion(btn.dataset.remove);
      config = await window.ogfn.getConfig();
      loadLibrary();
      refreshLaunchBar();
      toast("Removed from library.");
    })
  );
}

document.querySelectorAll(".chapter-tab").forEach((tab) =>
  tab.addEventListener("click", () => {
    document.querySelectorAll(".chapter-tab").forEach((t) => t.classList.remove("active"));
    tab.classList.add("active");
    libraryChapter = tab.dataset.chapter;
    loadLibrary();
  })
);

// Live download progress from the main process. Update the card in place so
// the whole grid doesn't re-render (which would kill button focus).
window.ogfn.onSeasonProgress((data) => {
  if (["done", "error", "cancelled"].includes(data.phase)) {
    seasonDownloads.delete(data.seasonId);
    return;
  }
  seasonDownloads.set(data.seasonId, data);

  const card = document.querySelector(`.season-card[data-season="${data.seasonId}"]`);
  if (!card || !card.classList.contains("downloading")) {
    if ($("#view-library").classList.contains("active")) loadLibrary();
    return;
  }

  const bar = card.querySelector(".dl-bar");
  const wrap = card.querySelector(".dl-progress");
  const statusEl = card.querySelector(".season-status");
  const indeterminate = data.phase !== "downloading";
  if (wrap) wrap.classList.toggle("indeterminate", indeterminate);
  if (bar) bar.style.width = indeterminate ? "100%" : `${data.pct || 0}%`;
  if (statusEl) {
    let phaseText = "Starting…";
    if (data.phase === "downloading") {
      const speed = data.speedBps ? ` · ${fmtBytes(data.speedBps)}/s` : "";
      const eta = fmtEta(data.etaSeconds);
      phaseText = `${fmtBytes(data.received)} / ${data.total ? fmtBytes(data.total) : "?"}${speed}${eta ? ` · ${eta}` : ""} · ${data.pct || 0}%`;
    } else if (data.phase === "extracting") phaseText = "Extracting files…";
    else if (data.phase === "verifying") phaseText = "Verifying…";
    statusEl.innerHTML = `<span class="status-dot"></span>${phaseText}`;
  }
});

// ---- Central news / announcements view ----
function renderNews() {
  const list = $("#changelogList");
  if (!list) return;
  const content = contentCache;
  if (!content) {
    list.innerHTML = '<div class="news-empty">Loading news…</div>';
    return;
  }
  if (!content.online) {
    list.innerHTML =
      '<div class="news-empty"><b>News unavailable</b><p>The NexiumFN website could not be reached. Nothing is cached as live here.</p></div>';
    return;
  }
  const announcements = Array.isArray(content.announcements) ? content.announcements : [];
  const news = Array.isArray(content.news) ? content.news : [];
  const cards = [];
  for (const item of announcements) {
    cards.push(`
      <article class="news-card">
        <div class="news-card-head">
          <h3>${escapeHtml(item.title || "Announcement")}</h3>
          <span class="news-ver">${escapeHtml(contentDate(item.publishedAt))}</span>
        </div>
        ${item.image ? `<img class="news-cover" src="${escapeHtml(item.image)}" alt="" loading="lazy" onerror="this.remove()" />` : ""}
        <p class="news-summary">${escapeHtml(item.summary || item.body || "")}</p>
      </article>`);
  }
  for (const item of news) {
    cards.push(`
      <article class="news-card">
        <div class="news-card-head">
          <h3>${escapeHtml(item.title || "News")}</h3>
          <span class="news-ver">${escapeHtml(contentDate(item.publishedAt))}</span>
        </div>
        ${item.image ? `<img class="news-cover" src="${escapeHtml(item.image)}" alt="" loading="lazy" onerror="this.remove()" />` : ""}
        <p class="news-summary">${escapeHtml(item.excerpt || item.body || "")}</p>
      </article>`);
  }
  list.innerHTML = cards.length
    ? cards.join("")
    : '<div class="news-empty"><b>No posts yet</b><p>Published announcements and news from the NexiumFN website will appear here.</p></div>';
}

// ---- Cosmetics view (full catalog: C1 S1 → C2 S4) ----
let cosFilter = "all";
let cosSeasonFilter = "all";
let cosSearchQuery = "";
let cosCatalog = null;
let cosCatalogLoading = false;
let cosOwned = null;

function seasonLabel(ch, s) {
  if (ch === 1 && s === 10) return "Chapter 1 · Season X";
  if (ch === 1 && s === 11) return "Chapter 1 · OG";
  if (s === 9 && ch === 2) return "Chapter 2 · Remix";
  return `Chapter ${ch} · Season ${s}`;
}

function buildSeasonOptions(items) {
  const seen = new Set();
  const opts = ['<option value="all">All seasons (Ch1 → Ch5)</option>'];
  for (const c of items) {
    const key = `${c.chapter}-${c.season}`;
    if (seen.has(key)) continue;
    seen.add(key);
    opts.push(`<option value="${key}">${seasonLabel(c.chapter, c.season)}</option>`);
  }
  $("#cosSeason").innerHTML = opts.join("");
}

function filteredCosmetics() {
  if (!cosCatalog || !cosOwned) return [];
  // The locker is a mirror of the account, never a catalogue to grant from.
  let items = cosCatalog.filter((c) => cosOwned.has(String(c.templateId).toLowerCase()));
  if (cosFilter !== "all") items = items.filter((c) => c.type === cosFilter);
  if (cosSeasonFilter !== "all") {
    const [ch, s] = cosSeasonFilter.split("-").map(Number);
    items = items.filter((c) => c.chapter === ch && c.season === s);
  }
  if (cosSearchQuery) {
    const q = cosSearchQuery.toLowerCase();
    items = items.filter((c) => c.name.toLowerCase().includes(q));
  }
  return items;
}

function renderCosCard(c) {
  return `<div class="cos-card" title="${c.name} · ${seasonLabel(c.chapter, c.season)}">
    <div class="cos-img-wrap">
      <img class="cos-img" src="${c.icon}" alt="${c.name}" loading="lazy"
        onerror="this.style.opacity='0.3'" />
    </div>
    <span class="cos-name">${c.name}</span>
    <span class="cos-rarity">${c.rarity}</span>
    <span class="cos-type">${c.type}</span>
  </div>`;
}

function renderCosGrid() {
  const items = filteredCosmetics();
  $("#cosCount").textContent = `${items.length.toLocaleString()} owned cosmetic${items.length === 1 ? "" : "s"}`;
  $("#cosGrid").innerHTML = items.length
    ? items.map(renderCosCard).join("")
    : `<p class="cos-loading">No owned cosmetics match your filters.</p>`;
}

async function ensureCosCatalog() {
  if (cosCatalog) return true;
  if (cosCatalogLoading) return false;
  cosCatalogLoading = true;
  $("#cosLoading").classList.remove("hidden");
  $("#cosGrid").innerHTML = "";

  const r = await window.ogfn.getCosmeticsCatalog();
  cosCatalogLoading = false;
  $("#cosLoading").classList.add("hidden");

  if (!r.ok) {
    $("#cosCount").textContent = r.reason || "Failed to load";
    return false;
  }
  cosCatalog = r.items;
  buildSeasonOptions(cosCatalog);
  return true;
}

async function loadCosmetics() {
  const id = currentUser?.accountId || (await window.ogfn.resolveAccount());
  $("#cosAccount").textContent = id ? id.slice(0, 16) + "…" : "not signed in";

  const owned = await window.ogfn.getOwnedCosmetics();
  if (!owned?.ok) {
    cosOwned = null;
    $("#cosCount").textContent = "Locker unavailable";
    $("#cosGrid").innerHTML = `<p class="cos-loading">${owned?.reason || "Connect to the Nexium game services to see your locker."}</p>`;
    return;
  }
  cosOwned = new Set((owned.owned || []).map((id) => String(id).toLowerCase()));

  if (!(await ensureCosCatalog())) return;
  renderCosGrid();
}

document.querySelectorAll(".cos-tab").forEach((tab) =>
  tab.addEventListener("click", () => {
    document.querySelectorAll(".cos-tab").forEach((t) => t.classList.remove("active"));
    tab.classList.add("active");
    cosFilter = tab.dataset.type;
    renderCosGrid();
  })
);

$("#cosSeason").addEventListener("change", (e) => {
  cosSeasonFilter = e.target.value;
  renderCosGrid();
});

let cosSearchTimer;
$("#cosSearch").addEventListener("input", (e) => {
  clearTimeout(cosSearchTimer);
  cosSearchTimer = setTimeout(() => {
    cosSearchQuery = e.target.value.trim();
    renderCosGrid();
  }, 200);
});

// ---- Boot ----
const bootEl = $("#boot");

function setBootStatus(text) {
  const el = $("#bootStatus");
  if (el) el.textContent = text;
}

function hideBoot() {
  if (!bootEl || bootEl.classList.contains("done")) return;
  bootEl.classList.add("done");
  setTimeout(() => bootEl.classList.add("hidden"), 450);
}

window.ogfn.onServices((status) => {
  if (!status) return;
  if (status.ready) setBootStatus("Ready");
  else if (status.error) setBootStatus("Nexium services need attention");
  else setBootStatus("Connecting to Nexium services…");
});

(async function init() {
  config = await window.ogfn.getConfig();
  applyBackground();
  void loadContent(true);
  setBootStatus("Connecting to Nexium services…");

  // A loading screen must never become a dead end.
  const bootGuard = setTimeout(hideBoot, 30000);

  try {
    const session = await window.ogfn.auth.status();
    if (session?.user) {
      currentUser = session.user;
      config = await window.ogfn.saveConfig({ username: currentUser.username, email: currentUser.email });
      showLauncher();
    } else {
      $("#onboarding").classList.remove("hidden");
      refreshLaunchBar();
    }
  } catch (error) {
    $("#onboarding").classList.remove("hidden");
    refreshLaunchBar();
    toast("Nexium services did not answer. Check your connection and try again.", "err");
  } finally {
    clearTimeout(bootGuard);
    hideBoot();
  }

  // Keep the announcement/status fresh.
  setInterval(() => {
    if (!$("#launcher").classList.contains("hidden")) void loadContent(true);
  }, 60_000);
})();
