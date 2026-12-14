/** Game client variants wpm knows about. */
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
 * TODO: verify titan and forever against a live client.
 */
const TOC_SUFFIXES: Record<Flavor, readonly string[]> = {
  retail: ["Mainline"],
  classic: ["Vanilla", "Classic"],
  bcc: ["TBC", "BCC", "Classic"],
  wrath: ["Wrath", "WOTLKC", "Classic"],
  cata: ["Cata", "Classic"],
  mists: ["Mists", "Classic"],
  titan: ["Wrath", "WOTLKC", "Classic"],
  forever: ["Vanilla", "Classic"],
};

export function tocSuffixes(flavor: Flavor): readonly string[] {
  return TOC_SUFFIXES[flavor];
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
