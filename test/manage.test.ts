import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { findInstalled, installAddon, NotInstalledError, removeAddon, updateAddons } from "../src/core/addons.ts";
import { createJsonCache } from "../src/core/cache.ts";
import { defaultStateDir, type InstallLayout } from "../src/core/install.ts";
import { isPlainFolderName, readManifest, writeManifest } from "../src/core/manifest.ts";
import { createGitHubSource } from "../src/sources/github.ts";
import { CHANNEL } from "../src/sources/source.ts";
import { createTukuiSource } from "../src/sources/tukui.ts";
import { createWowiSource } from "../src/sources/wowinterface.ts";
import { addonZip, type FakeRelease, fakeGitHub, releaseJson } from "./support/github-fake.ts";

let root: string;
let layout: InstallLayout;
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "adv-manage-"));
  const addonsDir = join(root, "_retail_", "Interface", "AddOns");
  layout = { addonsDir, stateDir: defaultStateDir(addonsDir) };
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

function release(tag: string, folders: Record<string, string>, opts: { prerelease?: boolean } = {}): FakeRelease {
  return {
    tag,
    prerelease: opts.prerelease,
    assets: [releaseJson([{ filename: `x-${tag}.zip`, flavors: ["mainline"] }]), { name: `x-${tag}.zip`, bytes: addonZip(folders) }],
  };
}

const retail = { flavor: "retail", channel: CHANNEL.STABLE } as const;

async function setup() {
  const gh = fakeGitHub({
    "BigWigsMods/BigWigs": [release("v1", { BigWigs: "1", BigWigs_Core: "1" })],
    "o/other": [release("1.0", { Other: "1" })],
  });
  const source = createGitHubSource({ fetch: gh.fetch });
  await installAddon(layout, source, { input: "BigWigsMods/BigWigs", ...retail });
  await installAddon(layout, source, { input: "o/other", ...retail });
  return { gh, source };
}

describe("findInstalled", () => {
  test("matches the exact form, the repo name, the title, case-insensitively", async () => {
    const { source } = await setup();
    const manifest = await readManifest(layout.stateDir);
    manifest.addons["github:o/other"]!.title = "Other Addon";
    const sources = [createTukuiSource(), createWowiSource(), source];

    expect(findInstalled(manifest, "BigWigsMods/BigWigs", sources)).toEqual(["github:bigwigsmods/bigwigs"]);
    expect(findInstalled(manifest, "https://github.com/BigWigsMods/BigWigs", sources)).toEqual(["github:bigwigsmods/bigwigs"]);
    expect(findInstalled(manifest, "bigwigs", sources)).toEqual(["github:bigwigsmods/bigwigs"]);
    expect(findInstalled(manifest, "other addon", sources)).toEqual(["github:o/other"]);
    expect(findInstalled(manifest, "nothing", sources)).toEqual([]);
  });

  test("returns every match when a name is ambiguous", async () => {
    const { source } = await setup();
    const manifest = await readManifest(layout.stateDir);
    manifest.addons["github:o/other"]!.title = "BigWigs";
    expect(findInstalled(manifest, "bigwigs", [source]).sort()).toEqual(["github:bigwigsmods/bigwigs", "github:o/other"]);
  });
});

describe("updateAddons", () => {
  test("checks without downloading, then updates only what changed", async () => {
    const { gh, source } = await setup();
    gh.publish("BigWigsMods/BigWigs", [release("v2", { BigWigs: "2", BigWigs_Core: "2" })]);

    const check = await updateAddons(layout, [source], { flavor: "retail", checkOnly: true });
    expect(check.map((r) => [r.key, r.status])).toEqual([
      ["github:bigwigsmods/bigwigs", "update-available"],
      ["github:o/other", "up-to-date"],
    ]);
    expect((await readManifest(layout.stateDir)).addons["github:bigwigsmods/bigwigs"]!.version).toBe("v1");

    const seen: string[] = [];
    const done = await updateAddons(layout, [source], { flavor: "retail" }, (o) => seen.push(o.status));
    expect(seen).toEqual(["updated", "up-to-date"]);
    expect(done[0]).toMatchObject({ status: "updated", previousVersion: "v1", version: "v2" });
  });

  test("updates only the named addons", async () => {
    const { gh, source } = await setup();
    gh.publish("BigWigsMods/BigWigs", [release("v2", { BigWigs: "2" })]);
    gh.publish("o/other", [release("2.0", { Other: "2" })]);
    const done = await updateAddons(layout, [source], { flavor: "retail", keys: ["github:o/other"] });
    expect(done.map((r) => r.key)).toEqual(["github:o/other"]);
    expect((await readManifest(layout.stateDir)).addons["github:bigwigsmods/bigwigs"]!.version).toBe("v1");
  });

  test("reports a failure and carries on", async () => {
    const { gh, source } = await setup();
    gh.publish("BigWigsMods/BigWigs", [{ tag: "v2", assets: [] }]); // no release.json
    gh.publish("o/other", [release("2.0", { Other: "2" })]);
    const done = await updateAddons(layout, [source], { flavor: "retail" });
    expect(done.map((r) => r.status)).toEqual(["error", "updated"]);
    expect(done[0]).toMatchObject({ error: expect.stringMatching(/no release.json/) });
  });

  test("stays on the channel an addon was installed from", async () => {
    const gh = fakeGitHub({ "o/beta": [release("2.0-beta", { Beta: "2b" }, { prerelease: true }), release("1.0", { Beta: "1" })] });
    const source = createGitHubSource({ fetch: gh.fetch });
    await installAddon(layout, source, { input: "o/beta", flavor: "retail", channel: CHANNEL.PRERELEASE });
    expect((await readManifest(layout.stateDir)).addons["github:o/beta"]!.channel).toBe("prerelease");

    gh.publish("o/beta", [release("3.0-beta", { Beta: "3b" }, { prerelease: true }), release("1.0", { Beta: "1" })]);
    const [r] = await updateAddons(layout, [source], { flavor: "retail" });
    expect(r).toMatchObject({ status: "updated", version: "3.0-beta" });
  });
});

