import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { strToU8, zipSync } from "fflate";
import { installAddon } from "../src/core/addons.ts";
import { createJsonCache } from "../src/core/cache.ts";
import { defaultStateDir, type InstallLayout } from "../src/core/install.ts";
import { createGitHubSource } from "../src/sources/github.ts";
import { routeInput } from "../src/sources/route.ts";
import { CHANNEL } from "../src/sources/source.ts";
import { createTukuiSource } from "../src/sources/tukui.ts";
import { createWowiSource, parseWowiRef } from "../src/sources/wowinterface.ts";

// ---- fake WoWInterface ------------------------------------------------------

const API = "https://api.mmoui.com/v3/game/WOW";

interface FakeAddon {
  id: string;
  name: string;
  version: string;
  folders: string[];
  /** Game versions; null as the API sends for many entries. */
  compat: string[] | null;
  /** Override the advertised MD5. */
  md5?: string;
  /** Leave the addon out of filelist.json (e.g. newly uploaded). */
  notInList?: boolean;
  /** Last update, ms since epoch. Default: NOW. */
  date?: number;
}

const NOW = Date.UTC(2026, 11, 14);

function fakeWowi(addons: FakeAddon[]) {
  const calls: string[] = [];
  const zips = new Map(
    addons.map((a) => {
      const files: Record<string, Uint8Array> = {};
      for (const f of a.folders) files[`${f}/${f}.toc`] = strToU8("## Interface: 120107\n");
      return [a.id, zipSync(files)];
    }),
  );
  const fetchImpl = (async (input: string | URL | Request) => {
    const url = String(input);
    calls.push(url);
    if (url === `${API}/filelist.json`) {
      return Response.json(
        addons
          .filter((a) => !a.notInList)
          .map((a) => ({
            UID: a.id,
            UIName: a.name,
            UIFileInfoURL: `https://www.wowinterface.com/downloads/info${a.id}-X.html`,
            UICompatibility: a.compat?.map((version) => ({ version, name: "x" })) ?? null,
            UIDir: a.folders,
          })),
      );
    }
    let m = /\/filedetails\/(\d+)\.json$/.exec(url);
    if (m) {
      const a = addons.find((x) => x.id === m![1]);
      if (!a) return Response.json({ ERROR: "No AddOn found." }, { status: 404 });
      const zip = zips.get(a.id)!;
      return Response.json([
        {
          UID: a.id,
          UIName: a.name,
          UIVersion: a.version,
          UIMD5: a.md5 ?? createHash("md5").update(zip).digest("hex"),
          UIFileName: `${a.name}-${a.version}.zip`,
          UIDownload: `https://cdn.wowinterface.com/downloads/getfile.php?id=${a.id}&d=1&minion`,
          UIDate: a.date ?? NOW,
        },
      ]);
    }
    m = /getfile\.php\?id=(\d+)/.exec(url);
    if (m) return new Response(zips.get(m[1]!)!, { headers: { "content-type": "application/zip" } });
    return new Response("unexpected", { status: 500 });
  }) as typeof fetch;
  return { fetch: fetchImpl, calls };
}

const BARTENDER: FakeAddon = {
  id: "11190",
  name: "Bartender4",
  version: "4.19.3",
  folders: ["Bartender4"],
  compat: ["2.5.6", "5.5.4", "1.15.9", "12.1.7"],
};
const retail = { flavor: "retail", channel: CHANNEL.STABLE } as const;

// ---- tests -----------------------------------------------------------------

describe("parseWowiRef and routing", () => {
  test.each([
    ["wowinterface:5086", "5086"],
    ["wowi:05086", "5086"],
    ["https://www.wowinterface.com/downloads/info5086-BigWigsBossmods.html", "5086"],
    ["wowinterface.com/downloads/download11190-Bartender4", "11190"],
    ["https://www.wowinterface.com/downloads/fileinfo.php?id=11190", "11190"],
  ])("%p -> %p", (input, id) => {
    expect(parseWowiRef(input)).toBe(id);
  });

  test("rejects names and other pages", () => {
    expect(() => parseWowiRef("wowi:bartender")).toThrow(/wowinterface:<id>/);
    expect(() => parseWowiRef("https://www.wowinterface.com/forums/")).toThrow();
  });

  test("routes WoWInterface input to its source", () => {
    const { fetch } = fakeWowi([]);
    const sources = [createTukuiSource({ fetch }), createWowiSource({ fetch }), createGitHubSource({ fetch })];
    expect(routeInput("wowi:5086", sources).id).toBe("wowinterface");
    expect(routeInput("https://www.wowinterface.com/downloads/info5086", sources).id).toBe("wowinterface");
    expect(routeInput("BigWigsMods/BigWigs", sources).id).toBe("github");
  });
});

