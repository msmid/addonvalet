import { readdir } from "node:fs/promises";
import { join } from "node:path";
import { CHANNEL, type ResolvedPackage, SOURCE, type Source, type SourceId } from "../sources/source.ts";
import { displayRef } from "./addons.ts";
import { listPackageFolders } from "./extract.ts";
import type { Flavor } from "./flavor.ts";
import type { InstallLayout } from "./install.ts";
import { addonKey, type Manifest, readManifest, writeManifest } from "./manifest.ts";
import { withStateLock } from "./journal.ts";
import { readFolderToc, type Toc, tocField, tocSourceIds } from "./toc.ts";

/**
 * When a TOC links to several sources, try them in this order (ADR-0002):
 * GitHub's packages carry SHA-256 digests and per-flavor builds.
 */
const PREFERENCE: readonly SourceId[] = [SOURCE.GITHUB, SOURCE.WOWINTERFACE, SOURCE.TUKUI];

export interface AdoptOptions {
  flavor: Flavor;
  /** Report what would be adopted without writing the manifest. */
  checkOnly?: boolean;
  now?: () => Date;
}

export interface AdoptedAddon {
  key: string;
  source: SourceId;
  ref: string;
  title?: string;
  /** The version recorded in the manifest. */
  version: string;
  /** The source's current version for the flavor. */
  latestVersion: string;
  /** The installed copy is the source's current version, so `update` has nothing to do. */
  current: boolean;
  /** Folders in AddOns the addon now owns. */
  folders: string[];
  /** Folders the source's package has that aren't in AddOns; `update` adds them. */
  missingFolders: string[];
  /** The folder whose TOC linked to the source. */
  linkedFrom: string;
  warnings: string[];
}

export interface UnmatchedAddon {
  /** Folders that belong together by TOC dependencies; the first is the one the others depend on. */
  folders: string[];
  title?: string;
  /** IDs for sources addonvalet can't install from, e.g. `CurseForge 3358`. */
  otherIds: string[];
  /** Why each source link found in its TOCs didn't work. */
  reasons: string[];
}

export interface AdoptReport {
  adopted: AdoptedAddon[];
  unmatched: UnmatchedAddon[];
}

interface Folder {
  name: string;
  toc?: Toc;
}

interface Candidate {
  linkedFrom: string;
  source: Source;
  ref: string;
  pkg: ResolvedPackage;
  packageFolders: string[];
  installedVersion?: string;
}

const lower = (s: string) => s.toLowerCase();

/** Folders directly under AddOns that no manifest entry owns. Symlinks are left alone. */
export async function unmanagedFolderNames(addonsDir: string, manifest: Manifest): Promise<string[]> {
  const owned = new Set(Object.values(manifest.addons).flatMap((a) => a.folders.map(lower)));
  let entries;
  try {
    entries = await readdir(addonsDir, { withFileTypes: true });
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw err;
  }
  return entries
    .filter((e) => e.isDirectory() && !e.name.startsWith(".") && !owned.has(lower(e.name)))
    .map((e) => e.name)
    .sort((a, b) => a.localeCompare(b));
}

/** `## Version` unless it is missing or an unreplaced packager placeholder (a source checkout). */
function installedVersion(toc: Toc | undefined): string | undefined {
  const v = toc ? tocField(toc, "Version")?.trim() : undefined;
  return v && !v.includes("@") ? v : undefined;
}

/** Versions written differently by the TOC and the source: `v16.04` and `16.04`. */
export function sameVersion(a: string | undefined, b: string | undefined): boolean {
  if (a === undefined || b === undefined) return false;
  const norm = (s: string) => s.trim().replace(/^v(?=\d)/i, "").toLowerCase();
  return norm(a) === norm(b);
}

/** A TOC title without color codes, texture tags or load conditions. */
export function plainTitle(toc: Toc | undefined): string | undefined {
  const raw = toc ? tocField(toc, "Title") : undefined;
  if (!raw) return undefined;
  const text = raw
    .replace(/\|c[0-9a-f]{8}/gi, "")
    .replace(/\|r/gi, "")
    .replace(/\|T[^|]*\|t/gi, "")
    .replace(/\[[^\]]*\]/g, "")
    .replace(/\s+/g, " ")
    .trim();
  return text || undefined;
}

