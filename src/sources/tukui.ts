import { createHash } from "node:crypto";
import { type Flavor, flavorsFromGameVersions } from "../core/flavor.ts";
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

const API = "https://api.tukui.org/v1";

/** The subset of `GET /v1/addon/{slug}` addonvalet uses. Checked 2026-12-14. */
interface TukuiAddon {
  slug: string;
  name: string;
  version: string;
  /** Signed download link; expires within minutes and is tied to the requesting network. */
  url: string;
  /** Game versions the release supports, e.g. ["12.1.5", "1.15.9", "5.5.4"]. */
  patch: string[];
  web_url: string;
  /** Addon folders the package contains. */
  directories: string[];
}

export interface TukuiPackage extends ResolvedPackage {
  source: typeof SOURCE.TUKUI;
  downloadUrl: string;
}

export interface TukuiSourceOptions {
  fetch?: typeof fetch;
}

const SLUG = /^[a-z0-9][a-z0-9-]*$/;
const PREFIX = /^tukui:/i;
const SITE = /^(https?:\/\/)?(www\.)?tukui\.org\//i;

export function parseTukuiRef(input: string): string {
  const slug = input.trim().replace(PREFIX, "").replace(SITE, "").replace(/\/+$/, "").toLowerCase();
  if (!SLUG.test(slug)) throw new SourceError(`not a Tukui addon: ${input}`);
  return slug;
}

/**
 * Tukui's own addons carry `X-Tukui-ProjectID` (ElvUI has -2, Tukui 1 or -1,
 * which isn't a slug), and their main folder is named like the slug: `ElvUI`
 * is `elvui`. Resolving checks the folder is really in the package.
 */
export function tukuiRefsFromToc(folder: string, toc: Toc): string[] {
  if (tocField(toc, "X-Tukui-ProjectID") === undefined) return [];
  const slug = folder.toLowerCase();
  return SLUG.test(slug) ? [slug] : [];
}

/** The flavors a release supports, from its `patch` list; unrecognised versions are skipped. */
export function tukuiFlavors(patch: readonly string[]): Flavor[] {
  return flavorsFromGameVersions(patch);
}

/**
 * Tukui's ETag is the MD5 of the file (observed 2026-12-14, not documented).
 * Use it only when it has that shape: strong, 32 hex digits.
 */
function md5FromEtag(etag: string | null): string | undefined {
  const m = /^"([0-9a-f]{32})"$/i.exec(etag?.trim() ?? "");
  return m?.[1]?.toLowerCase();
}

export function createTukuiSource(options: TukuiSourceOptions = {}): Source<TukuiPackage> {
  const doFetch = options.fetch ?? fetch;
  const headers = { "User-Agent": "addonvalet" };

  return {
    id: SOURCE.TUKUI,
    claims: (input) => PREFIX.test(input.trim()) || SITE.test(input.trim()),
    parseRef: parseTukuiRef,
    refsFromToc: tukuiRefsFromToc,

    // Tukui has one release per addon and no prereleases, so `channel` doesn't apply.
    async resolve(slug: string, { flavor }: ResolveOptions): Promise<TukuiPackage> {
      const res = await doFetch(`${API}/addon/${slug}`, { headers });
      if (res.status === 404) throw new SourceError(`not found on Tukui: ${slug} (Tukui lists only elvui and tukui)`);
      if (!res.ok) throw new SourceError(`Tukui returned ${res.status} for ${slug}`);
      const addon = (await res.json()) as TukuiAddon;

      const flavors = tukuiFlavors(addon.patch);
      if (!flavors.includes(flavor)) {
        throw new SourceError(
          `${addon.name} ${addon.version} has no release for ${flavor} (supports: ${flavors.join(", ") || "none"})`,
        );
      }
      if (addon.directories.length === 0) throw new SourceError(`Tukui lists no folders for ${slug}`);

      return {
        source: SOURCE.TUKUI,
        ref: slug,
        version: addon.version,
        packageName: `${slug}-${addon.version}.zip`,
        pageUrl: addon.web_url,
        title: addon.name,
        expectedFolders: addon.directories,
        downloadUrl: addon.url,
      };
    },

    async download(pkg: TukuiPackage): Promise<DownloadedPackage> {
      const res = await doFetch(pkg.downloadUrl, { headers });
      if (res.status === 403) {
        throw new SourceError(`Tukui refused the download link for ${pkg.ref} (it may have expired); try again`);
      }
      if (!res.ok) throw new SourceError(`Tukui returned ${res.status} downloading ${pkg.ref}`);
      const bytes = new Uint8Array(await res.arrayBuffer());

      // With Content-Encoding the header counts compressed bytes, so it can't be compared.
      const length = res.headers.get("content-encoding") ? null : res.headers.get("content-length");
      if (length !== null && Number(length) !== bytes.byteLength) {
        throw new SourceError(`${pkg.packageName}: expected ${length} bytes, got ${bytes.byteLength}`);
      }
      const expectedMd5 = md5FromEtag(res.headers.get("etag"));
      if (expectedMd5) {
        const actual = createHash("md5").update(bytes).digest("hex");
        if (actual !== expectedMd5) {
          throw new SourceError(`${pkg.packageName}: MD5 mismatch (expected ${expectedMd5}, got ${actual})`);
        }
        return { bytes, verifiedBy: VERIFIED_BY.MD5 };
      }
      return { bytes, verifiedBy: length !== null ? VERIFIED_BY.SIZE : VERIFIED_BY.NONE };
    },
  };
}
