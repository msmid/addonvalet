import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type DetectEnv, detectInstalls, parseRegQuery, readBuildInfo } from "../src/core/detect.ts";

/** A fake machine: a set of directories (with children derived from paths) and a registry. */
function fakeEnv(platform: NodeJS.Platform, dirs: string[], opts: Partial<DetectEnv> & { registry?: string } = {}): DetectEnv {
  const all = new Set<string>();
  for (const d of dirs) {
    const sep = platform === "win32" ? "\\" : "/";
    const parts = d.split(sep);
    for (let i = 1; i <= parts.length; i++) all.add(parts.slice(0, i).join(sep));
  }
  const sep = platform === "win32" ? "\\" : "/";
  return {
    platform,
    home: platform === "win32" ? "C:\\Users\\me" : platform === "darwin" ? "/Users/me" : "/home/me",
    env: {},
    isDir: async (p) => all.has(p.replace(/[\\/]+$/, "")),
    listDir: async (p) => {
      const prefix = p.replace(/[\\/]+$/, "") + sep;
      return [...new Set([...all].filter((d) => d.startsWith(prefix)).map((d) => d.slice(prefix.length).split(sep)[0]!))];
    },
    readRegistry: async () => opts.registry,
    ...opts,
  };
}

describe("detectInstalls", () => {
  test("macOS: finds the default install and lists its game folders", async () => {
    const env = fakeEnv("darwin", [
      "/Applications/World of Warcraft/_retail_",
      "/Applications/World of Warcraft/_classic_era_",
      "/Applications/World of Warcraft/Data",
    ]);
    expect(await detectInstalls(env)).toEqual([
      {
        wowDir: "/Applications/World of Warcraft",
        via: "default location",
        gameFolders: [
          { folder: "_classic_era_", flavor: "classic" },
          { folder: "_retail_", flavor: "retail" },
        ],
      },
    ]);
  });

  test("ignores folders without a known game folder", async () => {
    const env = fakeEnv("darwin", ["/Applications/World of Warcraft/Data", "/Applications/World of Warcraft/_ptr_"]);
    expect(await detectInstalls(env)).toEqual([]);
  });

  test("Windows: uses the registry's InstallPath, stepping out of the game folder", async () => {
    const env = fakeEnv("win32", ["D:\\Games\\World of Warcraft\\_retail_"], {
      registry: "D:\\Games\\World of Warcraft\\_retail_\\",
    });
    const found = await detectInstalls(env);
    expect(found.map((f) => [f.wowDir, f.via])).toEqual([["D:\\Games\\World of Warcraft", "registry"]]);
  });

  // Issue #1: InstallPath named the game folder installed last, `_forever_`, which 0.1.0 didn't know.
  test("Windows: steps out of any game folder InstallPath names, known or not", async () => {
    const wow = "X:\\GAMES\\World of Warcraft";
    const dirs = [`${wow}\\_retail_`, `${wow}\\_classic_era_`, `${wow}\\_forever_`, `${wow}\\_xptr_`];
    for (const registry of [`${wow}\\_forever_\\`, `${wow}\\_forever_`, `${wow}\\_xptr_\\`, `${wow}\\_classic_era_`]) {
      const found = await detectInstalls(fakeEnv("win32", dirs, { registry }));
      expect(found.map((f) => [f.wowDir, f.via])).toEqual([[wow, "registry"]]);
    }
  });

  test("Windows: an InstallPath that is the WoW folder itself is used as is", async () => {
    const env = fakeEnv("win32", ["X:\\World of Warcraft\\_retail_"], { registry: "X:\\World of Warcraft\\" });
    expect((await detectInstalls(env)).map((f) => f.wowDir)).toEqual(["X:\\World of Warcraft"]);
  });

  test("Windows: falls back to Program Files and doesn't list the same install twice", async () => {
    const env = fakeEnv("win32", ["C:\\Program Files (x86)\\World of Warcraft\\_retail_"], {
      registry: "C:\\Program Files (x86)\\World of Warcraft\\_retail_\\",
    });
    expect((await detectInstalls(env)).length).toBe(1);
    const noRegistry = fakeEnv("win32", ["C:\\Program Files (x86)\\World of Warcraft\\_classic_"]);
    expect((await detectInstalls(noRegistry)).map((f) => f.via)).toEqual(["default location"]);
  });

  test("Linux: finds installs in Lutris, Proton and Bottles prefixes", async () => {
    const pf = "drive_c/Program Files (x86)/World of Warcraft/_retail_";
    const env = fakeEnv("linux", [
      `/home/me/Games/battlenet/${pf}`,
      `/home/me/.steam/steam/steamapps/compatdata/123/pfx/${pf}`,
      `/home/me/.local/share/bottles/bottles/bnet/${pf}`,
      "/home/me/Games/other-game/drive_c",
    ]);
    expect((await detectInstalls(env)).map((f) => f.via)).toEqual([
      "Lutris prefix",
      "Steam Proton prefix",
      "Bottles prefix",
    ]);
  });

  test("Linux: honours WINEPREFIX", async () => {
    const env = fakeEnv("linux", ["/opt/wow-prefix/drive_c/Program Files/World of Warcraft/_classic_era_"], {
      env: { WINEPREFIX: "/opt/wow-prefix" },
    });
    expect((await detectInstalls(env)).map((f) => [f.wowDir, f.via])).toEqual([
      ["/opt/wow-prefix/drive_c/Program Files/World of Warcraft", "Wine prefix"],
    ]);
  });
});

describe("parseRegQuery", () => {
  test("reads a REG_SZ value", () => {
    const out = [
      "",
      "HKEY_LOCAL_MACHINE\\SOFTWARE\\WOW6432Node\\Blizzard Entertainment\\World of Warcraft",
      "    InstallPath    REG_SZ    C:\\Program Files (x86)\\World of Warcraft\\_retail_\\",
      "",
    ].join("\r\n");
    expect(parseRegQuery(out, "InstallPath")).toBe("C:\\Program Files (x86)\\World of Warcraft\\_retail_\\");
    expect(parseRegQuery(out, "GamePath")).toBeUndefined();
  });
});

describe("readBuildInfo", () => {
  let dir: string;
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "adv-buildinfo-"));
  });
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  test("parses products and versions", async () => {
    await mkdir(dir, { recursive: true });
    await writeFile(
      join(dir, ".build.info"),
      "Branch!STRING:0|Active!DEC:1|Version!STRING:0|Product!STRING:0\neu|1|12.1.7.65000|wow\neu|1|1.15.9.64000|wow_classic_era\n",
    );
    expect(await readBuildInfo(dir)).toEqual([
      { branch: "eu", version: "12.1.7.65000", product: "wow" },
      { branch: "eu", version: "1.15.9.64000", product: "wow_classic_era" },
    ]);
  });

  test("returns nothing when the file is missing", async () => {
    expect(await readBuildInfo(join(dir, "nope"))).toEqual([]);
  });
});
