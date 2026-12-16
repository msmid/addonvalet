import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { zipSync, strToU8 } from "fflate";
import { adoptAddons, plainTitle, sameVersion } from "../src/core/adopt.ts";
import { updateAddons } from "../src/core/addons.ts";
import { listPackageFolders, UnsafeArchiveError } from "../src/core/extract.ts";
import type { Flavor } from "../src/core/flavor.ts";
import { defaultStateDir, type InstallLayout } from "../src/core/install.ts";
import { readManifest, writeManifest } from "../src/core/manifest.ts";
import { parseToc, tocField } from "../src/core/toc.ts";
import { githubRefsFromToc } from "../src/sources/github.ts";
import {
  type ResolvedPackage,
  SOURCE,
  type Source,
  SourceError,
  type SourceId,
  VERIFIED_BY,
} from "../src/sources/source.ts";
import { tukuiRefsFromToc } from "../src/sources/tukui.ts";
import { wowiRefsFromToc } from "../src/sources/wowinterface.ts";
import { addonZip } from "./support/github-fake.ts";

let root: string;
let layout: InstallLayout;
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "adv-adopt-"));
  const addonsDir = join(root, "_retail_", "Interface", "AddOns");
  await mkdir(addonsDir, { recursive: true });
  layout = { addonsDir, stateDir: defaultStateDir(addonsDir) };
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

/** An addon folder on disk with a TOC holding these fields. */
async function onDisk(folder: string, fields: Record<string, string> = {}): Promise<void> {
  await mkdir(join(layout.addonsDir, folder), { recursive: true });
  const lines = ["## Interface: 120107", ...Object.entries(fields).map(([k, v]) => `## ${k}: ${v}`), `${folder}.lua`];
  await writeFile(join(layout.addonsDir, folder, `${folder}.toc`), `${lines.join("\n")}\n`);
  await writeFile(join(layout.addonsDir, folder, `${folder}.lua`), "-- installed by hand\n");
}

interface FakeAddon {
  version: string;
  /** Package folders, each with the version its TOC says. */
  folders: string[];
  title?: string;
  stale?: boolean;
  flavors?: Flavor[];
  /** The source lists its folders (like Tukui), so no download is needed to learn them. */
  listsFolders?: boolean;
}

/** A source whose TOC link is the field `X-Fake-<id>`. */
function fakeSource(id: SourceId, addons: Record<string, FakeAddon>) {
  const downloads: string[] = [];
  const source: Source = {
    id,
    claims: () => false,
    parseRef: (input) => input.replace(/^[a-z]+:/, ""), // update passes the display form, e.g. wowinterface:11190
    refsFromToc: (_folder, toc) => {
      const v = tocField(toc, `X-Fake-${id}`);
      return v ? [v] : [];
    },
    async resolve(ref, { flavor }): Promise<ResolvedPackage> {
      const a = addons[ref];
      if (!a) throw new SourceError(`not found: ${ref}`);
      if (a.flavors && !a.flavors.includes(flavor)) throw new SourceError(`no package for ${flavor}`);
      return {
        source: id,
        ref,
        version: a.version,
        packageName: `${ref}-${a.version}.zip`,
        title: a.title,
        stale: a.stale,
        expectedFolders: a.listsFolders ? a.folders : undefined,
      };
    },
    async download(pkg) {
      downloads.push(pkg.ref);
      const a = addons[pkg.ref]!;
      return { bytes: addonZip(Object.fromEntries(a.folders.map((f) => [f, a.version]))), verifiedBy: VERIFIED_BY.SHA256 };
    },
  };
  return { source, downloads };
}

const retail = { flavor: "retail" } as const;

