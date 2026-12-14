import { rm, stat } from "node:fs/promises";
import { join } from "node:path";
import type { Channel, ResolvedPackage, Source } from "../sources/source.ts";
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

export type InstallResult =
  | { status: "up-to-date"; key: string; ref: string; version: string; folders: string[] }
  | {
      status: "installed" | "updated";
      key: string;
      ref: string;
      version: string;
      previousVersion?: string;
      packageName: string;
      pageUrl?: string;
      folders: string[];
      /** Folders the previous version had that the new one doesn't; deleted. */
      removedFolders: string[];
      /** Existing folders wpm didn't own that were overwritten. */
      replacedUnmanaged: string[];
      verifiedBy: "sha256" | "size";
    };

export class FolderConflictError extends Error {
  override name = "FolderConflictError";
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
    return { status: "up-to-date", key, ref, version: pkg.version, folders: previous.folders };
  }

  const { bytes, verifiedBy } = await source.download(pkg);

  const ownedBefore = new Set((previous?.folders ?? []).map((f) => f.toLowerCase()));
  const replacedUnmanaged: string[] = [];
  const folders = await installPackage(layout, bytes, async (incoming) => {
    const conflicts = folderConflicts(manifest, key, incoming);
    if (conflicts.length > 0) {
      const list = conflicts.map((c) => `${c.folder} (owned by ${c.ownerKey})`).join(", ");
      throw new FolderConflictError(`${ref} would overwrite folders of another addon: ${list}`);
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
    ref,
    version: pkg.version,
    previousVersion: previous?.version,
    packageName: pkg.packageName,
    pageUrl: pkg.pageUrl,
    folders,
    removedFolders,
    replacedUnmanaged,
    verifiedBy,
  };
}
