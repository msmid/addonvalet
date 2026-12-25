#!/usr/bin/env bun
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import {
  displayRef,
  findInstalled,
  installAddon,
  type InstallResult,
  type RemoveResult,
  removeAddon,
  type UpdateOutcome,
  updateAddons,
} from "@addonvalet/core/addons.ts";
import pkg from "../package.json" with { type: "json" };
import { type AdoptedAddon, adoptAddons, type UnmatchedAddon, unmanagedFolderNames } from "@addonvalet/core/adopt.ts";
import { createJsonCache, defaultCacheDir } from "@addonvalet/core/cache.ts";
import {
  type DetectedInstall,
  REGISTRY_SOURCE,
  candidates,
  detectInstalls,
  inspectInstall,
  readBuildInfo,
} from "@addonvalet/core/detect.ts";
import { FLAVORS, type Flavor, isFlavor } from "@addonvalet/core/flavor.ts";
import { defaultStateDir, type InstallLayout } from "@addonvalet/core/install.ts";
import { LocationError, type LocationInput, resolveLocation } from "@addonvalet/core/location.ts";
import { deferSignalsDuringSwaps } from "@addonvalet/core/interrupt.ts";
import { describeRecovered, onRecovered, recoverIfNeeded } from "@addonvalet/core/journal.ts";
import { type Manifest, readManifest } from "@addonvalet/core/manifest.ts";
import { createGitHubSource } from "@addonvalet/core/sources/github.ts";
import { routeInput } from "@addonvalet/core/sources/route.ts";
import { CHANNEL, type Source, type VerifiedBy } from "@addonvalet/core/sources/source.ts";
import { createTukuiSource } from "@addonvalet/core/sources/tukui.ts";
import { createWowiSource } from "@addonvalet/core/sources/wowinterface.ts";

const USAGE = `adv: addonvalet, a World of Warcraft addon manager (prototype)

Usage:
  adv [options]                      Open the interactive screen (in a terminal)
  adv install <addon>... [options]   Install or update addons
  adv update [<addon>...] [options]  Update installed addons (all when none named)
  adv remove <addon>... [options]    Delete installed addons and forget them
  adv adopt [options]                Match addons installed some other way to sources
  adv list [options]                 List addons addonvalet manages
  adv where [options]                Show the WoW install and AddOns folder addonvalet uses

For update and remove, an addon can also be named by its repo name or title
as shown by list (e.g. BigWigs, Bartender4, elvui).

Addons:
  owner/repo, https://github.com/owner/repo   GitHub releases
  tukui:elvui, tukui:tukui                    Tukui (ElvUI and Tukui only)
  wowinterface:<id>, wowi:<id>, or page URL   WoWInterface

Options:
  --wow-dir <dir>     The World of Warcraft install folder (or ADV_WOW_DIR);
                      found automatically when neither folder option is given
  --flavor <name>     ${FLAVORS.join(" | ")}
                      Optional when the install has a single game folder
  --addons-dir <dir>  Use this Interface/AddOns folder instead of the one in
                      --wow-dir (or ADV_ADDONS_DIR); flavor guessed from the path
  --pre               Allow prereleases (update: switch named addons to prereleases)
  --force             Reinstall even if already at the latest version
  --check             update: only show which addons have a newer version;
                      adopt: only show what would be adopted
  --refresh           Download source catalogs again instead of using cached copies
  --json              Print machine-readable JSON
  -v, --version       Print the version

Environment:
  ADV_WOW_DIR         Default for --wow-dir
  ADV_ADDONS_DIR      Default for --addons-dir
  ADV_CACHE_DIR       Where catalogs are cached (default: the system cache folder)
  GITHUB_TOKEN        Personal access token; raises the GitHub limit from 60 to 5000 requests/hour
`;

class UsageError extends Error {}

interface LocationFlags {
  "wow-dir"?: string;
  "addons-dir"?: string;
  flavor?: string;
}