describe("WoWInterface source", () => {
  test("resolves version, title, page and checksum", async () => {
    const pkg = await createWowiSource({ fetch: fakeWowi([BARTENDER]).fetch, now: () => NOW }).resolve("11190", retail);
    expect(pkg).toMatchObject({
      ref: "11190",
      version: "4.19.3",
      title: "Bartender4",
      packageName: "Bartender4-4.19.3.zip",
      pageUrl: "https://www.wowinterface.com/downloads/info11190-X.html",
      warnings: [],
    });
  });

  test("refuses flavors the addon isn't marked for", async () => {
    const source = createWowiSource({ fetch: fakeWowi([{ ...BARTENDER, compat: ["1.15.9"] }]).fetch, now: () => NOW });
    await expect(source.resolve("11190", retail)).rejects.toThrow(/isn't marked for retail.*\(marked: classic\)/);
  });

  test("warns instead of refusing when no game versions are listed", async () => {
    for (const addon of [{ ...BARTENDER, compat: null }, { ...BARTENDER, notInList: true }]) {
      const pkg = await createWowiSource({ fetch: fakeWowi([addon]).fetch, now: () => NOW }).resolve("11190", retail);
      expect(pkg.warnings).toEqual([expect.stringMatching(/lists no game versions/)]);
    }
  });

  test("warns about addons not updated for over a year", async () => {
    const old = { ...BARTENDER, date: Date.UTC(2020, 6, 1) };
    const source = createWowiSource({ fetch: fakeWowi([old]).fetch, now: () => NOW });
    expect((await source.resolve("11190", retail)).warnings).toEqual([
      "Bartender4 was last updated on WoWInterface on 2020-07-01 and may be abandoned there",
    ]);
  });

  test("reports unknown IDs", async () => {
    await expect(createWowiSource({ fetch: fakeWowi([]).fetch, now: () => NOW }).resolve("999", retail)).rejects.toThrow(
      /not found on WoWInterface/,
    );
  });

  test("checks the MD5 and rejects a mismatch", async () => {
    const ok = createWowiSource({ fetch: fakeWowi([BARTENDER]).fetch, now: () => NOW });
    expect((await ok.download(await ok.resolve("11190", retail))).verifiedBy).toBe("md5");

    const bad = createWowiSource({ fetch: fakeWowi([{ ...BARTENDER, md5: "0".repeat(32) }]).fetch });
    await expect(bad.download(await bad.resolve("11190", retail))).rejects.toThrow(/MD5 mismatch/);
  });

  test("fetches the file list once per source instance", async () => {
    const other = { ...BARTENDER, id: "9085", name: "Dominos", folders: ["Dominos"] };
    const fake = fakeWowi([BARTENDER, other]);
    const source = createWowiSource({ fetch: fake.fetch });
    await source.resolve("11190", retail);
    await source.resolve("9085", retail);
    expect(fake.calls.filter((u) => u.endsWith("/filelist.json"))).toHaveLength(1);
  });
});

describe("WoWInterface catalog cache", () => {
  let dir: string;
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "addonvalet-wowi-cache-"));
  });
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  test("reuses the cached catalog across runs and warns when it falls back to a stale copy", async () => {
    const fake = fakeWowi([BARTENDER]);
    let clock = NOW;
    const listCalls = () => fake.calls.filter((u) => u.endsWith("/filelist.json")).length;
    const run = (fetchImpl: typeof fetch) =>
      createWowiSource({ fetch: fetchImpl, now: () => clock, cache: createJsonCache({ dir, now: () => clock }) }).resolve(
        "11190",
        retail,
      );

    await run(fake.fetch);
    await run(fake.fetch); // a second "command": served from disk
    expect(listCalls()).toBe(1);

    clock += 2 * 60 * 60 * 1000; // past max-age (default 1 h; the fake sends no Cache-Control)
    const catalogDown = (async (input: string | URL | Request, init?: RequestInit) => {
      if (String(input).endsWith("/filelist.json")) throw new TypeError("network down");
      return fake.fetch(input, init);
    }) as typeof fetch;
    const pkg = await run(catalogDown);
    expect(pkg.warnings).toEqual([expect.stringMatching(/couldn't refresh the WoWInterface file list.*2026-12-14 00:00 UTC/)]);
  });
});

describe("installing from WoWInterface", () => {
  let root: string;
  let layout: InstallLayout;
  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "addonvalet-wowi-"));
    const addonsDir = join(root, "_retail_", "Interface", "AddOns");
    layout = { addonsDir, stateDir: defaultStateDir(addonsDir) };
  });
  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  test("installs and records the title", async () => {
    const r = await installAddon(layout, createWowiSource({ fetch: fakeWowi([BARTENDER]).fetch, now: () => NOW }), {
      input: "wowi:11190",
      ...retail,
    });
    expect(r).toMatchObject({
      status: "installed",
      key: "wowinterface:11190",
      title: "Bartender4",
      folders: ["Bartender4"],
      verifiedBy: "md5",
    });
  });
});
