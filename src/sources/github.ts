import { createHash } from "node:crypto";
import type { JsonCache } from "../core/cache.ts";
import { toPackagerFlavor } from "../core/flavor.ts";
import type { Toc } from "../core/toc.ts";
import {
  CHANNEL,
  type DownloadedPackage,
  type ResolveOptions,
  type ResolvedPackage,
  SOURCE,
  type Source,
  SourceError,
  VERIFIED_BY,
} from "./source.ts";

const API = "https://api.github.com";

/** The subset of GitHub's release asset object addonvalet uses. */
interface GhAsset {
  name: string;
  /** API URL; with `Accept: application/octet-stream` it redirects to the bytes. */
  url: string;
  size: number;
  /** `sha256:<hex>`; absent on assets uploaded before GitHub added digests. */
  digest?: string | null;
}

interface GhRelease {
  tag_name: string;
  html_url: string;
  draft: boolean;
  prerelease: boolean;
  assets: GhAsset[];
}

/** BigWigsMods/packager `release.json`. `name` and `version` are optional (Questie omits both). */
interface ReleaseMetadata {
  releases: Array<{
    name?: string;
    version?: string;
    filename: string;
    nolib: boolean;
    metadata: Array<{ flavor: string; interface: number }>;
  }>;
}

export interface GitHubPackage extends ResolvedPackage {
  source: typeof SOURCE.GITHUB;
  asset: GhAsset;
  /** Flavors the chosen package supports, as release.json names them. */
  packagerFlavors: string[];
}

export interface GitHubSourceOptions {
  /** Personal access token; raises the API limit from 60 to 5000 requests/hour. */
  token?: string;
  fetch?: typeof fetch;
  /**
   * Keeps release lists (revalidated by ETag) and release.json files (stored
   * once per asset ID, since assets don't change) between runs.
   */
  cache?: JsonCache;
}

const OWNER_REPO = /^[A-Za-z0-9-]+\/[A-Za-z0-9._-]+$/;
const PREFIX = /^github:/i;
const SITE = /^(https?:\/\/)?(www\.)?github\.com\//i;

/** `github:...`, a github.com URL, or bare `owner/repo`. */
export function claimsGitHub(input: string): boolean {
  const s = input.trim();
  return PREFIX.test(s) || SITE.test(s) || OWNER_REPO.test(s);
}

/**
 * GitHub repos named in a TOC's `X-*` fields, usually `X-Website`. A link to
 * an organization alone (BigWigs has `https://github.com/BigWigsMods`) doesn't
 * name a repo and is ignored.
 */
