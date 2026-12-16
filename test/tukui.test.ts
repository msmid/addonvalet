import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { strToU8, zipSync } from "fflate";
import { installAddon, UnexpectedFoldersError } from "../src/core/addons.ts";
import { flavorFromInterface, interfaceFromGameVersion } from "../src/core/flavor.ts";
import { defaultStateDir, type InstallLayout } from "../src/core/install.ts";
import { createGitHubSource } from "../src/sources/github.ts";
import { routeInput } from "../src/sources/route.ts";
import { CHANNEL } from "../src/sources/source.ts";
import { createTukuiSource, parseTukuiRef, tukuiFlavors } from "../src/sources/tukui.ts";

// ---- fake Tukui -------------------------------------------------------------

const ELVUI_PATCH = ["12.1.5", "1.60.1", "5.5.4", "1.15.9", "2.5.6"];

function zipOf(folders: string[]): Uint8Array {
  const files: Record<string, Uint8Array> = {};
  for (const f of folders) files[`${f}/${f}.toc`] = strToU8("## Interface: 120107\n");
  return zipSync(files);
}

interface FakeTukuiOptions {
  zip?: Uint8Array;
  directories?: string[];
  /** Override the ETag header; null sends none. Default: quoted MD5 of the zip. */
  etag?: string | null;
  downloadStatus?: number;
}

function fakeTukui(opts: FakeTukuiOptions = {}) {
  const zip = opts.zip ?? zipOf(["ElvUI", "ElvUI_Libraries", "ElvUI_Options"]);
  const md5 = createHash("md5").update(zip).digest("hex");
  const addon = {
    id: -2,
    slug: "elvui",
    name: "ElvUI",
    version: "16.04",
    url: "https://api.tukui.org/v1/download/elvui/SIGNED",
    patch: ELVUI_PATCH,
    web_url: "https://tukui.org/elvui",
    directories: opts.directories ?? ["ElvUI", "ElvUI_Libraries", "ElvUI_Options"],
  };
  return (async (input: string | URL | Request) => {
    const url = String(input);
    if (url === "https://api.tukui.org/v1/addon/elvui") return Response.json(addon);
    if (url.startsWith("https://api.tukui.org/v1/addon/")) {
      return Response.json({ status: 404, error: "not found" }, { status: 404 });
    }
    if (url === addon.url) {
      const status = opts.downloadStatus ?? 200;
      if (status !== 200) return Response.json({ status, error: "expired" }, { status });
      const headers: Record<string, string> = { "content-type": "application/zip" };
      const etag = opts.etag === undefined ? `"${md5}"` : opts.etag;
      if (etag !== null) headers.etag = etag;
      return new Response(zip, { headers });
    }
    return new Response("unexpected", { status: 500 });
  }) as typeof fetch;
}

const retail = { flavor: "retail", channel: CHANNEL.STABLE } as const;

// ---- tests -----------------------------------------------------------------

describe("game versions to flavors", () => {
  test.each([
    ["1.15.9", 11509, "classic"],
    ["1.60.1", 16001, "forever"],
    ["2.5.6", 20506, "bcc"],
    ["3.4.5", 30405, "wrath"],
    ["3.80.2", 38002, "titan"],
    ["4.4.2", 40402, "cata"],
    ["5.5.4", 50504, "mists"],
    ["11.1.7", 110107, "retail"],
    ["12.1.5", 120105, "retail"],
  ] as const)("%p -> %p -> %p", (version, iface, flavor) => {
    expect(interfaceFromGameVersion(version)).toBe(iface);
    expect(flavorFromInterface(iface)).toBe(flavor);
  });

  test("accepts major.minor and rejects malformed versions", () => {
    expect(interfaceFromGameVersion("6.2")).toBe(60200);
    expect(interfaceFromGameVersion("12")).toBeUndefined();
    expect(interfaceFromGameVersion("abc")).toBeUndefined();
    expect(interfaceFromGameVersion("1.150.1")).toBeUndefined();
  });

  test("tukuiFlavors maps ElvUI's patch list", () => {
    expect(tukuiFlavors(ELVUI_PATCH).sort()).toEqual(["bcc", "classic", "forever", "mists", "retail"]);
    expect(tukuiFlavors(["garbage"])).toEqual([]);
  });
});

describe("parseTukuiRef and claims", () => {
  const source = createTukuiSource({ fetch: fakeTukui() });

  test.each([
    ["tukui:elvui", "elvui"],
    ["TUKUI:ElvUI", "elvui"],
    ["https://tukui.org/elvui", "elvui"],
    ["www.tukui.org/tukui/", "tukui"],
  ])("%p -> %p", (input, slug) => {
    expect(source.claims(input)).toBe(true);
    expect(parseTukuiRef(input)).toBe(slug);
  });

  test("doesn't claim GitHub input or bare names", () => {
    expect(source.claims("tukui-org/ElvUI")).toBe(false);
    expect(source.claims("elvui")).toBe(false);
  });

  test("rejects paths", () => {
    expect(() => parseTukuiRef("tukui:../x")).toThrow();
  });
});

