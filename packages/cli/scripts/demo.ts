/**
 * Build a fake World of Warcraft folder to try addonvalet without the game:
 *
 *   bun run demo                 creates ~/wow-addonvalet-test (recreates it if it's a demo folder)
 *   bun run demo -- --dir <dir>  somewhere else
 *   bun run demo:clean           deletes the demo folder (add -- --dir <dir> for another one)
 *
 * The addons are real packages from GitHub, WoWInterface and Tukui, set up so every
 * feature has something to show: managed addons, one with an update, and addons
 * on disk that the manifest doesn't know (for `adopt`, one of which it can't match).
 */
import { mkdir, rm, stat, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { displayRef, installAddon } from "@addonvalet/core/addons.ts";
import { createJsonCache, defaultCacheDir } from "@addonvalet/core/cache.ts";
import type { Flavor } from "@addonvalet/core/flavor.ts";
import { defaultStateDir, type InstallLayout } from "@addonvalet/core/install.ts";
import { readManifest, writeManifest } from "@addonvalet/core/manifest.ts";
import { createGitHubSource } from "@addonvalet/core/sources/github.ts";
import { routeInput } from "@addonvalet/core/sources/route.ts";
import { CHANNEL } from "@addonvalet/core/sources/source.ts";
import { createTukuiSource } from "@addonvalet/core/sources/tukui.ts";
import { createWowiSource } from "@addonvalet/core/sources/wowinterface.ts";

/** Marks a folder this script made, so a rerun may delete it and nothing else. */
const MARKER = ".addonvalet-demo";

/** How each addon is left after installing. */
const STATE = {
  /** In the manifest at the installed version. */
  MANAGED: "managed",
  /** In the manifest, recorded as an older version, so `update` has something to do. */
  OUTDATED: "outdated",
  /** On disk only: removed from the manifest, as if installed by hand. */
  UNMANAGED: "unmanaged",
} as const;

type State = (typeof STATE)[keyof typeof STATE];

interface DemoAddon {
  input: string;
  flavor: Flavor;
  state: State;
  /** Why it's in the demo. */
  shows: string;
}

const ADDONS: DemoAddon[] = [
  { input: "BigWigsMods/BigWigs", flavor: "retail", state: STATE.MANAGED, shows: "a GitHub addon" },
  { input: "tukui:elvui", flavor: "retail", state: STATE.MANAGED, shows: "a Tukui addon" },
  { input: "wowi:11190", flavor: "retail", state: STATE.OUTDATED, shows: "an update to install" },
  { input: "tullamods/Dominos", flavor: "retail", state: STATE.UNMANAGED, shows: "adopt matches it through its TOC" },
  { input: "DeadlyBossMods/DeadlyBossMods", flavor: "retail", state: STATE.UNMANAGED, shows: "adopt can't match it" },
  { input: "Questie/Questie", flavor: "classic", state: STATE.MANAGED, shows: "a Classic Era addon" },
  { input: "wowi:24910", flavor: "classic", state: STATE.UNMANAGED, shows: "adopt matches it on Classic Era" },
];

const GAME_FOLDERS: Record<string, Flavor> = { _retail_: "retail", _classic_era_: "classic" };

async function exists(path: string): Promise<boolean> {
  return stat(path).then(
    () => true,
    () => false,
  );
}

/** An older-looking version for the manifest: `4.19.3` becomes `4.19.2`, anything else gets `-old`. */
function olderVersion(version: string): string {
  const m = /^(.*?)(\d+)$/.exec(version);
  if (m && Number(m[2]) > 0) return `${m[1]}${Number(m[2]) - 1}`;
  return `${version}-old`;
}

/** Delete a demo folder; refuses any folder without the marker, so it can't delete something else. */
async function removeDemo(wowDir: string): Promise<boolean> {
  if (!(await exists(wowDir))) return false;
  if (!(await exists(join(wowDir, MARKER)))) {
    throw new Error(`${wowDir} wasn't made by this script (no ${MARKER} file), so it's left alone`);
  }
  await rm(wowDir, { recursive: true, force: true });
  return true;
}

async function main(): Promise<void> {
  const { values } = parseArgs({ options: { dir: { type: "string" }, clean: { type: "boolean", default: false } } });
  const wowDir = resolve(values.dir ?? join(homedir(), "wow-addonvalet-test"));

  if (values.clean) {
    console.log((await removeDemo(wowDir)) ? `removed the demo in ${wowDir}` : `no demo in ${wowDir}`);
    if (process.env.ADV_WOW_DIR && resolve(process.env.ADV_WOW_DIR) === wowDir) {
      console.log("ADV_WOW_DIR still points there; run `unset ADV_WOW_DIR`");
    }
    return;
  }

  if (await removeDemo(wowDir)) console.log(`removed the previous demo in ${wowDir}`);

  const layouts = new Map<Flavor, InstallLayout>();
  await mkdir(wowDir, { recursive: true });
  await writeFile(join(wowDir, MARKER), "Made by `bun run demo` in addonvalet. Safe to delete.\n");
  for (const [folder, flavor] of Object.entries(GAME_FOLDERS)) {
    const addonsDir = join(wowDir, folder, "Interface", "AddOns");
    await mkdir(addonsDir, { recursive: true });
    layouts.set(flavor, { addonsDir, stateDir: defaultStateDir(addonsDir) });
  }

  const cache = createJsonCache({ dir: process.env.ADV_CACHE_DIR || defaultCacheDir() });
  const sources = [
    createTukuiSource(),
    createWowiSource({ cache }),
    createGitHubSource({ token: process.env.GITHUB_TOKEN, cache }),
  ];

  const failed: string[] = [];
  for (const a of ADDONS) {
    const layout = layouts.get(a.flavor)!;
    try {
      const r = await installAddon(layout, routeInput(a.input, sources), {
        input: a.input,
        flavor: a.flavor,
        channel: CHANNEL.STABLE,
      });
      const manifest = await readManifest(layout.stateDir);
      const entry = manifest.addons[r.key]!;
      if (a.state === STATE.OUTDATED) entry.version = olderVersion(entry.version);
      if (a.state === STATE.UNMANAGED) delete manifest.addons[r.key];
      await writeManifest(layout.stateDir, manifest);
      const name = displayRef(r.source, r.ref) + (r.title && r.title !== r.ref ? ` (${r.title})` : "");
      console.log(`${a.flavor.padEnd(7)}  ${a.state.padEnd(9)}  ${name} ${r.version}: ${a.shows}`);
    } catch (err) {
      failed.push(a.input);
      console.error(`${a.flavor.padEnd(7)}  failed     ${a.input}: ${err instanceof Error ? err.message : err}`);
    }
  }

  console.log(`
Demo WoW folder: ${wowDir}

Try it from this repository:
  export ADV_WOW_DIR=${wowDir}
  bun run adv                        # interactive screen; Tab switches flavor
  bun run adv update --check
  bun run adv adopt --check
  bun run adv list --flavor classic

Run \`bun run demo\` again to start over, or \`bun run demo:clean\` to delete it.`);
  if (failed.length) {
    console.error(`\n${failed.length} addon(s) couldn't be installed (network, or GitHub's hourly limit; GITHUB_TOKEN raises it).`);
    process.exitCode = 1;
  }
}

await main().catch((err: unknown) => {
  console.error(`error: ${err instanceof Error ? err.message : err}`);
  process.exit(1);
});
