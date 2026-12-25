import { readdir } from "node:fs/promises";
import { join, resolve } from "node:path";
import { type DetectedInstall, detectInstalls } from "./detect.ts";
import { FLAVORS, type Flavor, GAME_FOLDER, flavorFromPath, flavorFromGameFolder } from "./flavor.ts";

export interface LocationInput {
  /** The WoW install folder, containing `_retail_`, `_classic_era_`, ... */
  wowDir?: string;
  /** An `Interface/AddOns` folder, used as is. Overrides the layout derived from `wowDir`. */
  addonsDir?: string;
  flavor?: Flavor;
  /** Finds installs when neither folder is given; defaults to scanning this machine. */
  detect?: () => Promise<DetectedInstall[]>;
}

export interface Location {
  addonsDir: string;
  flavor: Flavor;
  /** The WoW folder, unless `addonsDir` was given directly. */
  wowDir?: string;
  /** Set when the WoW folder was found by detection rather than given. */
  detected?: DetectedInstall;
}

export class LocationError extends Error {
  override name = "LocationError";
}

async function listGameFolders(wowDir: string): Promise<string[]> {
  let names: string[];
  try {
    names = await readdir(wowDir);
  } catch {
    throw new LocationError(`can't read the WoW folder: ${wowDir}`);
  }
  return names.filter((n) => flavorFromGameFolder(n) !== undefined);
}

/** The given WoW folder, or the single install detection finds. */
async function findWowDir(input: LocationInput): Promise<{ wowDir: string; detected?: DetectedInstall }> {
  if (input.wowDir !== undefined) return { wowDir: resolve(input.wowDir) };
  const installs = await (input.detect ?? detectInstalls)();
  if (installs.length === 0) {
    throw new LocationError("couldn't find World of Warcraft; pass --wow-dir <dir> or set ADV_WOW_DIR");
  }
  if (installs.length > 1) {
    throw new LocationError(
      `found several World of Warcraft installs (${installs.map((i) => i.wowDir).join(", ")}); pass --wow-dir to pick one`,
    );
  }
  const detected = installs[0]!;
  return { wowDir: resolve(detected.wowDir), detected };
}

/**
 * Every AddOns folder a WoW folder holds, one per installed flavor with a known
 * game folder, in FLAVORS order, for switching between flavors (the TUI). `initial` is the index of
 * `input.flavor`, else retail, else the first. With `addonsDir` there is only that one.
 */
export async function resolveLocations(input: LocationInput): Promise<{ locations: Location[]; initial: number }> {
  if (input.addonsDir !== undefined || input.flavor !== undefined) {
    const chosen = await resolveLocation(input);
    if (chosen.wowDir === undefined) return { locations: [chosen], initial: 0 };
  }
  const { wowDir, detected } = await findWowDir(input);
  const locations: Location[] = [];
  for (const folder of (await listGameFolders(wowDir)).sort()) {
    const flavor = flavorFromGameFolder(folder)!;
    if (locations.some((l) => l.flavor === flavor)) continue;
    locations.push({ addonsDir: join(wowDir, folder, "Interface", "AddOns"), flavor, wowDir, detected });
  }
  // FLAVORS order: retail first, then the Classic flavors by age.
  locations.sort((a, b) => FLAVORS.indexOf(a.flavor) - FLAVORS.indexOf(b.flavor));
  if (locations.length === 0) {
    throw new LocationError(`no known game folders (${Object.values(GAME_FOLDER).join(", ")}) in ${wowDir}`);
  }
  const want = input.flavor ?? "retail";
  return { locations, initial: Math.max(0, locations.findIndex((l) => l.flavor === want)) };
}

/**
 * Work out which AddOns folder and flavor a command acts on.
 *
 * - `addonsDir`: used as is; the flavor comes from `flavor` or is guessed from the path.
 * - `wowDir`: the AddOns folder is `<wowDir>/<game folder>/Interface/AddOns`. Without
 *   `flavor`, the install must contain exactly one known game folder.
 * - neither: the WoW folder is detected; exactly one install must be found.
 */
export async function resolveLocation(input: LocationInput): Promise<Location> {
  if (input.addonsDir !== undefined && input.wowDir !== undefined) {
    throw new LocationError("pass either --wow-dir or --addons-dir, not both");
  }

  if (input.addonsDir !== undefined) {
    const addonsDir = resolve(input.addonsDir);
    const flavor = input.flavor ?? flavorFromPath(addonsDir);
    if (!flavor) throw new LocationError("can't tell the flavor from the AddOns path; pass --flavor");
    return { addonsDir, flavor };
  }

  const { wowDir, detected } = await findWowDir(input);
  const found = await listGameFolders(wowDir);
  let flavor = input.flavor;
  if (!flavor) {
    if (found.length !== 1) {
      throw new LocationError(
        found.length === 0
          ? `no known game folders (${Object.values(GAME_FOLDER).join(", ")}) in ${wowDir}`
          : `${wowDir} has several game folders (${found.join(", ")}); pass --flavor`,
      );
    }
    flavor = flavorFromGameFolder(found[0]!)!;
  }
  const gameFolder = GAME_FOLDER[flavor];
  if (!gameFolder) {
    throw new LocationError(`no known game folder for ${flavor}; pass --addons-dir with its Interface/AddOns path`);
  }
  // Never create a game folder: a missing one means that flavor isn't installed here.
  if (!found.some((f) => f.toLowerCase() === gameFolder)) {
    throw new LocationError(
      `${flavor} isn't installed in ${wowDir} (no ${gameFolder} folder; found: ${found.join(", ") || "none"})`,
    );
  }
  return { addonsDir: join(wowDir, gameFolder, "Interface", "AddOns"), flavor, wowDir, detected };
}