/** Folder names a TOC says it needs (`Dependencies`, `RequiredDeps`, `Dep*`). */
function dependencies(toc: Toc | undefined): string[] {
  if (!toc) return [];
  return Object.entries(toc.fields)
    .filter(([k]) => /^(dep|requireddeps)/i.test(k))
    .flatMap(([, v]) => v.split(","))
    .map((d) => d.trim())
    .filter(Boolean);
}

/**
 * Group folders linked by TOC dependencies, for reporting. Each group starts
 * with its main folder: the one most others depend on (DBM-Core, not the
 * DBM-StatusBarTimers that DBM-Core itself depends on).
 */
function groupByDependency(folders: readonly Folder[]): Folder[][] {
  const index = new Map(folders.map((f, i) => [lower(f.name), i]));
  const parent = folders.map((_, i) => i);
  const find = (i: number): number => (parent[i] === i ? i : (parent[i] = find(parent[i]!)));
  const dependents = folders.map(() => 0);
  folders.forEach((f, i) => {
    for (const d of new Set(dependencies(f.toc).map(lower))) {
      const j = index.get(d);
      if (j === undefined || j === i) continue;
      dependents[j]!++;
      parent[find(i)] = find(j);
    }
  });
  const groups = new Map<number, number[]>();
  folders.forEach((_, i) => groups.set(find(i), [...(groups.get(find(i)) ?? []), i]));
  return [...groups.values()]
    .map((members) => {
      const main = [...members].sort(
        (a, b) => dependents[b]! - dependents[a]! || folders[a]!.name.length - folders[b]!.name.length,
      )[0]!;
      return [folders[main]!, ...members.filter((i) => i !== main).map((i) => folders[i]!)];
    })
    .sort((a, b) => a[0]!.name.localeCompare(b[0]!.name));
}

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/**
 * Find addons in AddOns that addonvalet didn't install, match them to a source
 * through the source links in their TOCs, and record them in the manifest.
 * Addon files are never changed: the next `update` replaces adopted addons
 * that aren't at the source's version.
 */
export async function adoptAddons(
  layout: InstallLayout,
  sources: readonly Source[],
  options: AdoptOptions,
): Promise<AdoptReport> {
  // Recording runs under the folder's lock, so the manifest it reads first is still current when it writes.
  if (options.checkOnly) return findAndAdopt(layout, sources, options);
  return withStateLock(layout, () => findAndAdopt(layout, sources, options));
}

