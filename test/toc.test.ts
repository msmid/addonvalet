import { describe, expect, test } from "bun:test";
import { flavorFromPath } from "../src/core/flavor.ts";
import { parseToc, selectTocFile, tocField, tocSourceIds } from "../src/core/toc.ts";

const SAMPLE = `\uFEFF## Interface: 120107, 50504
## Title: |cffffd200Big|rWigs
## Notes: Boss mods
## Version: @project-version@
## x-curse-project-id: 2382
## X-WoWI-ID: 5086
# a comment
## SavedVariables: BigWigs3DB

Libs\\LibStub.lua
[Family]\\Core.lua
Loader.xml
`;

describe("parseToc", () => {
  test("reads directives, interface list and files; ignores comments and BOM", () => {
    const toc = parseToc(SAMPLE.replaceAll("\n", "\r\n"));
    expect(toc.interfaces).toEqual([120107, 50504]);
    expect(tocField(toc, "title")).toBe("|cffffd200Big|rWigs");
    expect(tocField(toc, "SavedVariables")).toBe("BigWigs3DB");
    expect(toc.files).toEqual(["Libs\\LibStub.lua", "[Family]\\Core.lua", "Loader.xml"]);
  });

  test("extracts source IDs case-insensitively", () => {
    expect(tocSourceIds(parseToc(SAMPLE))).toEqual({ curseforge: "2382", wowinterface: "5086", wago: undefined });
  });

  test("handles a TOC without Interface", () => {
    expect(parseToc("## Title: X\n").interfaces).toEqual([]);
  });
});

describe("selectTocFile", () => {
  const files = ["Foo.toc", "Foo_Mainline.toc", "Foo-Classic.toc", "Foo_Vanilla.toc", "Foo.lua"];

  test("prefers the flavored TOC for the flavor", () => {
    expect(selectTocFile("Foo", files, "retail")).toBe("Foo_Mainline.toc");
    expect(selectTocFile("Foo", files, "classic")).toBe("Foo_Vanilla.toc");
    expect(selectTocFile("Foo", files, "mists")).toBe("Foo-Classic.toc");
  });

  test("forever reads _Camelot, then _Mainline, never _Classic", () => {
    expect(selectTocFile("Foo", [...files, "Foo_Camelot.toc"], "forever")).toBe("Foo_Camelot.toc");
    expect(selectTocFile("Foo", files, "forever")).toBe("Foo_Mainline.toc");
    expect(selectTocFile("Foo", ["Foo.toc", "Foo_Classic.toc"], "forever")).toBe("Foo.toc");
  });

  test("falls back to the generic TOC, case-insensitively", () => {
    expect(selectTocFile("FOO", ["foo.toc"], "retail")).toBe("foo.toc");
  });

  test("returns undefined when the folder has no matching TOC", () => {
    expect(selectTocFile("Foo", ["Bar.toc"], "retail")).toBeUndefined();
  });
});

describe("flavorFromPath", () => {
  test("recognises game folders as whole path segments", () => {
    expect(flavorFromPath("C:\\Games\\World of Warcraft\\_retail_\\Interface\\AddOns\\")).toBe("retail");
    expect(flavorFromPath("/Applications/World of Warcraft/_classic_era_/Interface/AddOns/")).toBe("classic");
    expect(flavorFromPath("/wow/_classic_/Interface/AddOns")).toBe("mists");
    expect(flavorFromPath("/wow/_anniversary_/Interface/AddOns")).toBe("bcc");
    expect(flavorFromPath("X:\\GAMES\\World of Warcraft\\_forever_\\Interface\\AddOns")).toBe("forever");
    expect(flavorFromPath("/home/me/addons-copy")).toBeUndefined();
  });
});
