import { randomUUID } from "node:crypto";
import { mkdir, rename, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import { extractPackage } from "./extract.ts";
import { uninterruptible } from "./interrupt.ts";
import {
  CHANGE,
  type FaultHook,
  type Journal,
  SimulatedCrash,
  backupDir,
  finishChange,
  journalExists,
  recoverChange,
  stagingDir,
  writeJournal,
} from "./journal.ts";
import { isPlainFolderName } from "./manifest.ts";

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

/** What the caller decides once it has seen the package's folders. */
export interface SwapPlan {
  /** Manifest key of the addon. */
  key: string;
  /** `installedAt` of the manifest entry `commit` will write. */
  installedAt: string;
  /** Folders to take out of AddOns with nothing in their place: ones the previous version had and this one doesn't. */
  outgoing: string[];
}

export interface SwapSteps {
  /** Sees the package's folders before anything in AddOns changes; checks, and may throw to cancel. */
  prepare(folders: string[]): Promise<SwapPlan>;
  /** Writes the manifest entry: the point after which the change is kept. */
  commit(folders: string[]): Promise<void>;
}

/**
 * Unpack a package into staging, then move each addon folder into `AddOns`,
 * replacing any folder of the same name and moving aside `outgoing` folders,
 * and commit. The change is journaled first, so a failure, or a run that dies,
 * at any step is undone (now, or by the next run) unless the commit happened.
 * The caller holds the lock (`withStateLock`). Returns the addon folders installed.
 */
export async function installPackage(
  layout: InstallLayout,
  zip: Uint8Array,
  steps: SwapSteps,
  fault?: FaultHook,
): Promise<string[]> {
  const run = randomUUID();
  const staging = stagingDir(layout.stateDir, run);
  const backup = backupDir(layout.stateDir, run);
  await mkdir(staging, { recursive: true });
  await mkdir(layout.addonsDir, { recursive: true });

  let journal: Journal | undefined;
  let crashed = false;
  try {
    const folders = await extractPackage(zip, staging);
    const plan = await steps.prepare(folders);
    const incomingLower = new Set(folders.map((f) => f.toLowerCase()));
    const incoming: Journal["incoming"] = [];
    for (const folder of folders) incoming.push({ folder, hadPrevious: await exists(join(layout.addonsDir, folder)) });
    const outgoing: string[] = [];
    for (const folder of plan.outgoing) {
      if (!isPlainFolderName(folder) || incomingLower.has(folder.toLowerCase())) continue;
      if (await exists(join(layout.addonsDir, folder))) outgoing.push(folder);
    }
    const planned: Journal = { kind: CHANGE.INSTALL, run, key: plan.key, installedAt: plan.installedAt, incoming, outgoing };

    await uninterruptible(async () => {
      await writeJournal(layout.stateDir, planned);
      journal = planned;
      fault?.("journal written");
      for (const { folder, hadPrevious } of incoming) {
        const target = join(layout.addonsDir, folder);
        if (hadPrevious) {
          await mkdir(backup, { recursive: true });
          await rename(target, join(backup, folder));
          fault?.(`moved out ${folder}`);
        }
        await rename(join(staging, folder), target);
        fault?.(`moved in ${folder}`);
      }
      for (const folder of outgoing) {
        await mkdir(backup, { recursive: true });
        await rename(join(layout.addonsDir, folder), join(backup, folder));
        fault?.(`moved out ${folder}`);
      }
      await steps.commit(folders);
      fault?.("committed");
      // Committed: leftovers that can't be deleted now are deleted by the next run.
      await finishChange(layout.stateDir, run).catch(() => {});
    });
    return folders;
  } catch (err) {
    if (err instanceof SimulatedCrash) {
      crashed = true;
      throw err;
    }
    if (journal) {
      try {
        await recoverChange(layout, journal);
      } catch (undoErr) {
        const why = undoErr instanceof Error ? undoErr.message : String(undoErr);
        throw new Error(
          `${err instanceof Error ? err.message : String(err)}; putting the previous folders back also failed (${why}), and the next adv run will try again`,
        );
      }
    }
    throw err;
  } finally {
    if (!crashed && !(await journalExists(layout.stateDir, run))) {
      await rm(staging, { recursive: true, force: true });
    }
  }
}