describe("adoptAddons", () => {
  test("adopts every folder of the linked package and records the source's version when it matches", async () => {
    await onDisk("BigWigs", { Version: "431.1", "X-Fake-wowinterface": "5086" });
    await onDisk("BigWigs_Core", { Version: "431.1", Dependencies: "BigWigs" });
    await onDisk("BigWigs_Options", { Version: "431.1", Dependencies: "BigWigs" });
    const wowi = fakeSource(SOURCE.WOWINTERFACE, {
      "5086": { version: "v431.1", folders: ["BigWigs", "BigWigs_Core", "BigWigs_Options"], title: "BigWigs" },
    });

    const report = await adoptAddons(layout, [wowi.source], retail);

    expect(report.unmatched).toEqual([]);
    expect(report.adopted).toMatchObject([
      {
        key: "wowinterface:5086",
        version: "v431.1",
        latestVersion: "v431.1",
        current: true,
        folders: ["BigWigs", "BigWigs_Core", "BigWigs_Options"],
        missingFolders: [],
        linkedFrom: "BigWigs",
      },
    ]);
    expect((await readManifest(layout.stateDir)).addons["wowinterface:5086"]).toMatchObject({
      version: "v431.1",
      flavor: "retail",
      folders: ["BigWigs", "BigWigs_Core", "BigWigs_Options"],
      packageName: "5086-v431.1.zip",
      adopted: true,
    });
    // Nothing on disk changed.
    expect(await readFile(join(layout.addonsDir, "BigWigs", "BigWigs.lua"), "utf8")).toBe("-- installed by hand\n");
  });

  test("records the installed version when it differs, and update then installs the source's", async () => {
    await onDisk("Bartender4", { Version: "4.19.0", "X-Fake-wowinterface": "11190" });
    const wowi = fakeSource(SOURCE.WOWINTERFACE, { "11190": { version: "4.19.3", folders: ["Bartender4"] } });

    const [adopted] = (await adoptAddons(layout, [wowi.source], retail)).adopted;
    expect(adopted).toMatchObject({ version: "4.19.0", latestVersion: "4.19.3", current: false });
    expect((await readManifest(layout.stateDir)).addons["wowinterface:11190"]!.packageName).toBeUndefined();

    const [updated] = await updateAddons(layout, [wowi.source], { flavor: "retail" });
    expect(updated).toMatchObject({ status: "updated", previousVersion: "4.19.0", version: "4.19.3" });
    const entry = (await readManifest(layout.stateDir)).addons["wowinterface:11190"]!;
    expect(entry.adopted).toBeUndefined();
    expect(await readFile(join(layout.addonsDir, "Bartender4", "Bartender4.lua"), "utf8")).toBe("-- 4.19.3");
  });

  test("prefers GitHub, and falls back to the next link when one fails", async () => {
    await onDisk("Both", { "X-Fake-github": "o/both", "X-Fake-wowinterface": "1" });
    await onDisk("Fallback", { "X-Fake-github": "o/missing", "X-Fake-wowinterface": "2" });
    const gh = fakeSource(SOURCE.GITHUB, { "o/both": { version: "1", folders: ["Both"] } });
    const wowi = fakeSource(SOURCE.WOWINTERFACE, {
      "1": { version: "1", folders: ["Both"] },
      "2": { version: "1", folders: ["Fallback"] },
    });

    const report = await adoptAddons(layout, [wowi.source, gh.source], retail);

    expect(report.adopted.map((a) => a.key)).toEqual(["github:o/both", "wowinterface:2"]);
    expect(wowi.downloads).toEqual(["2"]);
  });

  test("a bigger package claims a folder that also links to its own package", async () => {
    // APlugin sorts first and links to itself, but ZPack's package contains it.
    await onDisk("APlugin", { "X-Fake-github": "o/aplugin" });
    await onDisk("ZPack", { "X-Fake-github": "o/zpack" });
    const gh = fakeSource(SOURCE.GITHUB, {
      "o/aplugin": { version: "1", folders: ["APlugin"] },
      "o/zpack": { version: "1", folders: ["APlugin", "ZPack"] },
    });

    const report = await adoptAddons(layout, [gh.source], retail);

    expect(report.adopted.map((a) => [a.key, a.folders])).toEqual([["github:o/zpack", ["APlugin", "ZPack"]]]);
    expect(report.unmatched).toEqual([]);
  });

  test("won't adopt from an abandoned copy that differs from what's installed", async () => {
    await onDisk("Old", { Version: "12.20.0", "X-Fake-wowinterface": "24994" });
    await onDisk("Same", { Version: "1.0", "X-Fake-wowinterface": "7" });
    const wowi = fakeSource(SOURCE.WOWINTERFACE, {
      "24994": { version: "6.2.5", folders: ["Old"], stale: true },
      "7": { version: "1.0", folders: ["Same"], stale: true },
    });

    const report = await adoptAddons(layout, [wowi.source], retail);

    expect(report.adopted.map((a) => a.key)).toEqual(["wowinterface:7"]);
    expect(report.unmatched).toMatchObject([{ folders: ["Old"], reasons: [expect.stringContaining("could downgrade")] }]);
    expect(wowi.downloads).toEqual(["7"]);
  });

  test("rejects a link whose package doesn't contain the folder", async () => {
    await onDisk("Mine", { "X-Fake-wowinterface": "9" });
    const wowi = fakeSource(SOURCE.WOWINTERFACE, { "9": { version: "1", folders: ["SomethingElse"] } });

    const report = await adoptAddons(layout, [wowi.source], retail);

    expect(report.adopted).toEqual([]);
    expect(report.unmatched[0]!.reasons).toEqual(["wowinterface:9: its package doesn't contain Mine"]);
  });

  test("won't adopt a package that includes a folder another addon owns", async () => {
    await onDisk("Shared");
    await onDisk("New", { "X-Fake-github": "o/new" });
    await writeManifest(layout.stateDir, {
      schema: 1,
      addons: {
        "github:o/owner": {
          source: SOURCE.GITHUB,
          ref: "o/owner",
          version: "1",
          flavor: "retail",
          folders: ["Shared"],
          installedAt: "2026-12-01T00:00:00.000Z",
        },
      },
    });
    const gh = fakeSource(SOURCE.GITHUB, { "o/new": { version: "1", folders: ["New", "Shared"] } });

    const report = await adoptAddons(layout, [gh.source], retail);

    expect(report.adopted).toEqual([]);
    expect(report.unmatched).toMatchObject([
      { folders: ["New"], reasons: ["o/new: its package overlaps folders that belong to another addon: Shared (github:o/owner)"] },
    ]);
  });

  test("uses the source's folder list when it has one, and reports folders missing from AddOns", async () => {
    await onDisk("ElvUI", { Version: "v16.04", "X-Fake-tukui": "elvui" });
    await onDisk("ElvUI_Options", { Dependencies: "ElvUI" });
    const tukui = fakeSource(SOURCE.TUKUI, {
      elvui: { version: "16.04", folders: ["ElvUI", "ElvUI_Libraries", "ElvUI_Options"], listsFolders: true },
    });

    const [adopted] = (await adoptAddons(layout, [tukui.source], retail)).adopted;

    expect(adopted).toMatchObject({ current: true, folders: ["ElvUI", "ElvUI_Options"], missingFolders: ["ElvUI_Libraries"] });
    expect(tukui.downloads).toEqual([]);
  });

  test("checkOnly writes nothing", async () => {
    await onDisk("A", { "X-Fake-github": "o/a" });
    const gh = fakeSource(SOURCE.GITHUB, { "o/a": { version: "1", folders: ["A"] } });

    const report = await adoptAddons(layout, [gh.source], { ...retail, checkOnly: true });

    expect(report.adopted).toHaveLength(1);
    expect(Object.keys((await readManifest(layout.stateDir)).addons)).toEqual([]);
  });

  test("groups unmatched folders under the folder the others depend on", async () => {
    await onDisk("DBM-StatusBarTimers", { Title: "<DBM Core> Status Bar Timers" });
    await onDisk("DBM-Core", {
      Title: "|cffffe00a<|r|cffff7d0aDBM Core|r|cffffe00a>|r Main Core",
      Dependencies: "DBM-StatusBarTimers",
      "X-Curse-Project-ID": "3358",
      "X-Wago-ID": "qv633o6b",
    });
    await onDisk("DBM-GUI", { Dependencies: "DBM-Core" });
    await onDisk("DBM-Raids", { RequiredDeps: "DBM-Core" });
    await onDisk("Loner");
    const gh = fakeSource(SOURCE.GITHUB, {});

    const report = await adoptAddons(layout, [gh.source], retail);

    expect(report.unmatched).toEqual([
      {
        folders: ["DBM-Core", "DBM-GUI", "DBM-Raids", "DBM-StatusBarTimers"],
        title: "<DBM Core> Main Core",
        otherIds: ["CurseForge 3358", "Wago qv633o6b"],
        reasons: [],
      },
      { folders: ["Loner"], title: undefined, otherIds: [], reasons: [] },
    ]);
  });

  test("ignores folders the manifest already owns and hidden folders", async () => {
    await onDisk("Managed", { "X-Fake-github": "o/managed" });
    await mkdir(join(layout.addonsDir, ".git"));
    await writeManifest(layout.stateDir, {
      schema: 1,
      addons: {
        "github:o/managed": {
          source: SOURCE.GITHUB,
          ref: "o/managed",
          version: "1",
          flavor: "retail",
          folders: ["Managed"],
          installedAt: "2026-12-01T00:00:00.000Z",
        },
      },
    });
    const gh = fakeSource(SOURCE.GITHUB, { "o/managed": { version: "1", folders: ["Managed"] } });

    expect(await adoptAddons(layout, [gh.source], retail)).toEqual({ adopted: [], unmatched: [] });
    expect(gh.downloads).toEqual([]);
  });
});

