import { readdir } from "node:fs/promises";
import { join, resolve } from "node:path";
import { type DetectedInstall, detectInstalls } from "./detect.ts";
import { type Flavor, GAME_FOLDER, flavorFromPath, flavorFromGameFolder } from "./flavor.ts";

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

  let wowDirInput = input.wowDir;
  let detected: DetectedInstall | undefined;
  if (wowDirInput === undefined) {
    const installs = await (input.detect ?? detectInstalls)();
    if (installs.length === 0) {
      throw new LocationError("couldn't find World of Warcraft; pass --wow-dir <dir> or set ADDONVALET_WOW_DIR");
    }
    if (installs.length > 1) {
      throw new LocationError(
        `found several World of Warcraft installs (${installs.map((i) => i.wowDir).join(", ")}); pass --wow-dir to pick one`,
      );
    }
    detected = installs[0]!;
    wowDirInput = detected.wowDir;
  }

  const wowDir = resolve(wowDirInput);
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
