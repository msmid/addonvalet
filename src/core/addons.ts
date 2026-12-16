import { randomUUID } from "node:crypto";
import { mkdir, rename, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import {
  CHANNEL,
  type Channel,
  type ResolvedPackage,
  SOURCE,
  type Source,
  type SourceId,
  type VerifiedBy,
} from "../sources/source.ts";
import type { Flavor } from "./flavor.ts";
import { type InstallLayout, installPackage } from "./install.ts";
import {
  addonKey,
  folderConflicts,
  type InstalledAddon,
  isPlainFolderName,
  type Manifest,
  readManifest,
  writeManifest,
} from "./manifest.ts";

export interface InstallRequest {
  /** What the user typed: `owner/repo`, a URL, etc. */
  input: string;
  flavor: Flavor;
  channel: Channel;
  /** Reinstall even if the manifest already has this version. */
  force?: boolean;
  /** Only report whether a newer version exists; download nothing. */
  checkOnly?: boolean;
}

/**
 * How to write an addon so that `install` finds it again: GitHub refs are
 * written bare (`owner/repo`), others with their source prefix (`tukui:elvui`).
 */
export function displayRef(source: SourceId, ref: string): string {
  return source === SOURCE.GITHUB ? ref : `${source}:${ref}`;
}

export type InstallResult =
  | { status: "up-to-date"; key: string; source: SourceId; ref: string; title?: string; version: string; folders: string[] }
  | {
      status: "update-available";
      key: string;
      source: SourceId;
      ref: string;
      title?: string;
      version: string;
      previousVersion: string;
      warnings: string[];
    }
  | {
      status: "installed" | "updated";
      key: string;
      source: SourceId;
      ref: string;
      version: string;
      previousVersion?: string;
      title?: string;
      packageName: string;
      pageUrl?: string;
      warnings: string[];
      folders: string[];
      /** Folders the previous version had that the new one doesn't; deleted. */
      removedFolders: string[];
      /** Existing folders addonvalet didn't own that were overwritten. */
      replacedUnmanaged: string[];
      verifiedBy: VerifiedBy;
    };

export class FolderConflictError extends Error {
  override name = "FolderConflictError";
}

export class UnexpectedFoldersError extends Error {
  override name = "UnexpectedFoldersError";
}

/** Compare folder sets case-insensitively; returns what's missing and what's extra. */
function folderDiff(expected: readonly string[], actual: readonly string[]): { missing: string[]; extra: string[] } {
  const a = new Set(actual.map((f) => f.toLowerCase()));
  const e = new Set(expected.map((f) => f.toLowerCase()));
  return {
    missing: expected.filter((f) => !a.has(f.toLowerCase())),
    extra: actual.filter((f) => !e.has(f.toLowerCase())),
  };
}

async function exists(path: string): Promise<boolean> {
  return stat(path).then(
    () => true,
    () => false,
  );
}

export async function installAddon<P extends ResolvedPackage>(
  layout: InstallLayout,
  source: Source<P>,
  req: InstallRequest,
): Promise<InstallResult> {
  const ref = source.parseRef(req.input);
  const key = addonKey(source.id, ref);
  const pkg = await source.resolve(ref, { flavor: req.flavor, channel: req.channel });

  const manifest = await readManifest(layout.stateDir);
  const previous = manifest.addons[key];
  if (previous && previous.version === pkg.version && previous.flavor === req.flavor && !req.force) {
    return {
      status: "up-to-date",
      key,
      source: source.id,
      ref,
      title: pkg.title ?? previous.title,
      version: pkg.version,
      folders: previous.folders,
    };
  }
  if (req.checkOnly && previous) {
    return {
      status: "update-available",
      key,
      source: source.id,
      ref,
      title: pkg.title ?? previous.title,
      version: pkg.version,
      previousVersion: previous.version,
      warnings: pkg.warnings ?? [],
    };
  }

  const { bytes, verifiedBy } = await source.download(pkg);

  const ownedBefore = new Set((previous?.folders ?? []).map((f) => f.toLowerCase()));
  const replacedUnmanaged: string[] = [];
  const folders = await installPackage(layout, bytes, async (incoming) => {
    if (pkg.expectedFolders) {
      const { missing, extra } = folderDiff(pkg.expectedFolders, incoming);
      if (missing.length || extra.length) {
        throw new UnexpectedFoldersError(
          `${pkg.packageName} doesn't contain the folders ${source.id} lists` +
            (missing.length ? `; missing: ${missing.join(", ")}` : "") +
            (extra.length ? `; unexpected: ${extra.join(", ")}` : ""),
        );
      }
    }
    const conflicts = folderConflicts(manifest, key, incoming);
    if (conflicts.length > 0) {
      const byOwner = new Map<string, string[]>();
      for (const c of conflicts) byOwner.set(c.ownerKey, [...(byOwner.get(c.ownerKey) ?? []), c.folder]);
      const owners = [...byOwner].map(([ownerKey, folders]) => {
        const owner = manifest.addons[ownerKey];
        const ownerName = owner ? displayRef(owner.source, owner.ref) : ownerKey;
        const shown = folders.slice(0, 3).join(", ") + (folders.length > 3 ? `, ... (${folders.length} folders)` : "");
        return `${ownerName} already owns ${shown}`;
      });
      const name = displayRef(source.id, ref) + (pkg.title ? ` (${pkg.title})` : "");
      throw new FolderConflictError(`${name} would overwrite another addon: ${owners.join("; ")}; install each addon from one source only`);
    }
    for (const f of incoming) {
      if (!ownedBefore.has(f.toLowerCase()) && (await exists(join(layout.addonsDir, f)))) {
        replacedUnmanaged.push(f);
      }
    }
  });

  const now = new Set(folders.map((f) => f.toLowerCase()));
  const removedFolders = (previous?.folders ?? []).filter((f) => !now.has(f.toLowerCase()));
  for (const f of removedFolders) {
    if (isPlainFolderName(f)) await rm(join(layout.addonsDir, f), { recursive: true, force: true });
  }

  manifest.addons[key] = {
    source: source.id,
    ref,
    title: pkg.title,
    version: pkg.version,
    flavor: req.flavor,
    channel: req.channel === CHANNEL.STABLE ? undefined : req.channel,
    folders,
    packageName: pkg.packageName,
    installedAt: new Date().toISOString(),
  };
  await writeManifest(layout.stateDir, manifest);

  return {
    status: previous ? "updated" : "installed",
    key,
    source: source.id,
    ref,
    version: pkg.version,
    previousVersion: previous?.version,
    title: pkg.title,
    packageName: pkg.packageName,
    pageUrl: pkg.pageUrl,
    warnings: pkg.warnings ?? [],
    folders,
    removedFolders,
    replacedUnmanaged,
    verifiedBy,
  };
}

// ---- finding, updating and removing installed addons ----------------------

/**
 * Manifest keys matching what the user typed. Tries, in order: the exact form
 * a source accepts (`owner/repo`, `wowi:11190`, `tukui:elvui`); then, case-
 * insensitively, the displayed name, the ref, the GitHub repo name, or the title.
 */
export function findInstalled(manifest: Manifest, query: string, sources: readonly Source[]): string[] {
  const q = query.trim();
  for (const source of sources) {
    if (!source.claims(q)) continue;
    try {
      const key = addonKey(source.id, source.parseRef(q));
      if (manifest.addons[key]) return [key];
    } catch {
      // not a valid ref for this source; fall through to name matching
    }
  }
  const lower = q.toLowerCase();
  return Object.entries(manifest.addons)
    .filter(([, a]) => {
      const names = [displayRef(a.source, a.ref), a.ref, a.title ?? ""];
      if (a.source === SOURCE.GITHUB) names.push(a.ref.split("/")[1] ?? "");
      return names.some((n) => n.toLowerCase() === lower);
    })
    .map(([key]) => key);
}

export interface UpdateOptions {
  flavor: Flavor;
  /** Manifest keys to update; all addons when absent. */
  keys?: string[];
  checkOnly?: boolean;
  force?: boolean;
  /** Use this channel instead of the one each addon was installed from. */
  channel?: Channel;
}

export type UpdateOutcome =
  | InstallResult
  | { status: "error"; key: string; source: SourceId; ref: string; error: string };

/** Update installed addons one by one; a failure is reported and the rest continue. */
export async function updateAddons(
  layout: InstallLayout,
  sources: readonly Source[],
  options: UpdateOptions,
  onResult?: (outcome: UpdateOutcome) => void,
): Promise<UpdateOutcome[]> {
  const manifest = await readManifest(layout.stateDir);
  const keys = options.keys ?? Object.keys(manifest.addons).sort();
  const outcomes: UpdateOutcome[] = [];
  for (const key of keys) {
    const entry = manifest.addons[key];
    if (!entry) continue;
    let outcome: UpdateOutcome;
    try {
      const source = sources.find((s) => s.id === entry.source);
      if (!source) throw new Error(`no source "${entry.source}" available`);
      outcome = await installAddon(layout, source, {
        input: displayRef(entry.source, entry.ref),
        flavor: options.flavor,
        channel: options.channel ?? entry.channel ?? CHANNEL.STABLE,
        force: options.force,
        checkOnly: options.checkOnly,
      });
    } catch (err) {
      outcome = {
        status: "error",
        key,
        source: entry.source,
        ref: entry.ref,
        error: err instanceof Error ? err.message : String(err),
      };
    }
    outcomes.push(outcome);
    onResult?.(outcome);
  }
  return outcomes;
}

export interface RemoveResult {
  key: string;
  addon: InstalledAddon;
  removedFolders: string[];
  /** Folders the manifest listed that were already gone. */
  missingFolders: string[];
}

export class NotInstalledError extends Error {
  override name = "NotInstalledError";
}

/**
 * Delete an addon's folders and forget it. Folders are first moved aside, so
 * a failure part-way leaves AddOns and the manifest as they were.
 */
export async function removeAddon(layout: InstallLayout, key: string): Promise<RemoveResult> {
  const manifest = await readManifest(layout.stateDir);
  const addon = manifest.addons[key];
  if (!addon) throw new NotInstalledError(`${key} isn't installed by addonvalet`);
  const unsafe = addon.folders.filter((f) => !isPlainFolderName(f));
  if (unsafe.length) throw new Error(`manifest entry ${key} has invalid folder names: ${unsafe.join(", ")}`);

  const trash = join(layout.stateDir, "trash", randomUUID());
  const moved: string[] = [];
  const missingFolders: string[] = [];
  try {
    for (const folder of addon.folders) {
      const target = join(layout.addonsDir, folder);
      if (!(await exists(target))) {
        missingFolders.push(folder);
        continue;
      }
      await mkdir(trash, { recursive: true });
      await rename(target, join(trash, folder));
      moved.push(folder);
    }
    delete manifest.addons[key];
    await writeManifest(layout.stateDir, manifest);
  } catch (err) {
    for (const folder of moved.reverse()) {
      await rename(join(trash, folder), join(layout.addonsDir, folder)).catch(() => {});
    }
    throw err;
  } finally {
    await rm(trash, { recursive: true, force: true });
  }
  return { key, addon, removedFolders: moved, missingFolders };
}
