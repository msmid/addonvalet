import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { strToU8, zipSync } from "fflate";
import { extractPackage, safeEntrySegments, UnsafeArchiveError } from "../src/core/extract.ts";

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "addonvalet-extract-"));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe("safeEntrySegments", () => {
  test.each([
    "../evil.lua",
    "Addon/../../evil.lua",
    "..\\evil.lua",
    "/etc/passwd",
    "\\\\server\\share\\x",
    "C:\\Windows\\x.dll",
    "c:evil",
    "Addon/\0.lua",
  ])("rejects %p", (name) => {
    expect(() => safeEntrySegments(name)).toThrow(UnsafeArchiveError);
  });

  test("normalises backslashes and dot segments", () => {
    expect(safeEntrySegments("Addon\\./Libs\\x.lua")).toEqual(["Addon", "Libs", "x.lua"]);
  });
});

describe("extractPackage", () => {
  test("writes files and returns top-level addon folders", async () => {
    const zip = zipSync({
      "B/B.toc": strToU8("## Interface: 1"),
      "A/A.toc": strToU8("## Interface: 1"),
      "A/Libs/x.lua": strToU8("print(1)"),
      "C/": new Uint8Array(),
    });
    expect(await extractPackage(zip, dir)).toEqual(["A", "B", "C"]);
    expect(await readFile(join(dir, "A/Libs/x.lua"), "utf8")).toBe("print(1)");
    expect((await readdir(dir)).sort()).toEqual(["A", "B", "C"]);
  });

  test("rejects zip-slip before writing anything", async () => {
    const zip = zipSync({ "A/A.toc": strToU8("x"), "../escape.lua": strToU8("x") });
    await expect(extractPackage(zip, join(dir, "out"))).rejects.toThrow(UnsafeArchiveError);
    expect(await readdir(dir)).toEqual([]);
  });

  test("rejects files at the package root", async () => {
    const zip = zipSync({ "README.md": strToU8("x"), "A/A.toc": strToU8("x") });
    await expect(extractPackage(zip, dir)).rejects.toThrow(/package root/);
  });
});
