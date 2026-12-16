import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FolderConflictError, installAddon } from "../src/core/addons.ts";
import { defaultStateDir, type InstallLayout } from "../src/core/install.ts";
import { readManifest, writeManifest } from "../src/core/manifest.ts";
import { createGitHubSource, parseGitHubRef } from "../src/sources/github.ts";
import { CHANNEL } from "../src/sources/source.ts";
import { addonZip, type FakeRelease, fakeGitHub, releaseJson } from "./support/github-fake.ts";

// ---- tests -----------------------------------------------------------------

describe("parseGitHubRef", () => {
  test.each([
    ["BigWigsMods/BigWigs", "BigWigsMods/BigWigs"],
    ["https://github.com/BigWigsMods/BigWigs", "BigWigsMods/BigWigs"],
    ["github.com/WeakAuras/WeakAuras2.git", "WeakAuras/WeakAuras2"],
    ["https://github.com/Questie/Questie/releases/latest", "Questie/Questie"],
    ["github:Owner/Repo/", "Owner/Repo"],
  ])("%p -> %p", (input, ref) => {
    expect(parseGitHubRef(input)).toBe(ref);
  });

  test("rejects non-repo input", () => {
    expect(() => parseGitHubRef("just-a-name")).toThrow();
    expect(() => parseGitHubRef("../../etc")).toThrow();
  });
});

describe("GitHub source resolve", () => {
  const zipA = addonZip({ A: "1" });
  const gh = fakeGitHub({
    "o/multi": [
      { tag: "v3-beta", prerelease: true, assets: [releaseJson([{ filename: "m-3.zip", flavors: ["mainline"] }]), { name: "m-3.zip", bytes: zipA }] },
      { tag: "v2-draft", draft: true, assets: [] },
      {
        tag: "v2",
        assets: [
          releaseJson([
            { filename: "m-2-nolib.zip", flavors: ["mainline"], nolib: true },
            { filename: "m-2.zip", flavors: ["mainline"], version: "2.0.0" },
            { filename: "m-2-classic.zip", flavors: ["classic", "bcc"] },
          ]),
          { name: "m-2-nolib.zip", bytes: zipA },
          { name: "m-2.zip", bytes: zipA },
          { name: "m-2-classic.zip", bytes: zipA },
        ],
      },
    ],
    "o/norelease": [{ tag: "v1", assets: [{ name: "a.zip", bytes: zipA }] }],
  });
  const source = createGitHubSource({ fetch: gh.fetch });

  test("picks the latest stable release, matching flavor, preferring nolib:false", async () => {
    const pkg = await source.resolve("o/multi", { flavor: "retail", channel: CHANNEL.STABLE });
    expect(pkg.packageName).toBe("m-2.zip");
    expect(pkg.version).toBe("2.0.0");
  });

  test("falls back to the tag when release.json has no version", async () => {
    const pkg = await source.resolve("o/multi", { flavor: "classic", channel: CHANNEL.STABLE });
    expect(pkg.packageName).toBe("m-2-classic.zip");
    expect(pkg.version).toBe("v2");
  });

  test("allows prereleases on the prerelease channel", async () => {
    const pkg = await source.resolve("o/multi", { flavor: "retail", channel: CHANNEL.PRERELEASE });
    expect(pkg.version).toBe("v3-beta");
  });

  test("says which flavors exist when the wanted one doesn't", async () => {
    await expect(source.resolve("o/multi", { flavor: "mists", channel: CHANNEL.STABLE })).rejects.toThrow(
      /no package for mists \(offers: mainline, classic, bcc\)/,
    );
  });

  test("refuses releases without release.json", async () => {
    await expect(source.resolve("o/norelease", { flavor: "retail", channel: CHANNEL.STABLE })).rejects.toThrow(/no release.json/);
  });
});

describe("GitHub source download", () => {
  test("does not send the token to the redirect host", async () => {
    const zip = addonZip({ A: "1" });
    const gh = fakeGitHub({ "o/r": [{ tag: "v1", assets: [releaseJson([{ filename: "a.zip", flavors: ["mainline"] }]), { name: "a.zip", bytes: zip }] }] });
    const source = createGitHubSource({ fetch: gh.fetch, token: "secret" });
    const pkg = await source.resolve("o/r", { flavor: "retail", channel: CHANNEL.STABLE });
    const dl = await source.download(pkg);
    expect(dl.verifiedBy).toBe("sha256");
    for (const r of gh.requests) {
      const auth = r.headers.get("authorization");
      if (r.url.startsWith("https://api.github.com/")) expect(auth).toBe("Bearer secret");
      else expect(auth).toBeNull();
    }
  });

  test("rejects a digest mismatch", async () => {
    const zip = addonZip({ A: "1" });
    const gh = fakeGitHub({
      "o/r": [{ tag: "v1", assets: [releaseJson([{ filename: "a.zip", flavors: ["mainline"] }]), { name: "a.zip", bytes: zip, digest: `sha256:${"0".repeat(64)}` }] }],
    });
    const source = createGitHubSource({ fetch: gh.fetch });
    const pkg = await source.resolve("o/r", { flavor: "retail", channel: CHANNEL.STABLE });
    await expect(source.download(pkg)).rejects.toThrow(/SHA-256 mismatch/);
  });

  test("falls back to a size check for assets without a digest", async () => {
    const zip = addonZip({ A: "1" });
    const gh = fakeGitHub({ "o/r": [{ tag: "v1", assets: [releaseJson([{ filename: "a.zip", flavors: ["mainline"] }]), { name: "a.zip", bytes: zip, digest: null }] }] });
    const source = createGitHubSource({ fetch: gh.fetch });
    const pkg = await source.resolve("o/r", { flavor: "retail", channel: CHANNEL.STABLE });
    expect((await source.download(pkg)).verifiedBy).toBe("size");
  });
});

