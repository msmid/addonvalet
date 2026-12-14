import type { Flavor } from "../core/flavor.ts";

export const SOURCE = {
  GITHUB: "github",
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
}

export interface DownloadedPackage {
  bytes: Uint8Array;
  /** How the bytes were checked against the source's own metadata. */
  verifiedBy: "sha256" | "size";
}

/**
 * One place addons come from. `resolve` picks the package for a flavor;
 * `download` fetches it and checks it against the source's metadata.
 */
export interface Source<P extends ResolvedPackage = ResolvedPackage> {
  id: SourceId;
  /** Normalise user input (URL, shorthand) to the canonical ref, or throw. */
  parseRef(input: string): string;
  resolve(ref: string, options: ResolveOptions): Promise<P>;
  download(pkg: P): Promise<DownloadedPackage>;
}

export class SourceError extends Error {
  override name = "SourceError";
}
