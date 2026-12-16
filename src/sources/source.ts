import type { Flavor } from "../core/flavor.ts";
import type { Toc } from "../core/toc.ts";

export const SOURCE = {
  GITHUB: "github",
  TUKUI: "tukui",
  WOWINTERFACE: "wowinterface",
} as const;

export type SourceId = (typeof SOURCE)[keyof typeof SOURCE];

export const CHANNEL = {
  STABLE: "stable",
  PRERELEASE: "prerelease",
} as const;

export type Channel = (typeof CHANNEL)[keyof typeof CHANNEL];

export interface ResolveOptions {
  flavor: Flavor;
  channel: Channel;
}

/** A specific package chosen for one flavor, ready to download. */
export interface ResolvedPackage {
  source: SourceId;
  /** Canonical source reference, e.g. `owner/repo`. */
  ref: string;
  version: string;
  packageName: string;
  /** Human-facing page for the release, if the source has one. */
  pageUrl?: string;
  /** The addon's display name, when the ref alone doesn't say (e.g. a numeric ID). */
  title?: string;
  /** Things the user should know that don't stop the install. */
  warnings?: string[];
  /**
   * Addon folders the source says the package contains. When set, an install
   * whose package holds a different set of folders is refused.
   */
  expectedFolders?: string[];
  /** The source's copy hasn't been updated in a long time and may be abandoned there. */
  stale?: boolean;
}

export const VERIFIED_BY = {
  SHA256: "sha256",
  MD5: "md5",
  SIZE: "size",
  NONE: "none",
} as const;

export type VerifiedBy = (typeof VERIFIED_BY)[keyof typeof VERIFIED_BY];

export interface DownloadedPackage {
  bytes: Uint8Array;
  /** The strongest check the bytes passed against the source's own metadata. */
  verifiedBy: VerifiedBy;
}

/**
 * One place addons come from. `resolve` picks the package for a flavor;
 * `download` fetches it and checks it against the source's metadata.
 */
export interface Source<P extends ResolvedPackage = ResolvedPackage> {
  id: SourceId;
  /** Whether this source handles the user's input (e.g. `tukui:elvui`, a github.com URL). */
  claims(input: string): boolean;
  /** Normalise user input (URL, shorthand) to the canonical ref, or throw. */
  parseRef(input: string): string;
  resolve(ref: string, options: ResolveOptions): Promise<P>;
  /**
   * Refs on this source that an installed addon folder's TOC points to, such as
   * `X-WoWI-ID: 5086`. Used to adopt addons installed without addonvalet; the caller
   * still checks each ref by resolving it.
   */
  refsFromToc?(folder: string, toc: Toc): string[];
  download(pkg: P): Promise<DownloadedPackage>;
}

export class SourceError extends Error {
  override name = "SourceError";
}
