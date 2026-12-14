import { readdir } from "node:fs/promises";
import { join, resolve } from "node:path";
import { type Flavor, GAME_FOLDER, flavorFromPath, flavorFromGameFolder } from "./flavor.ts";

export interface LocationInput {
  /** The WoW install folder, containing `_retail_`, `_classic_era_`, ... */
  wowDir?: string;
  /** An `Interface/AddOns` folder, used as is. Overrides the layout derived from `wowDir`. */
  addonsDir?: string;
  flavor?: Flavor;
}

export interface Location {
  addonsDir: string;
  flavor: Flavor;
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

  if (input.wowDir !== undefined) {
    const wowDir = resolve(input.wowDir);
    let flavor = input.flavor;
    if (!flavor) {
      const found = await listGameFolders(wowDir);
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
    return { addonsDir: join(wowDir, gameFolder, "Interface", "AddOns"), flavor };
  }

  throw new LocationError("missing --wow-dir <dir> (or set WPM_WOW_DIR)");
}
