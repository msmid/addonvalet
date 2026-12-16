#!/usr/bin/env node
// npm entry point for wam. npm installs exactly one platform package (via
// optionalDependencies with os/cpu filters); this script finds its binary and
// runs it. The scope and platform list below are filled in by scripts/build.ts.
"use strict";

const { spawn } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");

const SCOPE = "__WAM_SCOPE__";
const PLATFORMS = __WAM_PLATFORMS__;

function fail(message) {
  process.stderr.write(`wam: ${message}\n`);
  process.exit(1);
}

function binaryPath() {
  if (process.env.WAM_BINARY) return process.env.WAM_BINARY;
  const platform = `${process.platform}-${process.arch}`;
  const exe = process.platform === "win32" ? "wam.exe" : "wam";
  if (!PLATFORMS.includes(platform)) {
    fail(`no build for ${platform}. Supported: ${PLATFORMS.join(", ")}.`);
  }
  try {
    return require.resolve(`${SCOPE}/wam-${platform}/bin/${exe}`);
  } catch {
    fail(
      `the binary package ${SCOPE}/wam-${platform} is missing. ` +
        "It is an optional dependency; reinstall without --omit=optional / --no-optional.",
    );
  }
}

const bin = binaryPath();

// Some package managers drop the executable bit when unpacking; restore it.
if (process.platform !== "win32") {
  try {
    fs.accessSync(bin, fs.constants.X_OK);
  } catch {
    try {
      fs.chmodSync(bin, 0o755);
    } catch {
      // spawn below reports the real error
    }
  }
}

const child = spawn(bin, process.argv.slice(2), { stdio: "inherit" });

// Ctrl-C reaches the binary directly (same process group); the launcher just
// mustn't die first. Signals sent to the launcher alone are passed on.
process.on("SIGINT", () => {});
for (const signal of ["SIGTERM", "SIGHUP"]) {
  process.on(signal, () => child.kill(signal));
}

child.on("error", (err) => fail(`couldn't run ${bin}: ${err.message}`));
child.on("exit", (code, signal) => {
  if (signal) {
    // End the same way the binary did, so shells see the signal (exit 128+n).
    process.removeAllListeners(signal);
    process.kill(process.pid, signal);
    setTimeout(() => process.exit(128 + (os.constants.signals[signal] ?? 0)), 200);
    return;
  }
  process.exit(code ?? 1);
});
