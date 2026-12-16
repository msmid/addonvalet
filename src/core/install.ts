import { randomUUID } from "node:crypto";
import { mkdir, rename, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import { extractPackage } from "./extract.ts";

export interface InstallLayout {
  /** The flavor's `Interface/AddOns` folder. */
  addonsDir: string;
  /** addonvalet's working folder; must be on the same volume as `addonsDir` so `rename` is atomic. */
  stateDir: string;
}

/** Default state folder: `Interface/.addonvalet`, a sibling of `AddOns` the client ignores. */
export function defaultStateDir(addonsDir: string): string {
  return join(addonsDir, "..", ".addonvalet");
}

async function exists(path: string): Promise<boolean> {
  try {
    await stat(path);
    return true;
  } catch {
    return false;
  }
}

/**
 * Unpack a package into staging, then move each addon folder into `AddOns`,
 * replacing any existing folder of the same name. If any move fails, folders
 * already moved are taken out again and the previous ones restored.
 * `beforeSwap` sees the package's folders before anything in `AddOns` changes
 * and may throw to cancel. Returns the addon folders installed.
 */
export async function installPackage(
  layout: InstallLayout,
  zip: Uint8Array,
  beforeSwap?: (folders: string[]) => void | Promise<void>,
): Promise<string[]> {
  const run = randomUUID();
  const staging = join(layout.stateDir, "staging", run);
  const backup = join(layout.stateDir, "backup", run);
  await mkdir(staging, { recursive: true });
  await mkdir(layout.addonsDir, { recursive: true });

  try {
    const folders = await extractPackage(zip, staging);
    await beforeSwap?.(folders);
    const swapped: Array<{ folder: string; hadPrevious: boolean }> = [];
    try {
      for (const folder of folders) {
        const target = join(layout.addonsDir, folder);
        const hadPrevious = await exists(target);
        if (hadPrevious) {
          await mkdir(backup, { recursive: true });
          await rename(target, join(backup, folder));
        }
        swapped.push({ folder, hadPrevious });
        await rename(join(staging, folder), target);
      }
    } catch (err) {
      await rollback(layout.addonsDir, staging, backup, swapped);
      throw err;
    }
    await rm(backup, { recursive: true, force: true });
    return folders;
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
}

async function rollback(
  addonsDir: string,
  staging: string,
  backup: string,
  swapped: Array<{ folder: string; hadPrevious: boolean }>,
): Promise<void> {
  for (const { folder, hadPrevious } of swapped.reverse()) {
    const target = join(addonsDir, folder);
    // The new folder may or may not have been moved in before the failure.
    if (await exists(join(staging, folder))) {
      // Not moved in: nothing to take out.
    } else if (await exists(target)) {
      await rm(target, { recursive: true, force: true });
    }
    if (hadPrevious) await rename(join(backup, folder), target);
  }
  await rm(backup, { recursive: true, force: true });
}