describe("routeInput", () => {
  const tukui = createTukuiSource({ fetch: fakeTukui() });
  const github = createGitHubSource({ fetch: fakeTukui() });
  const sources = [tukui, github];

  test("sends prefixed and site input to Tukui, owner/repo to GitHub", () => {
    expect(routeInput("tukui:elvui", sources).id).toBe("tukui");
    expect(routeInput("https://tukui.org/elvui", sources).id).toBe("tukui");
    expect(routeInput("BigWigsMods/BigWigs", sources).id).toBe("github");
    expect(routeInput("https://github.com/tukui-org/ElvUI", sources).id).toBe("github");
  });

  test("explains the accepted forms for unknown input", () => {
    expect(() => routeInput("elvui", sources)).toThrow(/tukui:<name>/);
  });
});

describe("Tukui source", () => {
  test("resolves version, page and expected folders", async () => {
    const pkg = await createTukuiSource({ fetch: fakeTukui() }).resolve("elvui", retail);
    expect(pkg).toMatchObject({
      ref: "elvui",
      version: "16.04",
      packageName: "elvui-16.04.zip",
      pageUrl: "https://tukui.org/elvui",
      expectedFolders: ["ElvUI", "ElvUI_Libraries", "ElvUI_Options"],
    });
  });

  test("refuses flavors the patch list doesn't cover", async () => {
    await expect(
      createTukuiSource({ fetch: fakeTukui() }).resolve("elvui", { flavor: "titan", channel: CHANNEL.STABLE }),
    ).rejects.toThrow(/no release for titan \(supports: retail, forever, mists, classic, bcc\)/);
  });

  test("reports unknown addons", async () => {
    await expect(createTukuiSource({ fetch: fakeTukui() }).resolve("nope", retail)).rejects.toThrow(/not found on Tukui/);
  });

  test("checks the download against the ETag MD5", async () => {
    const source = createTukuiSource({ fetch: fakeTukui() });
    const dl = await source.download(await source.resolve("elvui", retail));
    expect(dl.verifiedBy).toBe("md5");
  });

  test("rejects an MD5 mismatch", async () => {
    const source = createTukuiSource({ fetch: fakeTukui({ etag: `"${"0".repeat(32)}"` }) });
    await expect(source.download(await source.resolve("elvui", retail))).rejects.toThrow(/MD5 mismatch/);
  });

  test("ignores ETags that aren't a plain MD5", async () => {
    const source = createTukuiSource({ fetch: fakeTukui({ etag: 'W/"abc-123"' }) });
    expect((await source.download(await source.resolve("elvui", retail))).verifiedBy).not.toBe("md5");
  });

  test("explains an expired download link", async () => {
    const source = createTukuiSource({ fetch: fakeTukui({ downloadStatus: 403 }) });
    await expect(source.download(await source.resolve("elvui", retail))).rejects.toThrow(/may have expired/);
  });
});

describe("installing from Tukui", () => {
  let root: string;
  let layout: InstallLayout;
  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "addonvalet-tukui-"));
    const addonsDir = join(root, "_retail_", "Interface", "AddOns");
    layout = { addonsDir, stateDir: defaultStateDir(addonsDir) };
  });
  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  const req = { input: "tukui:elvui", flavor: "retail", channel: CHANNEL.STABLE } as const;

  test("installs ElvUI's folders under the tukui key", async () => {
    const r = await installAddon(layout, createTukuiSource({ fetch: fakeTukui() }), req);
    expect(r).toMatchObject({
      status: "installed",
      key: "tukui:elvui",
      version: "16.04",
      verifiedBy: "md5",
      folders: ["ElvUI", "ElvUI_Libraries", "ElvUI_Options"],
    });
  });

  test("refuses a package whose folders differ from the listed ones, leaving AddOns empty", async () => {
    const fetchImpl = fakeTukui({ zip: zipOf(["ElvUI", "Surprise"]) });
    await expect(installAddon(layout, createTukuiSource({ fetch: fetchImpl }), req)).rejects.toThrow(
      UnexpectedFoldersError,
    );
    await expect(installAddon(layout, createTukuiSource({ fetch: fetchImpl }), req)).rejects.toThrow(
      /missing: ElvUI_Libraries, ElvUI_Options; unexpected: Surprise/,
    );
    expect(await readdir(layout.addonsDir)).toEqual([]);
  });
});
