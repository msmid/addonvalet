import { mkdir, readdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { InstallLayout } from "./install.ts";
import { LockedError, withLock } from "./lock.ts";
import { type Manifest, readManifest } from "./manifest.ts";

/**
 * A change to an AddOns folder is written down before any folder moves, so a
 * run that dies half-way (Ctrl-C, a closed window, a crash) can be repaired by
 * the next one. The manifest write is the commit point: if the manifest has the
 * change, recovery finishes it (deletes what was moved aside); if not, recovery
 * puts every folder back where it was.
 *
 *   staging/<run>/   the new version's folders, before they move into AddOns
 *   backup/<run>/    folders moved out of AddOns, until the change is committed
 *   journal/<run>.json
 */

export const CHANGE = { INSTALL: "install", REMOVE: "remove" } as const;
export type ChangeKind = (typeof CHANGE)[keyof typeof CHANGE];

export interface Journal {
  kind: ChangeKind;
  run: string;
  /** Manifest key of the addon being changed. */
  key: string;
  /**
   * `installedAt` of the manifest entry the change writes (install) or deletes
   * (remove); comparing it with the manifest tells whether the change was committed.
   */
  installedAt: string;
  /** Folders moving from staging into AddOns, and whether a folder of that name was there before. */
  incoming: Array<{ folder: string; hadPrevious: boolean }>;
  /** Folders moving out of AddOns with nothing in their place: dropped by the new version, or the removed addon's. */
  outgoing: string[];
}

export interface Recovered {
  kind: ChangeKind;
  key: string;
  /** finished: the manifest had the change, leftovers deleted. undone: the folders were put back. */
  outcome: "finished" | "undone";
}

/** One line for the user about a repaired change. */
export function describeRecovered(r: Recovered): string {
  const what = r.kind === CHANGE.INSTALL ? "install or update" : "removal";
  return r.outcome === "finished"
    ? `finished an interrupted ${what} of ${r.key}`
    : `undid an interrupted ${what} of ${r.key}; its folders are back as they were`;
}

/** Thrown by a test's fault hook to stop a change as if the process had died: nothing is cleaned up. */
export class SimulatedCrash extends Error {
  override name = "SimulatedCrash";
}

/** Test hook called after each step of a change; throw SimulatedCrash to stop there. */
export type FaultHook = (step: string) => void;

let reporter: ((r: Recovered) => void) | undefined;

/** Where to tell the user about repaired changes (the CLI prints them, the screen shows them). */
export function onRecovered(fn: ((r: Recovered) => void) | undefined): void {
  reporter = fn;
}

export function stagingDir(stateDir: string, run: string): string {
  return join(stateDir, "staging", run);
}

export function backupDir(stateDir: string, run: string): string {
  return join(stateDir, "backup", run);
}

function journalDir(stateDir: string): string {
  return join(stateDir, "journal");
}

function journalFile(stateDir: string, run: string): string {
  return join(journalDir(stateDir), `${run}.json`);
}

async function exists(path: string): Promise<boolean> {
  return stat(path).then(
    () => true,
    () => false,
  );
}

export async function writeJournal(stateDir: string, journal: Journal): Promise<void> {
  await mkdir(journalDir(stateDir), { recursive: true });
  const file = journalFile(stateDir, journal.run);
  await writeFile(`${file}.tmp`, `${JSON.stringify(journal, null, 2)}\n`);
  await rename(`${file}.tmp`, file);
}

export async function journalExists(stateDir: string, run: string): Promise<boolean> {
  return exists(journalFile(stateDir, run));
}

function isCommitted(journal: Journal, manifest: Manifest): boolean {
  const entry = manifest.addons[journal.key];
  return journal.kind === CHANGE.INSTALL ? entry?.installedAt === journal.installedAt : entry?.installedAt !== journal.installedAt;
}

/** Delete what a committed change left behind, journal last. */
export async function finishChange(stateDir: string, run: string): Promise<void> {
  await rm(backupDir(stateDir, run), { recursive: true, force: true });
  await rm(stagingDir(stateDir, run), { recursive: true, force: true });
  await rm(journalFile(stateDir, run), { force: true });
}

/**
 * Put every folder back as it was before the change. Safe to run again if it
 * is itself interrupted: each step checks what is where first.
 */
async function undoChange(layout: InstallLayout, journal: Journal): Promise<void> {
  const staging = stagingDir(layout.stateDir, journal.run);
  const backup = backupDir(layout.stateDir, journal.run);
  for (const { folder, hadPrevious } of [...journal.incoming].reverse()) {
    const target = join(layout.addonsDir, folder);
    const saved = join(backup, folder);
    if (!(await exists(join(staging, folder)))) {
      // The new folder was moved in.
      if (!hadPrevious) {
        await rm(target, { recursive: true, force: true });
      } else if (await exists(saved)) {
        await rm(target, { recursive: true, force: true });
        await rename(saved, target);
      }
      // hadPrevious without a saved copy: already restored by an earlier attempt.
    } else if (hadPrevious && (await exists(saved)) && !(await exists(target))) {
      // Moved out, but the new one never moved in.
      await rename(saved, target);
    }
  }
  for (const folder of journal.outgoing) {
    const saved = join(backup, folder);
    const target = join(layout.addonsDir, folder);
    if ((await exists(saved)) && !(await exists(target))) await rename(saved, target);
  }
  await finishChange(layout.stateDir, journal.run);
}

/** Finish or undo one change, depending on whether the manifest has it. Caller holds the lock. */
export async function recoverChange(layout: InstallLayout, journal: Journal): Promise<Recovered> {
  const manifest = await readManifest(layout.stateDir);
  if (isCommitted(journal, manifest)) {
    await finishChange(layout.stateDir, journal.run);
    return { kind: journal.kind, key: journal.key, outcome: "finished" };
  }
  await undoChange(layout, journal);
  return { kind: journal.kind, key: journal.key, outcome: "undone" };
}

/**
 * Repair every change a previous run left unfinished, then delete staging and
 * backup folders no journal refers to (from a run that died before writing its
 * journal). Caller holds the lock, so no other run is using them.
 */
export async function recoverPending(layout: InstallLayout): Promise<Recovered[]> {
  const names = await readdir(journalDir(layout.stateDir)).catch(() => [] as string[]);
  const recovered: Recovered[] = [];
  for (const name of names.filter((n) => n.endsWith(".json")).sort()) {
    const journal = JSON.parse(await readFile(join(journalDir(layout.stateDir), name), "utf8")) as Journal;
    const r = await recoverChange(layout, journal);
    recovered.push(r);
    reporter?.(r);
  }
  for (const leftover of ["staging", "backup", "trash"]) {
    await rm(join(layout.stateDir, leftover), { recursive: true, force: true });
  }
  await rm(journalDir(layout.stateDir), { recursive: true, force: true }).catch(() => {});
  return recovered;
}

/** Hold the AddOns folder's lock, repair what an earlier run left unfinished, then run `fn`. */
export async function withStateLock<T>(layout: InstallLayout, fn: () => Promise<T>): Promise<T> {
  return withLock(layout.stateDir, async () => {
    await recoverPending(layout);
    return fn();
  });
}

/**
 * For read-only commands: repair unfinished changes if there are any. Skipped
 * when another run holds the lock, since its change may still be in progress.
 */
export async function recoverIfNeeded(layout: InstallLayout): Promise<Recovered[]> {
  const names = await readdir(journalDir(layout.stateDir)).catch(() => [] as string[]);
  if (!names.some((n) => n.endsWith(".json"))) return [];
  try {
    return await withLock(layout.stateDir, () => recoverPending(layout));
  } catch (err) {
    if (err instanceof LockedError) return [];
    throw err;
  }
}