describe("removeAddon", () => {
  test("deletes the addon's folders, keeps everything else, and forgets it", async () => {
    await setup();
    await mkdir(join(layout.addonsDir, "Unmanaged"));
    const r = await removeAddon(layout, "github:bigwigsmods/bigwigs");
    expect(r.removedFolders).toEqual(["BigWigs", "BigWigs_Core"]);
    expect((await readdir(layout.addonsDir)).sort()).toEqual(["Other", "Unmanaged"]);
    expect(Object.keys((await readManifest(layout.stateDir)).addons)).toEqual(["github:o/other"]);
    for (const leftover of ["backup", "staging", "journal"]) {
      expect(await readdir(join(layout.stateDir, leftover)).catch(() => [])).toEqual([]);
    }
  });

  test("tolerates folders that are already gone", async () => {
    await setup();
    await rm(join(layout.addonsDir, "BigWigs_Core"), { recursive: true });
    const r = await removeAddon(layout, "github:bigwigsmods/bigwigs");
    expect(r).toMatchObject({ removedFolders: ["BigWigs"], missingFolders: ["BigWigs_Core"] });
  });

  test("refuses unknown addons and manifest entries with unsafe folder names", async () => {
    await setup();
    await expect(removeAddon(layout, "github:no/such")).rejects.toThrow(NotInstalledError);

    const manifest = await readManifest(layout.stateDir);
    manifest.addons["github:o/other"]!.folders = ["../../outside"];
    await writeManifest(layout.stateDir, manifest);
    await writeFile(join(root, "keep.txt"), "x");
    await expect(removeAddon(layout, "github:o/other")).rejects.toThrow(/invalid folder names/);
    expect(await readdir(root)).toContain("keep.txt");
  });

  test("isPlainFolderName", () => {
    for (const ok of ["BigWigs", "DBM-Core", "Prat-3.0", "a b"]) expect(isPlainFolderName(ok)).toBe(true);
    for (const bad of ["", ".", "..", "a/b", "a\\b", "C:x", "a\0b"]) expect(isPlainFolderName(bad)).toBe(false);
  });
});

describe("GitHub with a cache", () => {
  let cacheDir: string;
  beforeEach(async () => {
    cacheDir = await mkdtemp(join(tmpdir(), "adv-ghcache-"));
  });
  afterEach(async () => {
    await rm(cacheDir, { recursive: true, force: true });
  });

  test("revalidates release lists by ETag and fetches release.json once per asset", async () => {
    let clock = Date.UTC(2026, 11, 14);
    const gh = fakeGitHub({ "o/r": [release("1.0", { R: "1" })] });
    const make = () => createGitHubSource({ fetch: gh.fetch, cache: createJsonCache({ dir: cacheDir, now: () => clock }) });
    const releaseJsonFetches = () => gh.requests.filter((r) => /\/assets\/1$/.test(r.url)).length;

    await make().resolve("o/r", retail);
    expect(releaseJsonFetches()).toBe(1);

    clock += 2 * 60 * 1000; // past max-age=60
    await make().resolve("o/r", retail);
    const last = gh.requests.filter((r) => r.url.includes("/releases?")).at(-1)!;
    expect(last.headers.get("if-none-match")).toMatch(/^W\//); // conditional request, answered 304
    expect(releaseJsonFetches()).toBe(1); // release.json came from the cache

    gh.publish("o/r", [release("2.0", { R: "2" })]);
    clock += 2 * 60 * 1000;
    expect((await make().resolve("o/r", retail)).version).toBe("2.0");
  });

  test("never answers from a stale release list when GitHub fails", async () => {
    let clock = Date.UTC(2026, 11, 14);
    let down = false;
    const gh = fakeGitHub({ "o/r": [release("1.0", { R: "1" })] });
    const flaky = (async (input: string | URL | Request, init?: RequestInit) => {
      if (down) return new Response("{}", { status: 403, headers: { "x-ratelimit-remaining": "0" } });
      return gh.fetch(input, init);
    }) as typeof fetch;
    const make = () => createGitHubSource({ fetch: flaky, cache: createJsonCache({ dir: cacheDir, now: () => clock }) });

    await make().resolve("o/r", retail);
    down = true;
    clock += 2 * 60 * 1000;
    await expect(make().resolve("o/r", retail)).rejects.toThrow(/rate limit/);
  });
});