/** Flags win over environment variables; a flag for one folder kind ignores the env var for the other. */
function locationInput(flags: LocationFlags): LocationInput {
  if (flags.flavor !== undefined && !isFlavor(flags.flavor)) {
    throw new UsageError(`unknown flavor "${flags.flavor}"; expected one of ${FLAVORS.join(", ")}`);
  }
  const anyFlag = flags["wow-dir"] !== undefined || flags["addons-dir"] !== undefined;
  return {
    wowDir: anyFlag ? flags["wow-dir"] : process.env.ADV_WOW_DIR || undefined,
    addonsDir: anyFlag ? flags["addons-dir"] : process.env.ADV_ADDONS_DIR || undefined,
    flavor: flags.flavor as Flavor | undefined,
  };
}

async function locate(flags: LocationFlags): Promise<{ layout: InstallLayout; flavor: Flavor }> {
  const input = locationInput(flags);
  try {
    const loc = await resolveLocation(input);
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

function nameOf(r: { source: InstallResult["source"]; ref: string; title?: string }): string {
  const name = displayRef(r.source, r.ref);
  return r.title && r.title !== r.ref ? `${name} (${r.title})` : name;
}

function describe(r: InstallResult): string {
  if (r.status === "up-to-date") return `${nameOf(r)} ${r.version} is up to date`;
  if (r.status === "update-available") {
    return [`${nameOf(r)} ${r.previousVersion} -> ${r.version} available`, ...r.warnings.map((w) => `  warning: ${w}`)].join("\n");
  }
  const name = nameOf(r);
  const head =
    r.status === "installed"
      ? `installed ${name} ${r.version}`
      : r.previousVersion === r.version
        ? `reinstalled ${name} ${r.version}`
        : `updated ${name} ${r.previousVersion} -> ${r.version}`;
  const lines = [`${head} (${r.packageName}, ${VERIFIED_TEXT[r.verifiedBy]})`, `  folders: ${r.folders.join(", ")}`];
  if (r.removedFolders.length) lines.push(`  removed: ${r.removedFolders.join(", ")}`);
  if (r.replacedUnmanaged.length) lines.push(`  replaced folders addonvalet didn't manage: ${r.replacedUnmanaged.join(", ")}`);
  for (const w of r.warnings) lines.push(`  warning: ${w}`);
  return lines.join("\n");
}

function describeAdopted(a: AdoptedAddon, checkOnly: boolean): string {
  const state = a.current ? "up to date" : `${a.latestVersion} available`;
  const count = `${a.folders.length} folder${a.folders.length === 1 ? "" : "s"}`;
  const lines = [`${checkOnly ? "would adopt" : "adopted"} ${nameOf(a)} ${a.version}, ${state} (${count}, linked from ${a.linkedFrom})`];
  if (a.missingFolders.length) lines.push(`  not in AddOns: ${a.missingFolders.join(", ")} (update adds them)`);
  for (const w of a.warnings) lines.push(`  warning: ${w}`);
  return lines.join("\n");
}

function describeUnmatched(u: UnmatchedAddon): string {
  const [main, ...rest] = u.folders;
  const more = rest.length ? ` and ${rest.length} more folder${rest.length === 1 ? "" : "s"}` : "";
  const title = u.title && u.title !== main ? ` (${u.title})` : "";
  const lines = [`  ${main}${more}${title}`];
  if (u.reasons.length === 0) lines.push("    no link to GitHub, WoWInterface or Tukui in its TOC");
  for (const r of u.reasons) lines.push(`    ${r}`);
  if (u.otherIds.length) lines.push(`    also on ${u.otherIds.join(", ")}`);
  return lines.join("\n");
}

function describeRemove(r: RemoveResult): string {
  const lines = [`removed ${nameOf(r.addon)} ${r.addon.version} (${r.removedFolders.length} folder(s))`];
  if (r.missingFolders.length) lines.push(`  already gone: ${r.missingFolders.join(", ")}`);
  return lines.join("\n");
}

interface CliValues {
  refresh?: boolean;
}

/** All sources, sharing one cache. Prefixed sources first: GitHub also claims bare owner/repo. */
function makeSources(values: CliValues): Source[] {
  const cache = createJsonCache({ dir: process.env.ADV_CACHE_DIR || defaultCacheDir(), refresh: values.refresh });
  return [
    createTukuiSource(),
    createWowiSource({ cache }),
    createGitHubSource({ token: process.env.GITHUB_TOKEN, cache }),
  ];
}

/** Map each name the user typed to exactly one installed addon, or explain why not. */
function resolveNames(
  manifest: Manifest,
  names: readonly string[],
  sources: readonly Source[],
): { keys: string[]; errors: Array<{ input: string; error: string }> } {
  const keys: string[] = [];
  const errors: Array<{ input: string; error: string }> = [];
  for (const input of names) {
    const found = findInstalled(manifest, input, sources);
    if (found.length === 1) {
      if (!keys.includes(found[0]!)) keys.push(found[0]!);
    } else if (found.length === 0) {
      errors.push({ input, error: "not installed by addonvalet here (see adv list)" });
    } else {
      const options = found.map((k) => {
        const a = manifest.addons[k]!;
        return displayRef(a.source, a.ref);
      });
      errors.push({ input, error: `matches several addons: ${options.join(", ")}; use one of those names` });
    }
  }
  return { keys, errors };
}

/** `adv where`: what was found, how, and which AddOns folder commands would use. Read-only. */
async function where(values: LocationFlags & { json?: boolean }): Promise<number> {
  if (values.flavor !== undefined && !isFlavor(values.flavor)) {
    throw new UsageError(`unknown flavor "${values.flavor}"; expected one of ${FLAVORS.join(", ")}`);
  }
  const anyFlag = values["wow-dir"] !== undefined || values["addons-dir"] !== undefined;
  const wowDirArg = anyFlag ? values["wow-dir"] : process.env.ADV_WOW_DIR || undefined;
  const addonsDirArg = anyFlag ? values["addons-dir"] : process.env.ADV_ADDONS_DIR || undefined;
  const cacheDir = process.env.ADV_CACHE_DIR || defaultCacheDir();

  let installs: DetectedInstall[] = [];
  if (addonsDirArg === undefined) {
    installs =
      wowDirArg !== undefined
        ? [await inspectInstall(resolve(wowDirArg), values["wow-dir"] !== undefined ? "--wow-dir" : "ADV_WOW_DIR")]
        : await detectInstalls();
  }
  const products = await Promise.all(installs.map((i) => readBuildInfo(i.wowDir)));

  // Which folder other commands would use, or why they can't pick one.
  let selected: { addonsDir: string; flavor: Flavor } | undefined;
  let problem: string | undefined;
  try {
    const loc = await resolveLocation({
      wowDir: wowDirArg ?? (installs.length === 1 ? installs[0]!.wowDir : undefined),
      addonsDir: addonsDirArg,
      flavor: values.flavor,
      detect: async () => installs,
    });
    selected = { addonsDir: loc.addonsDir, flavor: loc.flavor };
  } catch (err) {
    problem = err instanceof Error ? err.message : String(err);
  }

  if (values.json) {
    const out = {
      installs: installs.map((i, n) => ({
        ...i,
        products: products[n],
        gameFolders: i.gameFolders.map((g) => ({ ...g, addonsDir: join(i.wowDir, g.folder, "Interface", "AddOns") })),
      })),
      selected,
      problem,
      cacheDir,
    };
    console.log(JSON.stringify(out, null, 2));
    return selected ? 0 : 1;
  }

  if (addonsDirArg !== undefined) {
    console.log(`AddOns folder given by ${values["addons-dir"] !== undefined ? "--addons-dir" : "ADV_ADDONS_DIR"}`);
  } else if (installs.length === 0) {
    console.log("No World of Warcraft install found. Looked in:");
    const places = await candidates();
    for (const c of places) console.log(`  ${c.path}  (${c.via})`);
    if (process.platform === "win32" && !places.some((c) => c.via === "registry")) {
      console.log(`  (the registry has no ${REGISTRY_SOURCE})`);
    }
    console.log("Give the folder with --wow-dir <dir> or the ADV_WOW_DIR environment variable.");
  }
  installs.forEach((install, n) => {
    console.log(`WoW folder:   ${install.wowDir}  (${install.via})`);
    const p = products[n] ?? [];
    if (p.length) console.log(`Products:     ${p.map((x) => `${x.product} ${x.version}`).join(", ")}`);
    if (install.gameFolders.length === 0) console.log("Game folders: none known");
    for (const g of install.gameFolders) {
      console.log(`Game folder:  ${g.folder} (${g.flavor})  ${join(install.wowDir, g.folder, "Interface", "AddOns")}`);
    }
  });
  if (selected) console.log(`Using:        ${selected.addonsDir} (${selected.flavor})`);
  else if (problem) console.log(`Using:        nothing yet: ${problem}`);
  console.log(`Cache:        ${cacheDir}`);
  return selected ? 0 : 1;
}

async function main(argv: string[]): Promise<number> {
  deferSignalsDuringSwaps();
  onRecovered((r) => console.error(`note: ${describeRecovered(r)}`));
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      "wow-dir": { type: "string" },
      "addons-dir": { type: "string" },
      flavor: { type: "string" },
      pre: { type: "boolean", default: false },
      force: { type: "boolean", default: false },
      check: { type: "boolean", default: false },
      refresh: { type: "boolean", default: false },
      json: { type: "boolean", default: false },
      help: { type: "boolean", short: "h", default: false },
      version: { type: "boolean", short: "v", default: false },
    },
  });
  const [command, ...args] = positionals;
  if (values.version) {
    console.log(pkg.version);
    return 0;
  }
  if (!command && !values.help && process.stdin.isTTY && process.stdout.isTTY) {
    // Loaded only here, so the plain commands don't pay for React and Ink.
    const { runTui } = await import("./tui/index.tsx");
    try {
      return await runTui(locationInput(values), makeSources(values));
    } catch (err) {
      if (err instanceof LocationError) throw new UsageError(err.message);
      throw err;
    }
  }
  if (values.help || !command) {
    process.stdout.write(USAGE);
    if (!command && !values.help && (process.stdin.isTTY || process.stdout.isTTY)) {
      const notTerminal = [!process.stdin.isTTY && "input", !process.stdout.isTTY && "output"].filter(Boolean).join(" and ");
      console.error(`\n(The interactive screen needs a terminal, but this ${notTerminal} isn't one.)`);
      // Git Bash's mintty window connects programs through pipes, not a Windows console.
      if (process.platform === "win32" && process.env.MSYSTEM) {
        console.error("(In Git Bash, start it with `winpty adv.cmd`, or `winpty ./adv.exe` for the downloaded binary,");
        console.error(" or use Windows Terminal or PowerShell.)");
      }
    }
    return command || values.help ? 0 : 2;
  }
  const print = (text: string) => {
    if (!values.json) console.log(text);
  };
  const printError = (input: string, error: string) => {
    if (!values.json) console.error(`error: ${input}: ${error}`);
  };

  switch (command) {
    case "install": {
      if (args.length === 0) throw new UsageError("install needs at least one <addon>");
      const { layout, flavor } = await locate(values);
      const sources = makeSources(values);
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
          print(describe(r));
        } catch (err) {
          const error = err instanceof Error ? err.message : String(err);
          results.push({ status: "error", input, error });
          printError(input, error);
        }
      }
      if (values.json) console.log(JSON.stringify({ flavor, addonsDir: layout.addonsDir, results }, null, 2));
      return results.some((r) => r.status === "error") ? 1 : 0;
    }

    case "update": {
      const { layout, flavor } = await locate(values);
      const sources = makeSources(values);
      const manifest = await readManifest(layout.stateDir);
      const named = args.length > 0 ? resolveNames(manifest, args, sources) : undefined;
      for (const e of named?.errors ?? []) printError(e.input, e.error);
      if (named && named.keys.length === 0) {
        if (values.json) console.log(JSON.stringify({ flavor, addonsDir: layout.addonsDir, results: [], errors: named.errors }, null, 2));
        return 1;
      }
      if (!named && Object.keys(manifest.addons).length === 0) {
        print("no addons installed by addonvalet");
        if (values.json) console.log(JSON.stringify({ flavor, addonsDir: layout.addonsDir, results: [] }, null, 2));
        return 0;
      }
      const results = await updateAddons(
        layout,
        sources,
        {
          flavor,
          keys: named?.keys,
          checkOnly: values.check,
          force: values.force,
          channel: values.pre ? CHANNEL.PRERELEASE : undefined,
        },
        (o: UpdateOutcome) => {
          if (o.status === "error") printError(displayRef(o.source, o.ref), o.error);
          else print(describe(o));
        },
      );
      const count = (status: UpdateOutcome["status"]) => results.filter((r) => r.status === status).length;
      const parts = values.check
        ? [`${count("update-available")} update(s) available`, `${count("up-to-date")} up to date`]
        : [`${count("updated")} updated`, `${count("up-to-date")} up to date`];
      if (count("error")) parts.push(`${count("error")} failed`);
      print(parts.join(", "));
      if (values.json) {
        console.log(JSON.stringify({ flavor, addonsDir: layout.addonsDir, results, errors: named?.errors ?? [] }, null, 2));
      }
      return count("error") || named?.errors.length ? 1 : 0;
    }

    case "remove": {
      if (args.length === 0) throw new UsageError("remove needs at least one <addon>");
      const { layout } = await locate(values);
      const manifest = await readManifest(layout.stateDir);
      const { keys, errors } = resolveNames(manifest, args, makeSources(values));
      for (const e of errors) printError(e.input, e.error);
      const removed: RemoveResult[] = [];
      for (const key of keys) {
        try {
          const r = await removeAddon(layout, key);
          removed.push(r);
          print(describeRemove(r));
        } catch (err) {
          const error = err instanceof Error ? err.message : String(err);
          errors.push({ input: key, error });
          printError(key, error);
        }
      }
      if (values.json) console.log(JSON.stringify({ addonsDir: layout.addonsDir, removed, errors }, null, 2));
      return errors.length ? 1 : 0;
    }

    case "adopt": {
      if (args.length > 0) throw new UsageError("adopt takes no addon names; it looks at every folder in AddOns");
      const { layout, flavor } = await locate(values);
      const report = await adoptAddons(layout, makeSources(values), { flavor, checkOnly: values.check });
      if (values.json) {
        console.log(JSON.stringify({ flavor, addonsDir: layout.addonsDir, checkOnly: values.check, ...report }, null, 2));
        return 0;
      }
      for (const a of report.adopted) console.log(describeAdopted(a, values.check));
      if (report.unmatched.length) {
        console.log("not matched to a source:");
        for (const u of report.unmatched) console.log(describeUnmatched(u));
      }
      const verb = values.check ? "would adopt" : "adopted";
      console.log(`${report.adopted.length} ${verb}, ${report.unmatched.length} not matched${values.check ? " (nothing written)" : ""}`);
      if (report.unmatched.length) {
        console.log("To manage an addon that wasn't matched, install it from a source (owner/repo, wowi:<id>, tukui:<name>); that replaces its folders.");
      }
      return 0;
    }

    case "where":
      return where(values);

    case "list": {
      const { layout } = await locate(values);
      await recoverIfNeeded(layout);
      const manifest = await readManifest(layout.stateDir);
      const addons = Object.values(manifest.addons)
        .map((a) => ({ name: displayRef(a.source, a.ref), ...a }))
        .sort((a, b) => a.name.localeCompare(b.name));
      const unmanaged = await unmanagedFolderNames(layout.addonsDir, manifest);
      if (values.json) {
        console.log(JSON.stringify({ addonsDir: layout.addonsDir, addons, unmanaged }, null, 2));
        return 0;
      }
      if (addons.length === 0) console.log("no addons managed by addonvalet");
      for (const a of addons) {
        const notes = [a.channel && a.channel !== CHANNEL.STABLE ? a.channel : "", a.adopted ? "adopted" : ""].filter(Boolean);
        console.log(`${nameOf(a)}  ${a.version}  [${a.flavor}]  ${a.folders.length} folder(s)${notes.length ? `  (${notes.join(", ")})` : ""}`);
      }
      if (unmanaged.length) {
        console.log(`${unmanaged.length} folder(s) in AddOns aren't managed by addonvalet; adv adopt can match them to sources`);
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
