import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createJsonCache, defaultCacheDir, maxAgeFromCacheControl } from "../src/core/cache.ts";

const URL_ = "https://example.test/catalog.json";
const HOUR = 60 * 60 * 1000;
const T0 = Date.UTC(2026, 11, 14, 12);

let dir: string;
let clock: number;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "adv-cache-"));
  clock = T0;
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

/** A server whose body and availability the test controls; counts requests. */
function server(initial: unknown, cacheControl: string | null = "max-age=3600") {
  const state = { body: initial as unknown, down: false, status: 200, calls: 0 };
  const fetchImpl = (async () => {
    state.calls++;
    if (state.down) throw new TypeError("network down");
    const headers: Record<string, string> = {};
    if (cacheControl) headers["cache-control"] = cacheControl;
    return new Response(JSON.stringify(state.body), { status: state.status, headers });
  }) as unknown as typeof fetch;
  return { state, fetch: fetchImpl };
}

function cache(opts: { refresh?: boolean } = {}) {
  return createJsonCache({ dir, now: () => clock, ...opts });
}

describe("createJsonCache", () => {
  test("serves a fresh copy without a request, then downloads again after max-age", async () => {
    const s = server({ v: 1 });
    expect(await cache().get("w/list", URL_, { fetch: s.fetch })).toMatchObject({ value: { v: 1 }, hit: "network" });

    s.state.body = { v: 2 };
    clock += HOUR - 1;
    expect(await cache().get("w/list", URL_, { fetch: s.fetch })).toMatchObject({ value: { v: 1 }, hit: "fresh" });
    expect(s.state.calls).toBe(1);

    clock += 2;
    expect(await cache().get("w/list", URL_, { fetch: s.fetch })).toMatchObject({ value: { v: 2 }, hit: "network" });
    expect(s.state.calls).toBe(2);
  });

  test("uses the default max-age when the response has none", async () => {
    const s = server({ v: 1 }, null);
    const c = createJsonCache({ dir, now: () => clock, defaultMaxAgeMs: 10 });
    await c.get("k", URL_, { fetch: s.fetch });
    clock += 11;
    await c.get("k", URL_, { fetch: s.fetch });
    expect(s.state.calls).toBe(2);
  });

  test("falls back to a stale copy when the download fails, within the stale limit", async () => {
    const s = server({ v: 1 });
    await cache().get("k", URL_, { fetch: s.fetch });
    s.state.down = true;
    clock += 3 * 24 * HOUR;
    expect(await cache().get("k", URL_, { fetch: s.fetch })).toEqual({ value: { v: 1 }, hit: "stale", fetchedAt: T0 });

    clock = T0 + 8 * 24 * HOUR;
    await expect(cache().get("k", URL_, { fetch: s.fetch })).rejects.toThrow(/network down/);
  });

  test("treats an error status like a failed download", async () => {
    const s = server({ v: 1 });
    await cache().get("k", URL_, { fetch: s.fetch });
    s.state.status = 503;
    clock += 2 * HOUR;
    expect((await cache().get("k", URL_, { fetch: s.fetch })).hit).toBe("stale");
  });

  test("fails without a copy when the download fails", async () => {
    const s = server({ v: 1 });
    s.state.down = true;
    await expect(cache().get("k", URL_, { fetch: s.fetch })).rejects.toThrow();
  });

  test("revalidates with the ETag and keeps the copy's max-age when a 304 omits it", async () => {
    let body = JSON.stringify({ v: 1 });
    const seen: Array<string | null> = [];
    const fetchImpl = (async (_url: string, init?: RequestInit) => {
      const inm = new Headers(init?.headers).get("if-none-match");
      seen.push(inm);
      if (inm === '"e1"' && body === JSON.stringify({ v: 1 })) return new Response(null, { status: 304 });
      const etag = body === JSON.stringify({ v: 1 }) ? '"e1"' : '"e2"';
      return new Response(body, { headers: { etag, "cache-control": "max-age=60" } });
    }) as unknown as typeof fetch;

    await cache().get("k", URL_, { fetch: fetchImpl });
    clock += 61_000;
    expect(await cache().get("k", URL_, { fetch: fetchImpl })).toMatchObject({ value: { v: 1 }, hit: "revalidated" });
    expect(seen).toEqual([null, '"e1"']);

    body = JSON.stringify({ v: 2 });
    clock += 61_000; // only 60 s fresh after the 304, not the 1 h default
    expect(await cache().get("k", URL_, { fetch: fetchImpl })).toMatchObject({ value: { v: 2 }, hit: "network" });
  });

  test("refresh downloads even when the copy is fresh", async () => {
    const s = server({ v: 1 });
    await cache().get("k", URL_, { fetch: s.fetch });
    s.state.body = { v: 2 };
    expect(await cache({ refresh: true }).get("k", URL_, { fetch: s.fetch })).toMatchObject({ value: { v: 2 }, hit: "network" });
  });

  test("replaces a corrupt copy", async () => {
    const s = server({ v: 1 });
    await cache().get("k", URL_, { fetch: s.fetch });
    await writeFile(join(dir, "k.json"), "{not json");
    expect(await cache().get("k", URL_, { fetch: s.fetch })).toMatchObject({ value: { v: 1 }, hit: "network" });
  });

  test("ignores a copy made for another URL", async () => {
    const s = server({ v: 1 });
    await cache().get("k", URL_, { fetch: s.fetch });
    await cache().get("k", "https://example.test/other.json", { fetch: s.fetch });
    expect(s.state.calls).toBe(2);
  });

  test("leaves no temp files behind and rejects unsafe keys", async () => {
    const s = server({ v: 1 });
    await cache().get("w/list", URL_, { fetch: s.fetch });
    expect((await readdir(join(dir, "w"))).sort()).toEqual(["list.json", "list.meta.json"]);
    await expect(cache().get("../escape", URL_, { fetch: s.fetch })).rejects.toThrow(/invalid cache key/);
  });
});

describe("cache helpers", () => {
  test("maxAgeFromCacheControl", () => {
    expect(maxAgeFromCacheControl("public, max-age=3600")).toBe(3600_000);
    expect(maxAgeFromCacheControl("no-store")).toBe(0);
    expect(maxAgeFromCacheControl("public")).toBeUndefined();
    expect(maxAgeFromCacheControl(null)).toBeUndefined();
  });

  test("defaultCacheDir per platform", () => {
    expect(defaultCacheDir("darwin", {}, "/Users/me")).toBe("/Users/me/Library/Caches/addonvalet");
    expect(defaultCacheDir("linux", {}, "/home/me")).toBe("/home/me/.cache/addonvalet");
    expect(defaultCacheDir("linux", { XDG_CACHE_HOME: "/xdg" }, "/home/me")).toBe("/xdg/addonvalet");
    expect(defaultCacheDir("win32", { LOCALAPPDATA: "C:\\L" }, "C:\\U")).toBe("C:\\L\\addonvalet\\Cache");
    expect(defaultCacheDir("win32", {}, "C:\\U")).toBe("C:\\U\\AppData\\Local\\addonvalet\\Cache");
  });
});