export function githubRefsFromToc(_folder: string, toc: Toc): string[] {
  const refs: string[] = [];
  for (const [key, value] of Object.entries(toc.fields)) {
    if (!/^x-/i.test(key) || !SITE.test(value.trim())) continue;
    const path = value.trim().replace(SITE, "").split(/[?#]/)[0]!;
    if (path.split("/").filter(Boolean).length < 2) continue;
    try {
      const ref = parseGitHubRef(value);
      if (!refs.some((r) => r.toLowerCase() === ref.toLowerCase())) refs.push(ref);
    } catch {
      // not an owner/repo link
    }
  }
  return refs;
}

export function parseGitHubRef(input: string): string {
  let ref = input.trim();
  ref = ref.replace(PREFIX, "");
  ref = ref.replace(SITE, "");
  ref = ref.replace(/\.git$/i, "").replace(/\/+$/, "");
  // Drop trailing paths like /releases or /tree/main.
  const parts = ref.split("/");
  ref = parts.slice(0, 2).join("/");
  if (!OWNER_REPO.test(ref)) throw new SourceError(`not a GitHub repository: ${input}`);
  return ref;
}

export function createGitHubSource(options: GitHubSourceOptions = {}): Source<GitHubPackage> {
  const doFetch = options.fetch ?? fetch;

  function apiHeaders(accept: string): Record<string, string> {
    const h: Record<string, string> = {
      Accept: accept,
      "X-GitHub-Api-Version": "2022-11-28",
      "User-Agent": "addonvalet",
    };
    if (options.token) h.Authorization = `Bearer ${options.token}`;
    return h;
  }

  async function check(res: Response, what: string): Promise<Response> {
    if (res.ok) return res;
    if ((res.status === 403 || res.status === 429) && res.headers.get("x-ratelimit-remaining") === "0") {
      throw new SourceError(
        `GitHub rate limit reached while fetching ${what}. Set GITHUB_TOKEN to a personal access token to raise the limit.`,
      );
    }
    if (res.status === 404) throw new SourceError(`not found on GitHub: ${what}`);
    throw new SourceError(`GitHub returned ${res.status} for ${what}`);
  }

  async function getJson<T>(path: string, what: string): Promise<T> {
    const res = await doFetch(`${API}${path}`, { headers: apiHeaders("application/vnd.github+json") });
    return (await check(res, what)).json() as Promise<T>;
  }

  async function getReleases(ref: string): Promise<GhRelease[]> {
    const path = `/repos/${ref}/releases?per_page=20`;
    const what = `${ref} releases`;
    if (!options.cache) return getJson<GhRelease[]>(path, what);
    const got = await options.cache.get<GhRelease[]>(`github/releases/${ref.toLowerCase()}`, `${API}${path}`, {
      fetch: doFetch,
      headers: apiHeaders("application/vnd.github+json"),
      // A stale release list could hide an update; better to fail.
      staleIfErrorMs: 0,
      onError: async (res) => {
        await check(res, what);
        throw new SourceError(`GitHub returned ${res.status} for ${what}`);
      },
    });
    return got.value;
  }

  async function getReleaseMetadata(asset: GhAsset): Promise<ReleaseMetadata> {
    const load = async () => JSON.parse(new TextDecoder().decode(await fetchAsset(asset))) as ReleaseMetadata;
    const id = /\/assets\/(\d+)$/.exec(asset.url)?.[1];
    return options.cache && id ? options.cache.immutable(`github/assets/${id}`, load) : load();
  }

  /**
   * Fetch an asset's bytes. The API answers with a redirect to a signed URL on
   * another host; follow it by hand so the token isn't sent there.
   */
  async function fetchAsset(asset: GhAsset): Promise<Uint8Array> {
    let res = await doFetch(asset.url, {
      headers: apiHeaders("application/octet-stream"),
      redirect: "manual",
    });
    if (res.status >= 300 && res.status < 400) {
      const location = res.headers.get("location");
      if (!location) throw new SourceError(`redirect without location for asset ${asset.name}`);
      res = await doFetch(location, { headers: { "User-Agent": "addonvalet" } });
    }
    await check(res, `asset ${asset.name}`);
    return new Uint8Array(await res.arrayBuffer());
  }

  return {
    id: SOURCE.GITHUB,
    claims: claimsGitHub,
    parseRef: parseGitHubRef,
    refsFromToc: githubRefsFromToc,

    async resolve(ref: string, { flavor, channel }: ResolveOptions): Promise<GitHubPackage> {
      const releases = await getReleases(ref);
      const release = releases.find(
        (r) => !r.draft && (channel === CHANNEL.PRERELEASE || !r.prerelease),
      );
      if (!release) throw new SourceError(`${ref} has no ${channel} releases`);

      const metaAsset = release.assets.find((a) => a.name === "release.json");
      if (!metaAsset) {
        throw new SourceError(
          `${ref} ${release.tag_name} has no release.json, so addonvalet can't tell which file to install (see docs/adr/0003).`,
        );
      }
      const meta = await getReleaseMetadata(metaAsset);

      const want = toPackagerFlavor(flavor);
      const candidates = meta.releases.filter((r) => r.metadata.some((m) => m.flavor === want));
      // Prefer packages that bundle their libraries; nolib packages need libraries installed separately.
      const entry = candidates.find((r) => !r.nolib) ?? candidates[0];
      if (!entry) {
        const offered = [...new Set(meta.releases.flatMap((r) => r.metadata.map((m) => m.flavor)))];
        throw new SourceError(
          `${ref} ${release.tag_name} has no package for ${flavor} (offers: ${offered.join(", ") || "none"})`,
        );
      }

      const asset = release.assets.find((a) => a.name === entry.filename);
      if (!asset) {
        throw new SourceError(`${ref} ${release.tag_name}: release.json names ${entry.filename}, but no such asset exists`);
      }

      return {
        source: SOURCE.GITHUB,
        ref,
        version: entry.version ?? release.tag_name,
        packageName: asset.name,
        pageUrl: release.html_url,
        asset,
        packagerFlavors: [...new Set(entry.metadata.map((m) => m.flavor))],
      };
    },

    async download(pkg: GitHubPackage): Promise<DownloadedPackage> {
      const bytes = await fetchAsset(pkg.asset);
      if (bytes.byteLength !== pkg.asset.size) {
        throw new SourceError(
          `${pkg.packageName}: expected ${pkg.asset.size} bytes, got ${bytes.byteLength}`,
        );
      }
      const digest = pkg.asset.digest;
      if (!digest) return { bytes, verifiedBy: VERIFIED_BY.SIZE };
      const [algo, expected] = digest.split(":");
      if (algo !== "sha256" || !expected) {
        throw new SourceError(`${pkg.packageName}: unsupported digest ${digest}`);
      }
      const actual = createHash("sha256").update(bytes).digest("hex");
      if (actual !== expected.toLowerCase()) {
        throw new SourceError(`${pkg.packageName}: SHA-256 mismatch (expected ${expected}, got ${actual})`);
      }
      return { bytes, verifiedBy: VERIFIED_BY.SHA256 };
    },
  };
}
