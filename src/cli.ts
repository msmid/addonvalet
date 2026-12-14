#!/usr/bin/env bun
import { resolve } from "node:path";
import { parseArgs } from "node:util";
import { displayRef, installAddon, type InstallResult } from "./core/addons.ts";
import { createJsonCache, defaultCacheDir } from "./core/cache.ts";
import { FLAVORS, type Flavor, isFlavor } from "./core/flavor.ts";
import { defaultStateDir, type InstallLayout } from "./core/install.ts";
import { LocationError, resolveLocation } from "./core/location.ts";
import { readManifest } from "./core/manifest.ts";
import { createGitHubSource } from "./sources/github.ts";
import { routeInput } from "./sources/route.ts";
import { CHANNEL, type Source, type VerifiedBy } from "./sources/source.ts";
import { createTukuiSource } from "./sources/tukui.ts";
import { createWowiSource } from "./sources/wowinterface.ts";

const USAGE = `wpm: World of Warcraft addon manager (prototype)

Usage:
  wpm install <addon>... [options]   Install or update addons
  wpm list [options]                 List addons wpm installed

Addons:
  owner/repo, https://github.com/owner/repo   GitHub releases
  tukui:elvui, tukui:tukui                    Tukui (ElvUI and Tukui only)
  wowinterface:<id>, wowi:<id>, or page URL   WoWInterface

Options:
  --wow-dir <dir>     The World of Warcraft install folder (or WPM_WOW_DIR)
  --flavor <name>     ${FLAVORS.join(" | ")}
                      Optional when the install has a single game folder
  --addons-dir <dir>  Use this Interface/AddOns folder instead of the one in
                      --wow-dir (or WPM_ADDONS_DIR); flavor guessed from the path
  --pre               Allow prereleases
  --force             Reinstall even if already at the latest version
  --refresh           Download source catalogs again instead of using cached copies
  --json              Print machine-readable JSON

Environment:
  WPM_WOW_DIR         Default for --wow-dir
  WPM_ADDONS_DIR      Default for --addons-dir
  WPM_CACHE_DIR       Where catalogs are cached (default: the system cache folder)
  GITHUB_TOKEN        Personal access token; raises the GitHub limit from 60 to 5000 requests/hour
`;

class UsageError extends Error {}

interface LocationFlags {
  "wow-dir"?: string;
  "addons-dir"?: string;
  flavor?: string;
}

/** Flags win over environment variables; a flag for one folder kind ignores the env var for the other. */
async function locate(flags: LocationFlags): Promise<{ layout: InstallLayout; flavor: Flavor }> {
  if (flags.flavor !== undefined && !isFlavor(flags.flavor)) {
    throw new UsageError(`unknown flavor "${flags.flavor}"; expected one of ${FLAVORS.join(", ")}`);
  }
  const anyFlag = flags["wow-dir"] !== undefined || flags["addons-dir"] !== undefined;
  const wowDir = anyFlag ? flags["wow-dir"] : process.env.WPM_WOW_DIR || undefined;
  const addonsDir = anyFlag ? flags["addons-dir"] : process.env.WPM_ADDONS_DIR || undefined;
  try {
    const loc = await resolveLocation({ wowDir, addonsDir, flavor: flags.flavor });
    return { layout: { addonsDir: loc.addonsDir, stateDir: defaultStateDir(loc.addonsDir) }, flavor: loc.flavor };
  } catch (err) {
    if (err instanceof LocationError) throw new UsageError(err.message);
    throw err;
  }
}

const VERIFIED_TEXT: Record<VerifiedBy, string> = {
  sha256: "SHA-256 checked",
  md5: "MD5 checked",
  size: "size checked only",
  none: "not checked",
};