async function findAndAdopt(layout: InstallLayout, sources: readonly Source[], options: AdoptOptions): Promise<AdoptReport> {
  const { flavor } = options;
  const manifest = await readManifest(layout.stateDir);
  const owners = new Map<string, string>();
  for (const [key, addon] of Object.entries(manifest.addons)) {
    for (const f of addon.folders) owners.set(lower(f), key);
  }

  const folders: Folder[] = [];
  for (const name of await unmanagedFolderNames(layout.addonsDir, manifest)) {
    const found = await readFolderToc(join(layout.addonsDir, name), name, flavor).catch(() => undefined);
    folders.push({ name, toc: found?.toc });
  }
  const onDisk = new Map(folders.map((f) => [lower(f.name), f.name]));

  const ordered = PREFERENCE.map((id) => sources.find((s) => s.id === id)).filter((s) => s !== undefined);
  const candidates: Candidate[] = [];
  const reasons = new Map<string, string[]>();
  const tried = new Map<string, Candidate | string>();

  for (const folder of folders) {
    if (!folder.toc) continue;
    // Already part of a package found through another folder, e.g. BigWigs_Core through BigWigs.
    if (candidates.some((c) => c.packageFolders.some((p) => lower(p) === lower(folder.name)))) continue;
    for (const source of ordered) {
      let found: Candidate | undefined;
      for (const ref of source.refsFromToc?.(folder.name, folder.toc) ?? []) {
        const key = addonKey(source.id, ref);
        const name = displayRef(source.id, ref);
        const previous = tried.get(key);
        let result: Candidate | string;
        if (previous !== undefined) {
          result = previous;
        } else {
          result = await tryLink(source, ref, folder, flavor).catch((err: unknown) => `${name}: ${errorText(err)}`);
          tried.set(key, result);
        }
        if (typeof result === "string") {
          reasons.set(folder.name, [...(reasons.get(folder.name) ?? []), result]);
        } else if (!result.packageFolders.some((p) => lower(p) === lower(folder.name))) {
          reasons.set(folder.name, [...(reasons.get(folder.name) ?? []), `${name}: its package doesn't contain ${folder.name}`]);
        } else {
          found = result;
          break;
        }
      }
      if (found) {
        if (!candidates.includes(found)) candidates.push(found);
        break;
      }
    }
  }

  // Bigger packages claim folders first: Dominos's package includes Masque_Dominos,
  // which also links to its own repo, and must not be split from it.
  const present = (c: Candidate) => c.packageFolders.filter((p) => onDisk.has(lower(p)));
  candidates.sort((a, b) => present(b).length - present(a).length || a.linkedFrom.localeCompare(b.linkedFrom));
  const claimed = new Map<string, string>();
  const adopted: AdoptedAddon[] = [];
  for (const c of candidates) {
    const name = displayRef(c.source.id, c.ref);
    const key = addonKey(c.source.id, c.ref);
    const mine = present(c);
    if (claimed.has(lower(c.linkedFrom))) continue; // inside a bigger package adopted above
    const taken = [
      ...mine.filter((p) => claimed.has(lower(p))).map((p) => `${p} (${claimed.get(lower(p))})`),
      ...c.packageFolders.filter((p) => owners.has(lower(p))).map((p) => `${p} (${owners.get(lower(p))})`),
    ];
    if (manifest.addons[key]) taken.push(`${name} is already in the manifest`);
    if (taken.length) {
      reasons.set(c.linkedFrom, [
        ...(reasons.get(c.linkedFrom) ?? []),
        `${name}: its package overlaps folders that belong to another addon: ${taken.join(", ")}`,
      ]);
      continue;
    }
    for (const p of mine) claimed.set(lower(p), name);
    const current = sameVersion(c.installedVersion, c.pkg.version);
    adopted.push({
      key,
      source: c.source.id,
      ref: c.ref,
      title: c.pkg.title ?? plainTitle(folders.find((f) => f.name === c.linkedFrom)?.toc),
      version: current ? c.pkg.version : (c.installedVersion ?? "unknown"),
      latestVersion: c.pkg.version,
      current,
      folders: mine.map((p) => onDisk.get(lower(p))!),
      missingFolders: c.packageFolders.filter((p) => !onDisk.has(lower(p))),
      linkedFrom: c.linkedFrom,
      warnings: c.pkg.warnings ?? [],
    });
  }
  adopted.sort((a, b) => a.linkedFrom.localeCompare(b.linkedFrom));

  const leftover = folders.filter((f) => !claimed.has(lower(f.name)));
  const unmatched = groupByDependency(leftover).map((group): UnmatchedAddon => {
    const ids = group.flatMap((f) => {
      const { curseforge, wago } = f.toc ? tocSourceIds(f.toc) : {};
      return [curseforge && `CurseForge ${curseforge}`, wago && `Wago ${wago}`].filter((s): s is string => !!s);
    });
    return {
      folders: group.map((f) => f.name),
      title: plainTitle(group[0]!.toc),
      otherIds: [...new Set(ids)],
      reasons: [...new Set(group.flatMap((f) => reasons.get(f.name) ?? []))],
    };
  });

  if (!options.checkOnly && adopted.length > 0) {
    const at = (options.now?.() ?? new Date()).toISOString();
    for (const a of adopted) {
      const c = candidates.find((x) => addonKey(x.source.id, x.ref) === a.key)!;
      manifest.addons[a.key] = {
        source: a.source,
        ref: a.ref,
        title: a.title,
        version: a.version,
        flavor,
        folders: a.folders,
        packageName: a.current ? c.pkg.packageName : undefined,
        installedAt: at,
        adopted: true,
      };
    }
    await writeManifest(layout.stateDir, manifest);
  }
  return { adopted, unmatched };
}

/**
 * Resolve one TOC link and learn which folders its package holds: from the
 * source's metadata when it lists them, otherwise by downloading the package
 * (checked against the source's checksum) and reading its directory.
 */
async function tryLink(source: Source, ref: string, folder: Folder, flavor: Flavor): Promise<Candidate> {
  const pkg = await source.resolve(ref, { flavor, channel: CHANNEL.STABLE });
  const version = installedVersion(folder.toc);
  if (pkg.stale && !sameVersion(version, pkg.version)) {
    throw new Error(
      `its copy there (${pkg.version}) looks abandoned and isn't the installed ${version ?? "version"}; updating from it could downgrade`,
    );
  }
  const packageFolders = pkg.expectedFolders ?? listPackageFolders((await source.download(pkg)).bytes);
  return { linkedFrom: folder.name, source, ref, pkg, packageFolders, installedVersion: version };
}