describe("TOC links", () => {
  const toc = (fields: Record<string, string>) =>
    parseToc(Object.entries(fields).map(([k, v]) => `## ${k}: ${v}`).join("\n"));

  test("GitHub: a repo in an X- field; an organization alone or a non-X field isn't one", () => {
    expect(githubRefsFromToc("Dominos", toc({ "X-Website": "https://github.com/tullamods/Dominos" }))).toEqual([
      "tullamods/Dominos",
    ]);
    expect(githubRefsFromToc("A", toc({ "X-Website": "https://github.com/o/a/tree/main", "X-Repo": "github.com/o/a.git" }))).toEqual([
      "o/a",
    ]);
    expect(githubRefsFromToc("BigWigs", toc({ "X-Website": "https://github.com/BigWigsMods" }))).toEqual([]);
    expect(githubRefsFromToc("A", toc({ Notes: "https://github.com/o/a" }))).toEqual([]);
    expect(githubRefsFromToc("A", toc({ "X-Website": "https://www.wowace.com/projects/a" }))).toEqual([]);
  });

  test("WoWInterface: a numeric X-WoWI-ID", () => {
    expect(wowiRefsFromToc("BigWigs", toc({ "X-WoWI-ID": "5086" }))).toEqual(["5086"]);
    expect(wowiRefsFromToc("A", toc({ "X-WoWI-ID": "@wowi-id@" }))).toEqual([]);
    expect(wowiRefsFromToc("A", toc({}))).toEqual([]);
  });

  test("Tukui: the folder name as slug, only with X-Tukui-ProjectID", () => {
    expect(tukuiRefsFromToc("ElvUI", toc({ "X-Tukui-ProjectID": "-2" }))).toEqual(["elvui"]);
    expect(tukuiRefsFromToc("ElvUI_Options", toc({ "X-Tukui-ProjectID": "-2" }))).toEqual([]);
    expect(tukuiRefsFromToc("ElvUI", toc({}))).toEqual([]);
  });
});

describe("helpers", () => {
  test("sameVersion ignores a leading v and case", () => {
    expect(sameVersion("v16.04", "16.04")).toBe(true);
    expect(sameVersion("V431.1", "v431.1")).toBe(true);
    expect(sameVersion("4.19.0", "4.19.3")).toBe(false);
    expect(sameVersion(undefined, "1")).toBe(false);
  });

  test("plainTitle strips color codes, textures and load conditions", () => {
    const toc = parseToc("## Title: |cff1784d1ElvUI|r |cfd9b9b9bMidnight|r [AllowLoadGameType standard]");
    expect(plainTitle(toc)).toBe("ElvUI Midnight");
    expect(plainTitle(parseToc("## Title: |TInterface\\Icons\\x:16|t Foo"))).toBe("Foo");
  });

  test("listPackageFolders reads folder names and applies extract's checks", () => {
    expect(listPackageFolders(addonZip({ B: "1", A: "1" }))).toEqual(["A", "B"]);
    expect(() => listPackageFolders(zipSync({ "readme.txt": strToU8("x") }))).toThrow(UnsafeArchiveError);
    expect(() => listPackageFolders(zipSync({ "../evil/x.lua": strToU8("x") }))).toThrow(UnsafeArchiveError);
  });
});
