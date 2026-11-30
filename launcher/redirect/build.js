#!/usr/bin/env node
"use strict";

/**
 * Builds the local redirect DLL from the vendored Cobalt subset.
 *
 * The build is deliberately independent of Visual Studio: any clang++ that
 * targets x86_64-w64-windows-gnu works. Set OGFN_CLANGXX to override the
 * compiler (for example a portable LLVM-MinGW installation).
 */

const fs = require("node:fs");
const path = require("node:path");
const { spawnSync } = require("node:child_process");

const root = path.resolve(__dirname, "..", "..");
const sourceDir = path.join(__dirname, "vendor", "cobalt");
const outputDir = path.join(root, "launcher", "resources", "redirect");
const output = path.join(outputDir, "ogfn-redirect.dll");

function findCompiler() {
  const candidates = [
    process.env.OGFN_CLANGXX,
    path.join(root, ".tools", "llvm-mingw", "bin", "clang++.exe"),
    "clang++.exe",
    "clang++",
  ].filter(Boolean);
  for (const candidate of candidates) {
    if (candidate.includes(path.sep) || candidate.includes("/")) {
      if (fs.existsSync(candidate)) return candidate;
    } else {
      const probe = spawnSync(candidate, ["--version"], { stdio: "ignore" });
      if (probe.status === 0) return candidate;
    }
  }
  return null;
}

const compiler = findCompiler();
if (!compiler) {
  console.error(
    "No clang++ found. Install LLVM-MinGW or set OGFN_CLANGXX to a compiler that targets x86_64-w64-windows-gnu."
  );
  process.exit(1);
}

fs.mkdirSync(outputDir, { recursive: true });

const args = [
  "-target",
  "x86_64-w64-windows-gnu",
  "-std=c++20",
  "-O2",
  "-DNDEBUG",
  "-DUNICODE",
  "-D_UNICODE",
  "-shared",
  "-static",
  "-fno-exceptions",
  "-fno-rtti",
  "-o",
  output,
  path.join(sourceDir, "dllmain.cpp"),
  "-I",
  sourceDir,
  "-luser32",
  "-ldbghelp",
  "-lpsapi",
];

const result = spawnSync(compiler, args, { stdio: "inherit" });
if (result.status !== 0) process.exit(result.status || 1);

const size = fs.statSync(output).size;
console.log(`Built ${path.relative(root, output)} (${size} bytes)`);

// The BSD-3-Clause licence must travel with the binary.
fs.copyFileSync(path.join(sourceDir, "LICENSE"), path.join(outputDir, "LICENSE-Cobalt.txt"));
fs.copyFileSync(path.join(__dirname, "NOTICE.md"), path.join(outputDir, "NOTICE-redirect.txt"));

// The injector is plain C# compiled with the in-box .NET Framework compiler.
const cscCandidates = [
  process.env.OGFN_CSC,
  "C:\\Windows\\Microsoft.NET\\Framework64\\v4.0.30319\\csc.exe",
].filter(Boolean);
const csc = cscCandidates.find((candidate) => fs.existsSync(candidate));
if (!csc) {
  console.error("csc.exe was not found; the launcher will fall back to direct launch without the redirect.");
  process.exit(1);
}

const injectorSource = path.join(__dirname, "injector", "Injector.cs");
const injectorOutput = path.join(outputDir, "ogfn-launch.exe");
const compiled = spawnSync(csc, [
  "/nologo",
  "/target:exe",
  "/platform:x64",
  "/optimize+",
  `/out:${injectorOutput}`,
  injectorSource,
], { stdio: "inherit" });
if (compiled.status !== 0) process.exit(compiled.status || 1);
console.log(`Built ${path.relative(root, injectorOutput)} (${fs.statSync(injectorOutput).size} bytes)`);
