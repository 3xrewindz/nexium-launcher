"use strict";

const fs = require("node:fs");
const path = require("node:path");

/**
 * electron-builder's built-in executable editor downloads a winCodeSign
 * archive containing macOS symlinks, which cannot be unpacked on a standard
 * Windows account without the "create symbolic links" privilege. rcedit is a
 * direct devDependency here, so the packaged exe still gets its own icon and
 * product metadata without that archive.
 */
module.exports = async function afterPack(context) {
  if (context.electronPlatformName !== "win32") return;

  const exe = path.join(context.appOutDir, "Nexium.exe");
  const icon = path.join(__dirname, "icon.ico");
  if (!fs.existsSync(exe) || !fs.existsSync(icon)) return;

  const version = context.packager.appInfo.version;

  try {
    const { rcedit } = await import("rcedit");
    await rcedit(exe, {
      icon,
      "file-version": `${version}.0`,
      "product-version": `${version}.0`,
      "version-string": {
        ProductName: "Nexium",
        FileDescription: "Nexium Launcher",
        CompanyName: "Nexium",
        LegalCopyright: "Nexium. Not affiliated with Epic Games.",
        OriginalFilename: "Nexium.exe",
      },
    });
    process.stdout.write(`rcedit applied icon and version ${version} to ${path.basename(exe)}\n`);
  } catch (error) {
    // The installer is still usable; surface the problem instead of hiding it.
    process.stdout.write(`rcedit failed: ${error.message}\n`);
  }
};
