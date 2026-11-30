"use strict";

const fs = require("node:fs");
const path = require("node:path");

/**
 * Refresh tokens are only ever written with Electron's OS-backed
 * safeStorage (DPAPI on Windows). If encryption is unavailable the token
 * stays in memory for the session instead of being stored in plain text.
 */
function createTokenStore({ dir, safeStorage, fileName = "session.bin" }) {
  const file = path.join(dir, fileName);
  let memory = null;

  function encryptionAvailable() {
    try {
      return Boolean(safeStorage && safeStorage.isEncryptionAvailable());
    } catch {
      return false;
    }
  }

  function save(token) {
    if (!token) {
      clear();
      return false;
    }
    if (!encryptionAvailable()) {
      memory = token;
      return false;
    }
    fs.mkdirSync(dir, { recursive: true });
    const encrypted = safeStorage.encryptString(token);
    fs.writeFileSync(file, encrypted, { mode: 0o600 });
    memory = token;
    return true;
  }

  function load() {
    if (memory) return memory;
    if (!encryptionAvailable()) return null;
    try {
      const encrypted = fs.readFileSync(file);
      memory = safeStorage.decryptString(encrypted);
      return memory;
    } catch {
      return null;
    }
  }

  function clear() {
    memory = null;
    try {
      fs.rmSync(file, { force: true });
    } catch {
      // Nothing to remove.
    }
  }

  return { save, load, clear, encryptionAvailable };
}

module.exports = { createTokenStore };