function describe(r: InstallResult): string {
  const name = displayRef(r.source, r.ref) + (r.status !== "up-to-date" && r.title ? ` (${r.title})` : "");
  if (r.status === "up-to-date") return `${name} ${r.version} is up to date`;
  const head =
    r.status === "installed"
      ? `installed ${name} ${r.version}`
      : r.previousVersion === r.version
        ? `reinstalled ${name} ${r.version}`
        : `updated ${name} ${r.previousVersion} -> ${r.version}`;
  const lines = [`${head} (${r.packageName}, ${VERIFIED_TEXT[r.verifiedBy]})`, `  folders: ${r.folders.join(", ")}`];
  if (r.removedFolders.length) lines.push(`  removed: ${r.removedFolders.join(", ")}`);
  if (r.replacedUnmanaged.length) lines.push(`  replaced folders wpm didn't manage: ${r.replacedUnmanaged.join(", ")}`);
  for (const w of r.warnings) lines.push(`  warning: ${w}`);
  return lines.join("\n");
}

async function main(argv: string[]): Promise<number> {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      "wow-dir": { type: "string" },
      "addons-dir": { type: "string" },
      flavor: { type: "string" },
      pre: { type: "boolean", default: false },
      force: { type: "boolean", default: false },
      refresh: { type: "boolean", default: false },
      json: { type: "boolean", default: false },
      help: { type: "boolean", short: "h", default: false },
    },
  });
  const [command, ...args] = positionals;
  if (values.help || !command) {
    process.stdout.write(USAGE);
    return command || values.help ? 0 : 2;
  }

  switch (command) {
    case "install": {
      if (args.length === 0) throw new UsageError("install needs at least one <addon>");
      const { layout, flavor } = await locate(values);
      // Prefixed sources first: GitHub also claims bare owner/repo.
      const sources: Source[] = [
        createTukuiSource(),
        createWowiSource({
          cache: createJsonCache({ dir: process.env.WPM_CACHE_DIR || defaultCacheDir(), refresh: values.refresh }),
        }),
        createGitHubSource({ token: process.env.GITHUB_TOKEN }),
      ];
      const results: Array<InstallResult | { status: "error"; input: string; error: string }> = [];
      for (const input of args) {
        try {
          const r = await installAddon(layout, routeInput(input, sources), {
            input,
            flavor,
            channel: values.pre ? CHANNEL.PRERELEASE : CHANNEL.STABLE,
            force: values.force,
          });
          results.push(r);
          if (!values.json) console.log(describe(r));
        } catch (err) {
          const error = err instanceof Error ? err.message : String(err);
          results.push({ status: "error", input, error });
          if (!values.json) console.error(`error: ${input}: ${error}`);
        }
      }
      if (values.json) console.log(JSON.stringify({ flavor, addonsDir: layout.addonsDir, results }, null, 2));
      return results.some((r) => r.status === "error") ? 1 : 0;
    }
    case "list": {
      const { layout } = await locate(values);
      const manifest = await readManifest(layout.stateDir);
      const addons = Object.values(manifest.addons)
        .map((a) => ({ name: displayRef(a.source, a.ref), ...a }))
        .sort((a, b) => a.name.localeCompare(b.name));
      if (values.json) {
        console.log(JSON.stringify({ addonsDir: layout.addonsDir, addons }, null, 2));
      } else if (addons.length === 0) {
        console.log("no addons installed by wpm");
      } else {
        for (const a of addons) console.log(`${a.name}${a.title ? ` (${a.title})` : ""}  ${a.version}  [${a.flavor}]  ${a.folders.length} folder(s)`);
      }
      return 0;
    }
    default:
      throw new UsageError(`unknown command "${command}"`);
  }
}

main(process.argv.slice(2)).then(
  (code) => process.exit(code),
  (err) => {
    if (err instanceof UsageError || (err as { code?: string }).code?.startsWith("ERR_PARSE_ARGS")) {
      console.error(`error: ${(err as Error).message}\n\n${USAGE}`);
      process.exit(2);
    }
    console.error(err instanceof Error ? `error: ${err.message}` : err);
    process.exit(1);
  },
);