describe("installAddon end to end", () => {
  let root: string;
  let layout: InstallLayout;
  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "addonvalet-install-"));
    const addonsDir = join(root, "_retail_", "Interface", "AddOns");
    layout = { addonsDir, stateDir: defaultStateDir(addonsDir) };
  });
  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  function repoWith(version: string, folders: Record<string, string>): FakeRelease {
    return {
      tag: version,
      assets: [releaseJson([{ filename: `x-${version}.zip`, flavors: ["mainline"] }]), { name: `x-${version}.zip`, bytes: addonZip(folders) }],
    };
  }
  const req = { input: "o/dbm", flavor: "retail", channel: CHANNEL.STABLE } as const;

  test("installs, reports up-to-date, then updates and removes dropped folders", async () => {
    await mkdir(join(layout.addonsDir, "Unrelated"), { recursive: true });

    let gh = fakeGitHub({ "o/dbm": [repoWith("v1", { "DBM-Core": "1", "DBM-Old": "1" })] });
    const first = await installAddon(layout, createGitHubSource({ fetch: gh.fetch }), req);
    expect(first.status).toBe("installed");
    expect(first).toMatchObject({ folders: ["DBM-Core", "DBM-Old"] });

    const again = await installAddon(layout, createGitHubSource({ fetch: gh.fetch }), req);
    expect(again.status).toBe("up-to-date");

    gh = fakeGitHub({ "o/dbm": [repoWith("v2", { "DBM-Core": "2", "DBM-New": "2" })] });
    const second = await installAddon(layout, createGitHubSource({ fetch: gh.fetch }), req);
    expect(second).toMatchObject({ status: "updated", previousVersion: "v1", version: "v2", removedFolders: ["DBM-Old"] });

    expect((await readdir(layout.addonsDir)).sort()).toEqual(["DBM-Core", "DBM-New", "Unrelated"]);
    expect(await readFile(join(layout.addonsDir, "DBM-Core", "DBM-Core.lua"), "utf8")).toBe("-- 2");
    expect(await readdir(join(layout.stateDir, "staging"))).toEqual([]);

    const manifest = await readManifest(layout.stateDir);
    expect(manifest.addons["github:o/dbm"]).toMatchObject({ version: "v2", folders: ["DBM-Core", "DBM-New"] });
  });

  test("reports unmanaged folders it overwrote", async () => {
    await mkdir(join(layout.addonsDir, "DBM-Core"), { recursive: true });
    await writeFile(join(layout.addonsDir, "DBM-Core", "stale.lua"), "old");
    const gh = fakeGitHub({ "o/dbm": [repoWith("v1", { "DBM-Core": "1" })] });
    const r = await installAddon(layout, createGitHubSource({ fetch: gh.fetch }), req);
    expect(r).toMatchObject({ status: "installed", replacedUnmanaged: ["DBM-Core"] });
    expect(await readdir(join(layout.addonsDir, "DBM-Core"))).not.toContain("stale.lua");
  });

  test("refuses to take folders owned by another addon and leaves AddOns untouched", async () => {
    const gh = fakeGitHub({ "o/dbm": [repoWith("v1", { "DBM-Core": "1" })] });
    await mkdir(join(layout.addonsDir, "DBM-Core"), { recursive: true });
    await writeFile(join(layout.addonsDir, "DBM-Core", "mine.lua"), "other");
    await writeManifest(layout.stateDir, {
      schema: 1,
      addons: {
        "github:other/fork": {
          source: "github",
          ref: "other/fork",
          version: "1",
          flavor: "retail",
          folders: ["DBM-Core"],
          packageName: "fork.zip",
          installedAt: new Date(0).toISOString(),
        },
      },
    });
    await expect(installAddon(layout, createGitHubSource({ fetch: gh.fetch }), req)).rejects.toThrow(FolderConflictError);
    expect(await readFile(join(layout.addonsDir, "DBM-Core", "mine.lua"), "utf8")).toBe("other");
  });
});
