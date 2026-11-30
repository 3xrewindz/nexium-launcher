const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("ogfn", {
  // Window controls
  minimize: () => ipcRenderer.send("window:minimize"),
  close: () => ipcRenderer.send("window:close"),
  setZoom: (factor) => ipcRenderer.send("window:zoom", factor),

  // Config
  getConfig: () => ipcRenderer.invoke("config:get"),
  saveConfig: (partial) => ipcRenderer.invoke("config:save", partial),
  resolveAsset: (relPath) => ipcRenderer.invoke("asset:resolve", relPath),

  // Account (existing OGFN PostgreSQL accounts)
  auth: {
    status: () => ipcRenderer.invoke("ogfn:auth:status"),
    register: (payload) => ipcRenderer.invoke("ogfn:auth:register", payload),
    login: (payload) => ipcRenderer.invoke("ogfn:auth:login", payload),
    logout: () => ipcRenderer.invoke("ogfn:auth:logout"),
    refresh: () => ipcRenderer.invoke("ogfn:auth:refresh"),
    discord: () => ipcRenderer.invoke("ogfn:auth:discord"),
    discordStatus: () => ipcRenderer.invoke("ogfn:auth:discord-status"),
  },

  // Game
  pickGame: () => ipcRenderer.invoke("ogfn:build:pick"),
  autoDetectGame: () => ipcRenderer.invoke("ogfn:build:auto"),
  validateGame: (dir) => ipcRenderer.invoke("ogfn:build:validate", dir),
  launch: () => ipcRenderer.invoke("ogfn:launch"),
  killGame: () => ipcRenderer.invoke("ogfn:kill"),
  isGameRunning: () => ipcRenderer.invoke("game:running"),
  onGameState: (cb) => ipcRenderer.on("game:state", (_e, data) => cb(data)),

  // Account / cosmetics (read-only: the locker mirrors what the game owns)
  resolveAccount: () => ipcRenderer.invoke("account:resolve"),
  getOwnedCosmetics: () => ipcRenderer.invoke("ogfn:cosmetics:owned"),
  getCosmeticsCatalog: () => ipcRenderer.invoke("cosmetics:catalog"),

  // Matchmaking region (stored centrally on the website account)
  getRegion: () => ipcRenderer.invoke("ogfn:region:get"),
  setRegion: (region) => ipcRenderer.invoke("ogfn:region:set", region),
  listRegions: () => ipcRenderer.invoke("ogfn:regions:list"),

  // Version library
  addVersion: () => ipcRenderer.invoke("ogfn:build:pick"),
  installSeason: (season) => ipcRenderer.invoke("version:installSeason", season),
  downloadSeason: (season) => ipcRenderer.invoke("version:downloadSeason", season),
  importArchive: (season) => ipcRenderer.invoke("version:importArchive", season),
  cancelDownload: (seasonId) => ipcRenderer.invoke("version:cancelDownload", seasonId),
  onSeasonProgress: (cb) => ipcRenderer.on("season:progress", (_e, data) => cb(data)),
  openVersionFolder: (id) => ipcRenderer.invoke("version:openFolder", id),
  verifyVersion: (id) => ipcRenderer.invoke("version:verify", id),
  selectVersion: (id) => ipcRenderer.invoke("version:select", id),
  removeVersion: (id) => ipcRenderer.invoke("version:remove", id),

  // Backend / local services
  backendStatus: () => ipcRenderer.invoke("ogfn:status"),
  startBackend: () => ipcRenderer.invoke("ogfn:start"),
  servicesLogs: (lines) => ipcRenderer.invoke("ogfn:logs", lines),
  serverInfo: () => ipcRenderer.invoke("server:info"),
  onServices: (cb) => ipcRenderer.on("ogfn:services", (_e, data) => cb(data)),
  onUpdateProgress: (cb) => ipcRenderer.on("update:progress", (_e, data) => cb(data)),

  // Misc
  appInfo: () => ipcRenderer.invoke("app:info"),
  getAnnouncement: () => ipcRenderer.invoke("announcement:get"),
  openExternal: (url) => ipcRenderer.send("external:open", url),
  setDiscordView: (view) => ipcRenderer.send("discord:setView", view),

  // Game connection (bundled in-process redirect; no hosts or certificate)
  netStatus: () => ipcRenderer.invoke("ogfn:net:status"),
  setupNet: () => ipcRenderer.invoke("ogfn:net:setup"),
  manualSetupNet: () => ipcRenderer.invoke("ogfn:net:setup"),
  teardownNet: () => ipcRenderer.invoke("ogfn:net:teardown"),
});
