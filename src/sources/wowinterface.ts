import { createHash } from "node:crypto";
import { CACHE_HIT, type JsonCache } from "../core/cache.ts";
import { flavorsFromGameVersions } from "../core/flavor.ts";
import { type Toc, tocField } from "../core/toc.ts";
import {
  type DownloadedPackage,
  type ResolveOptions,
  type ResolvedPackage,
  SOURCE,
  type Source,
  SourceError,
  VERIFIED_BY,
} from "./source.ts";

/**
 * WoWInterface (MMOUI) API, version 3. Version 4 exists but leaves out whole
 * categories: on 2026-12-14 it lacked 853 of v3's 8319 entries, BigWigs and
 * BugSack among them.
 */
const API = "https://api.mmoui.com/v3/game/WOW";

/** `filedetails/{id}.json` entry; the subset addonvalet uses. */
interface WowiDetails {
  UID: string;
  UIName: string;
  UIVersion: string;
  /** MD5 of the file, hex. */
  UIMD5: string;
  UIFileName: string;
  UIDownload: string;
  /** Unix time in milliseconds. */
  UIDate: number;
}

/** `filelist.json` entry; the subset addonvalet uses. Details lack game versions, so they come from here. */
interface WowiListEntry {
  UID: string;
  UIFileInfoURL: string;
  UICompatibility: Array<{ version: string; name: string }> | null;
}

export interface WowiPackage extends ResolvedPackage {
  source: typeof SOURCE.WOWINTERFACE;
  downloadUrl: string;
  /** Undefined if WoWInterface gave no usable checksum. */
  md5?: string;
}

export interface WowiSourceOptions {
  fetch?: typeof fetch;
  /** Current time in ms, for tests. */
  now?: () => number;
  /** Where to keep the catalog between runs. Without one it's downloaded once per source instance. */
  cache?: JsonCache;
}

interface FileList {
  byId: Map<string, WowiListEntry>;
  /** Set when a download failed and an older cached copy is used instead. */
  staleSince?: number;
}

/**
 * WoWInterface keeps abandoned entries listed (e.g. a six-year-old Questie),
 * so warn when an addon hasn't been updated in this long.
 */
const STALE_AFTER_MS = 365 * 24 * 60 * 60 * 1000;

const PREFIX = /^(wowi|wowinterface):/i;
const SITE = /^(https?:\/\/)?(www\.)?wowinterface\.com\//i;

/**
 * `wowinterface:5086`, `wowi:5086`, or an addon page URL such as
 * `https://www.wowinterface.com/downloads/info5086-BigWigsBossmods.html`
 * or `.../downloads/fileinfo.php?id=5086`.
 */
export function parseWowiRef(input: string): string {
  const s = input.trim();
  if (PREFIX.test(s)) {
    const id = s.replace(PREFIX, "");
    if (/^\d+$/.test(id)) return String(Number(id));
  } else if (SITE.test(s)) {
    const m = /\/downloads\/(?:info|download)(\d+)/i.exec(s) ?? /[?&]id=(\d+)/i.exec(s);
    if (m) return String(Number(m[1]));
  }
  throw new SourceError(`not a WoWInterface addon: ${input} (use wowinterface:<id> or the addon's page URL)`);
}

/** `## X-WoWI-ID: 5086`, written by the BigWigsMods packager and by some authors by hand. */
export function wowiRefsFromToc(_folder: string, toc: Toc): string[] {
  const id = tocField(toc, "X-WoWI-ID")?.trim();
  return id && /^\d+$/.test(id) ? [String(Number(id))] : [];
}

