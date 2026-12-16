import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Flavor } from "./flavor.ts";
import type { Channel, SourceId } from "../sources/source.ts";

export interface InstalledAddon {
  source: SourceId;
  /** Source-specific reference, e.g. `owner/repo` for GitHub. */
  ref: string;
  /** Display name from the source, when it has one. */
  title?: string;
  version: string;
  flavor: Flavor;
  /** Release channel it was installed from; `update` stays on it. Absent means stable. */
  channel?: Channel;
  /** Addon folders under `AddOns` this addon owns. */
  folders: string[];
  /** Package file name, for display and debugging. Absent for an adopted addon not at the source's version. */
  packageName?: string;
  installedAt: string;
  /** Brought in by `adopt`: the files were installed some other way and haven't been replaced since. */
  adopted?: boolean;
}

export interface Manifest {
  schema: 1;
  /** Keyed by `<source>:<ref>`. */
  addons: Record<string, InstalledAddon>;
}

export function addonKey(source: SourceId, ref: string): string {
  return `${source}:${ref.toLowerCase()}`;
}

/**
 * True for a single folder name with no path parts. Folder names in the
 * manifest are deleted with `rm -r`, so a hand-edited manifest must not be
 * able to point outside `AddOns`.
 */
export function isPlainFolderName(name: string): boolean {
  return name !== "" && name !== "." && name !== ".." && !/[\\/\0]/.test(name) && !/^[a-zA-Z]:/.test(name);
}

function manifestPath(stateDir: string): string {
  return join(stateDir, "manifest.json");
}

export async function readManifest(stateDir: string): Promise<Manifest> {
  let text: string;
  try {
    text = await readFile(manifestPath(stateDir), "utf8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return { schema: 1, addons: {} };
    throw err;
  }
  const parsed = JSON.parse(text) as Manifest;
  if (parsed.schema !== 1) throw new Error(`unsupported manifest schema: ${String(parsed.schema)}`);
  return parsed;
}

/** Write via a temp file and rename so a crash never leaves a half-written manifest. */
export async function writeManifest(stateDir: string, manifest: Manifest): Promise<void> {
  await mkdir(stateDir, { recursive: true });
  const tmp = `${manifestPath(stateDir)}.tmp`;
  await writeFile(tmp, `${JSON.stringify(manifest, null, 2)}\n`);
  await rename(tmp, manifestPath(stateDir));
}

/**
 * Folders that another manifest entry already owns. Installing over them
 * would silently take them from that addon, so callers should refuse.
 */
export function folderConflicts(
  manifest: Manifest,
  key: string,
  folders: readonly string[],
): Array<{ folder: string; ownerKey: string }> {
  const wanted = new Set(folders.map((f) => f.toLowerCase()));
  const conflicts: Array<{ folder: string; ownerKey: string }> = [];
  for (const [otherKey, addon] of Object.entries(manifest.addons)) {
    if (otherKey === key) continue;
    for (const f of addon.folders) {
      if (wanted.has(f.toLowerCase())) conflicts.push({ folder: f, ownerKey: otherKey });
    }
  }
  return conflicts;
}
