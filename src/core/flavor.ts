/** Game client variants addonvalet knows about. */
export const FLAVORS = [
  "retail",
  "classic",
  "bcc",
  "wrath",
  "cata",
  "mists",
  "titan",
  "forever",
] as const;

export type Flavor = (typeof FLAVORS)[number];

/** The flavors a list of game version strings covers; unrecognised versions are skipped. */
export function flavorsFromGameVersions(versions: readonly string[]): Flavor[] {
  const flavors = new Set<Flavor>();
  for (const v of versions) {
    const iface = interfaceFromGameVersion(v);
    const flavor = iface === undefined ? undefined : flavorFromInterface(iface);
    if (flavor) flavors.add(flavor);
  }
  return [...flavors];
}

export function isFlavor(value: string): value is Flavor {
  return (FLAVORS as readonly string[]).includes(value);
}

/**
 * Flavor names as BigWigsMods/packager writes them into release.json.
 * Observed on BigWigs/DBM/WeakAuras/Questie releases, 2026-12-13.
 */
const PACKAGER_FLAVOR: Record<Flavor, string> = {
  retail: "mainline",
  classic: "classic",
  bcc: "bcc",
  wrath: "wrath",
  cata: "cata",
  mists: "mists",
  titan: "titan",
  forever: "forever",
};

export function toPackagerFlavor(flavor: Flavor): string {
  return PACKAGER_FLAVOR[flavor];
}

/**
 * Flavored TOC suffixes a client checks, most specific first, before falling
 * back to the generic `<Folder>.toc`. Both `_Suffix` and `-Suffix` separators
 * are accepted by the client.
 * Forever runs on the modern client: `_Camelot` is its own suffix and it also
 * reads `_Mainline`, never `_Classic` (BigWigsMods/packager, checked 2026-12-16).
 * TODO: verify titan against a live client.
 */
const TOC_SUFFIXES: Record<Flavor, readonly string[]> = {
  retail: ["Mainline"],
  classic: ["Vanilla", "Classic"],
  bcc: ["TBC", "BCC", "Classic"],
  wrath: ["Wrath", "WOTLKC", "Classic"],
  cata: ["Cata", "Classic"],
  mists: ["Mists", "Classic"],
  titan: ["Wrath", "WOTLKC", "Classic"],
  forever: ["Camelot", "Mainline"],
};

export function tocSuffixes(flavor: Flavor): readonly string[] {
  return TOC_SUFFIXES[flavor];
}

/**
 * Interface number of a game version string: "1.15.9" -> 11509, "12.1.7" -> 120107,
 * "6.2" -> 60200. Returns undefined for anything that isn't `major.minor[.patch]`.
 */
export function interfaceFromGameVersion(version: string): number | undefined {
  const m = /^(\d+)\.(\d+)(?:\.(\d+))?$/.exec(version.trim());
  if (!m) return undefined;
  const [major, minor, patch] = [Number(m[1]), Number(m[2]), Number(m[3] ?? 0)];
  if (minor > 99 || patch > 99) return undefined;
  return major * 10000 + minor * 100 + patch;
}

/**
 * The flavor a game build belongs to, from its interface number. Based on the
 * ranges in use as of 2026-12: Classic Era 1.15, Forever 1.60, Anniversary 2.5,
 * Wrath 3.4, Titan 3.80, Cata 4.4, Mists 5.5; everything from 6.0 up is retail.
 * When progression Classic reaches 6.x this needs revisiting.
 */
export function flavorFromInterface(iface: number): Flavor | undefined {
  const major = Math.floor(iface / 10000);
  const minor = Math.floor(iface / 100) % 100;
  switch (major) {
    case 0:
      return undefined;
    case 1:
      return minor >= 60 ? "forever" : "classic";
    case 2:
      return "bcc";
    case 3:
      return minor >= 80 ? "titan" : "wrath";
    case 4:
      return "cata";
    case 5:
      return "mists";
    default:
      return "retail";
  }
}

/**
 * The folder under the WoW install that holds each flavor's client
 * (`<wow-dir>/<folder>/Interface/AddOns`). `_classic_` hosts whichever
 * progression Classic is current; it is Mists as of 2026-12 and will move.
 * Flavors without an entry have no known folder: use `--addons-dir`.
 */
export const GAME_FOLDER: Partial<Record<Flavor, string>> = {
  retail: "_retail_",
  classic: "_classic_era_",
  bcc: "_anniversary_",
  mists: "_classic_",
  forever: "_forever_",
};

export function flavorFromGameFolder(folder: string): Flavor | undefined {
  const want = folder.toLowerCase();
  for (const [flavor, name] of Object.entries(GAME_FOLDER)) {
    if (name === want) return flavor as Flavor;
  }
  return undefined;
}

/** Guess the flavor from a path that contains a game folder, e.g. `.../_retail_/Interface/AddOns`. */
export function flavorFromPath(path: string): Flavor | undefined {
  for (const segment of path.replaceAll("\\", "/").split("/")) {
    const flavor = flavorFromGameFolder(segment);
    if (flavor) return flavor;
  }
  return undefined;
}
