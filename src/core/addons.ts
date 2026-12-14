import { rm, stat } from "node:fs/promises";
import { join } from "node:path";
import { type Channel, type ResolvedPackage, SOURCE, type Source, type SourceId, type VerifiedBy } from "../sources/source.ts";
import type { Flavor } from "./flavor.ts";
import { type InstallLayout, installPackage } from "./install.ts";
import { addonKey, folderConflicts, readManifest, writeManifest } from "./manifest.ts";

export interface InstallRequest {
  /** What the user typed: `owner/repo`, a URL, etc. */
  input: string;
  flavor: Flavor;
  channel: Channel;
  /** Reinstall even if the manifest already has this version. */
  force?: boolean;
}

/**
 * How to write an addon so that `install` finds it again: GitHub refs are
 * written bare (`owner/repo`), others with their source prefix (`tukui:elvui`).
 */
export function displayRef(source: SourceId, ref: string): string {
  return source === SOURCE.GITHUB ? ref : `${source}:${ref}`;
}

export type InstallResult =
  | { status: "up-to-date"; key: string; source: SourceId; ref: string; version: string; folders: string[] }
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
      /** Existing folders wpm didn't own that were overwritten. */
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
    return { status: "up-to-date", key, source: source.id, ref, version: pkg.version, folders: previous.folders };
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
  for (const f of removedFolders) await rm(join(layout.addonsDir, f), { recursive: true, force: true });

  manifest.addons[key] = {
    source: source.id,
    ref,
    title: pkg.title,
    version: pkg.version,
    flavor: req.flavor,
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