export function createWowiSource(options: WowiSourceOptions = {}): Source<WowiPackage> {
  const doFetch = options.fetch ?? fetch;
  const now = options.now ?? Date.now;
  const headers = { "User-Agent": "addonvalet" };

  async function getJson<T>(path: string, what: string): Promise<T> {
    const res = await doFetch(`${API}/${path}`, { headers });
    if (res.status === 404) throw new SourceError(`not found on WoWInterface: ${what}`);
    if (!res.ok) throw new SourceError(`WoWInterface returned ${res.status} for ${what}`);
    return res.json() as Promise<T>;
  }

  async function loadFileList(): Promise<FileList> {
    if (!options.cache) {
      const list = await getJson<WowiListEntry[]>("filelist.json", "the file list");
      return { byId: new Map(list.map((e) => [e.UID, e])) };
    }
    const got = await options.cache
      .get<WowiListEntry[]>("wowinterface/filelist", `${API}/filelist.json`, { fetch: doFetch, headers })
      .catch((err: unknown) => {
        throw new SourceError(`couldn't download the WoWInterface file list: ${err instanceof Error ? err.message : err}`);
      });
    return {
      byId: new Map(got.value.map((e) => [e.UID, e])),
      staleSince: got.hit === CACHE_HIT.STALE ? got.fetchedAt : undefined,
    };
  }

  // The file list is about 6 MB; load it at most once per source instance.
  let fileList: Promise<FileList> | undefined;
  function getFileList(): Promise<FileList> {
    fileList ??= loadFileList().catch((err: unknown) => {
      fileList = undefined; // let a later call retry
      throw err;
    });
    return fileList;
  }

  return {
    id: SOURCE.WOWINTERFACE,
    claims: (input) => PREFIX.test(input.trim()) || SITE.test(input.trim()),
    parseRef: parseWowiRef,
    refsFromToc: wowiRefsFromToc,

    // WoWInterface serves one current file per addon and has no prerelease channel.
    async resolve(id: string, { flavor }: ResolveOptions): Promise<WowiPackage> {
      const [detailsList, list] = await Promise.all([
        getJson<WowiDetails[]>(`filedetails/${id}.json`, `addon ${id}`),
        getFileList(),
      ]);
      const entry = list.byId.get(id);
      const details = detailsList[0];
      if (!details) throw new SourceError(`not found on WoWInterface: addon ${id}`);
      const md5 = /^[0-9a-f]{32}$/i.test(details.UIMD5 ?? "") ? details.UIMD5.toLowerCase() : undefined;

      const warnings: string[] = [];
      if (list.staleSince !== undefined) {
        const date = new Date(list.staleSince).toISOString().slice(0, 16).replace("T", " ");
        warnings.push(`couldn't refresh the WoWInterface file list; game versions are from a copy downloaded ${date} UTC`);
      }
      const versions = (entry?.UICompatibility ?? []).map((c) => c.version);
      if (versions.length === 0) {
        warnings.push(`WoWInterface lists no game versions for ${details.UIName}; addonvalet can't confirm it supports ${flavor}`);
      } else {
        const flavors = flavorsFromGameVersions(versions);
        if (!flavors.includes(flavor)) {
          throw new SourceError(
            `${details.UIName} ${details.UIVersion} isn't marked for ${flavor} on WoWInterface (marked: ${flavors.join(", ") || "none"})`,
          );
        }
      }

      const stale = details.UIDate > 0 && now() - details.UIDate > STALE_AFTER_MS;
      if (stale) {
        const date = new Date(details.UIDate).toISOString().slice(0, 10);
        warnings.push(`${details.UIName} was last updated on WoWInterface on ${date} and may be abandoned there`);
      }

      return {
        source: SOURCE.WOWINTERFACE,
        ref: id,
        version: details.UIVersion,
        title: details.UIName,
        packageName: details.UIFileName,
        pageUrl: entry?.UIFileInfoURL ?? `https://www.wowinterface.com/downloads/info${id}`,
        warnings,
        stale: stale || undefined,
        downloadUrl: details.UIDownload,
        md5,
      };
    },

    async download(pkg: WowiPackage): Promise<DownloadedPackage> {
      const res = await doFetch(pkg.downloadUrl, { headers });
      if (!res.ok) throw new SourceError(`WoWInterface returned ${res.status} downloading ${pkg.packageName}`);
      const bytes = new Uint8Array(await res.arrayBuffer());
      if (!pkg.md5) return { bytes, verifiedBy: VERIFIED_BY.NONE };
      const actual = createHash("md5").update(bytes).digest("hex");
      if (actual !== pkg.md5) {
        throw new SourceError(`${pkg.packageName}: MD5 mismatch (expected ${pkg.md5}, got ${actual})`);
      }
      return { bytes, verifiedBy: VERIFIED_BY.MD5 };
    },
  };
}
