import { spawn } from "node:child_process";
import { readdir, readFile, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { join, posix, win32 } from "node:path";
import { GAME_FOLDER, type Flavor, flavorFromGameFolder } from "./flavor.ts";

/** A World of Warcraft install found on this machine. */
export interface DetectedInstall {
  wowDir: string;
  /** Known game folders present, e.g. `_retail_`, with their flavor. */
  gameFolders: Array<{ folder: string; flavor: Flavor }>;
  /** Where it was found: "registry", "default location", "Wine prefix", ... */
  via: string;
}

/** What detection needs from the machine; replaceable in tests. */
export interface DetectEnv {
  platform: NodeJS.Platform;
  home: string;
  env: NodeJS.ProcessEnv;
  isDir(path: string): Promise<boolean>;
  listDir(path: string): Promise<string[]>;
  /** Windows only: a string value from the registry, or undefined. */
  readRegistry(key: string, value: string): Promise<string | undefined>;
}

const REGISTRY_KEY = "HKLM\\SOFTWARE\\WOW6432Node\\Blizzard Entertainment\\World of Warcraft";

/** Parse `reg query <key> /v <value>` output: `    InstallPath    REG_SZ    C:\...`. */
export function parseRegQuery(output: string, value: string): string | undefined {
  for (const line of output.split(/\r?\n/)) {
    const m = /^\s*(\S+)\s+REG_(?:EXPAND_)?SZ\s+(.+?)\s*$/.exec(line);
    if (m && m[1]!.toLowerCase() === value.toLowerCase()) return m[2];
  }
  return undefined;
}

function runRegQuery(key: string, value: string): Promise<string | undefined> {
  return new Promise((resolve) => {
    let out = "";
    try {
      const child = spawn("reg", ["query", key, "/v", value], { windowsHide: true });
      child.stdout.on("data", (d: Buffer) => (out += d.toString()));
      child.on("error", () => resolve(undefined));
      child.on("close", (code) => resolve(code === 0 ? parseRegQuery(out, value) : undefined));
    } catch {
      resolve(undefined);
    }
  });
}

export function systemDetectEnv(): DetectEnv {
  return {
    platform: process.platform,
    home: homedir(),
    env: process.env,
    isDir: (p) => stat(p).then((s) => s.isDirectory(), () => false),
    listDir: (p) => readdir(p).catch(() => []),
    readRegistry: runRegQuery,
  };
}

/** A folder detection looks in. */
export interface Candidate {
  path: string;
  via: string;
}

/** Wine-style prefixes: the WoW folder sits under drive_c. */
function inPrefix(prefix: string, via: string): Candidate[] {
  return [
    { path: posix.join(prefix, "drive_c", "Program Files (x86)", "World of Warcraft"), via },
    { path: posix.join(prefix, "drive_c", "Program Files", "World of Warcraft"), via },
  ];
}

/** Game folders are named `_<name>_`: `_retail_`, `_classic_era_`, `_ptr_`, `_forever_`, ... */
function looksLikeGameFolder(name: string): boolean {
  return /^_[a-z0-9_]+_$/i.test(name);
}

/** The registry value detection reads on Windows, for messages. */
export const REGISTRY_SOURCE = `${REGISTRY_KEY} → InstallPath`;

/** Places to look, most specific first; also what `adv where` lists when it finds nothing. */
export async function candidates(env: DetectEnv = systemDetectEnv()): Promise<Candidate[]> {
  const out: Candidate[] = [];
  if (env.platform === "darwin") {
    out.push({ path: "/Applications/World of Warcraft", via: "default location" });
    out.push({ path: posix.join(env.home, "Applications", "World of Warcraft"), via: "default location" });
  } else if (env.platform === "win32") {
    // InstallPath points into the game folder Battle.net installed or updated last
    // (`...\World of Warcraft\_forever_\`). Step out of any game folder, including ones
    // adv doesn't know yet (`_xptr_`, a new Classic), or a new one hides the whole install.
    const installPath = await env.readRegistry(REGISTRY_KEY, "InstallPath");
    if (installPath) {
      const trimmed = installPath.replace(/[\\/]+$/, "");
      const last = win32.basename(trimmed);
      out.push({ path: looksLikeGameFolder(last) ? win32.dirname(trimmed) : trimmed, via: "registry" });
    }
    const pf86 = env.env["ProgramFiles(x86)"] || "C:\\Program Files (x86)";
    const pf = env.env.ProgramFiles || "C:\\Program Files";
    out.push({ path: win32.join(pf86, "World of Warcraft"), via: "default location" });
    out.push({ path: win32.join(pf, "World of Warcraft"), via: "default location" });
  } else {
    const h = env.home;
    out.push(...inPrefix(env.env.WINEPREFIX || posix.join(h, ".wine"), "Wine prefix"));
    // Lutris installs each game into its own prefix under ~/Games.
    for (const name of await env.listDir(posix.join(h, "Games"))) out.push(...inPrefix(posix.join(h, "Games", name), "Lutris prefix"));
    for (const steam of [posix.join(h, ".steam", "steam"), posix.join(h, ".local", "share", "Steam")]) {
      const compat = posix.join(steam, "steamapps", "compatdata");
      for (const id of await env.listDir(compat)) out.push(...inPrefix(posix.join(compat, id, "pfx"), "Steam Proton prefix"));
    }
    for (const bottles of [
      posix.join(h, ".local", "share", "bottles", "bottles"),
      posix.join(h, ".var", "app", "com.usebottles.bottles", "data", "bottles", "bottles"),
    ]) {
      for (const name of await env.listDir(bottles)) out.push(...inPrefix(posix.join(bottles, name), "Bottles prefix"));
    }
  }
  return out;
}

/** Known game folders in a folder, or an empty list if it isn't a WoW install. */
async function gameFoldersIn(env: DetectEnv, dir: string): Promise<DetectedInstall["gameFolders"]> {
  if (!(await env.isDir(dir))) return [];
  const joinPath = env.platform === "win32" ? win32.join : posix.join;
  const known = new Set(Object.values(GAME_FOLDER));
  const found: DetectedInstall["gameFolders"] = [];
  for (const name of await env.listDir(dir)) {
    const flavor = flavorFromGameFolder(name);
    if (flavor && known.has(name.toLowerCase()) && (await env.isDir(joinPath(dir, name)))) found.push({ folder: name, flavor });
  }
  return found.sort((a, b) => a.folder.localeCompare(b.folder));
}

/** Describe a WoW folder the user named; `gameFolders` is empty if it holds none. */
export async function inspectInstall(wowDir: string, via: string, env: DetectEnv = systemDetectEnv()): Promise<DetectedInstall> {
  return { wowDir, via, gameFolders: await gameFoldersIn(env, wowDir) };
}

/** Find WoW installs on this machine: folders that contain at least one known game folder. */
export async function detectInstalls(env: DetectEnv = systemDetectEnv()): Promise<DetectedInstall[]> {
  const seen = new Set<string>();
  const found: DetectedInstall[] = [];
  for (const c of await candidates(env)) {
    // macOS and Windows file systems are case-insensitive by default.
    const id = env.platform === "linux" ? c.path : c.path.toLowerCase();
    if (seen.has(id)) continue;
    seen.add(id);
    const gameFolders = await gameFoldersIn(env, c.path);
    if (gameFolders.length > 0) found.push({ wowDir: c.path, gameFolders, via: c.via });
  }
  return found;
}

/** One row of `.build.info`: a product the launcher installed in this WoW folder. */
export interface BuildInfoProduct {
  product: string;
  version: string;
  branch: string;
}

/**
 * Parse `<wowDir>/.build.info`, the launcher's pipe-separated table of
 * installed products (`wow`, `wow_classic_era`, ...). Missing or unreadable
 * files give an empty list.
 */
export async function readBuildInfo(wowDir: string): Promise<BuildInfoProduct[]> {
  let text: string;
  try {
    text = await readFile(join(wowDir, ".build.info"), "utf8");
  } catch {
    return [];
  }
  const [header, ...rows] = text.split(/\r?\n/).filter((l) => l.trim() !== "");
  if (!header) return [];
  const cols = header.split("|").map((h) => h.split("!")[0]!.trim().toLowerCase());
  const at = (name: string) => cols.indexOf(name);
  const [p, v, b] = [at("product"), at("version"), at("branch")];
  if (p < 0) return [];
  return rows.map((row) => {
    const cells = row.split("|");
    return { product: cells[p] ?? "", version: v >= 0 ? (cells[v] ?? "") : "", branch: b >= 0 ? (cells[b] ?? "") : "" };
  });
}
