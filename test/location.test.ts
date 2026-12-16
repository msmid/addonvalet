import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LocationError, resolveLocation, resolveLocations } from "../src/core/location.ts";

let wow: string;
beforeEach(async () => {
  wow = await mkdtemp(join(tmpdir(), "adv-wow-"));
});
afterEach(async () => {
  await rm(wow, { recursive: true, force: true });
});

describe("resolveLocation with wowDir", () => {
  test("derives AddOns from the flavor's game folder", async () => {
    await mkdir(join(wow, "_retail_"));
    await mkdir(join(wow, "_classic_era_"));
    expect(await resolveLocation({ wowDir: wow, flavor: "retail" })).toMatchObject({
      addonsDir: join(wow, "_retail_", "Interface", "AddOns"),
      flavor: "retail",
      wowDir: wow,
    });
    expect((await resolveLocation({ wowDir: wow, flavor: "classic" })).addonsDir).toBe(
      join(wow, "_classic_era_", "Interface", "AddOns"),
    );
  });

  test("picks the only game folder when no flavor is given", async () => {
    await mkdir(join(wow, "_classic_era_"));
    await mkdir(join(wow, "Data"));
    expect((await resolveLocation({ wowDir: wow })).flavor).toBe("classic");
  });

  test("asks for --flavor when several game folders exist", async () => {
    await mkdir(join(wow, "_retail_"));
    await mkdir(join(wow, "_classic_"));
    await expect(resolveLocation({ wowDir: wow })).rejects.toThrow(/several game folders.*pass --flavor/);
  });

  test("explains when there are no game folders", async () => {
    await expect(resolveLocation({ wowDir: wow })).rejects.toThrow(/no known game folders/);
  });

  test("refuses a flavor whose game folder isn't there, instead of creating it", async () => {
    await mkdir(join(wow, "_retail_"));
    await expect(resolveLocation({ wowDir: wow, flavor: "classic" })).rejects.toThrow(
      /classic isn't installed .*no _classic_era_ folder; found: _retail_/,
    );
  });

  test("points to --addons-dir for flavors without a known folder", async () => {
    await expect(resolveLocation({ wowDir: wow, flavor: "titan" })).rejects.toThrow(/--addons-dir/);
  });

  test("reports an unreadable WoW folder", async () => {
    await expect(resolveLocation({ wowDir: join(wow, "missing") })).rejects.toThrow(LocationError);
  });
});

describe("resolveLocation with addonsDir", () => {
  test("uses the folder as is and guesses the flavor from it", async () => {
    const addonsDir = join(wow, "_retail_", "Interface", "AddOns");
    expect(await resolveLocation({ addonsDir })).toEqual({ addonsDir, flavor: "retail" });
  });

  test("needs --flavor when the path doesn't say", async () => {
    await expect(resolveLocation({ addonsDir: join(wow, "copy") })).rejects.toThrow(/pass --flavor/);
    expect((await resolveLocation({ addonsDir: join(wow, "copy"), flavor: "cata" })).flavor).toBe("cata");
  });
});

test("rejects both folders", async () => {
  await expect(resolveLocation({ wowDir: wow, addonsDir: wow })).rejects.toThrow(/not both/);
});

describe("resolveLocation without a folder", () => {
  const install = (wowDir: string) => ({ wowDir, gameFolders: [], via: "default location" });

  test("uses the one detected install", async () => {
    await mkdir(join(wow, "_retail_"));
    const loc = await resolveLocation({ detect: async () => [install(wow)] });
    expect(loc).toMatchObject({ addonsDir: join(wow, "_retail_", "Interface", "AddOns"), flavor: "retail", wowDir: wow });
    expect(loc.detected?.via).toBe("default location");
  });

  test("explains when nothing or several installs are found", async () => {
    await expect(resolveLocation({ detect: async () => [] })).rejects.toThrow(/couldn't find World of Warcraft.*ADV_WOW_DIR/);
    await expect(resolveLocation({ detect: async () => [install("/a"), install("/b")] })).rejects.toThrow(
      /several World of Warcraft installs \(\/a, \/b\)/,
    );
  });

  test("isn't used when a folder is given", async () => {
    const detect = async () => {
      throw new Error("detection should not run");
    };
    await mkdir(join(wow, "_retail_"));
    await resolveLocation({ wowDir: wow, flavor: "retail", detect });
    await resolveLocation({ addonsDir: join(wow, "_retail_", "Interface", "AddOns"), detect });
  });
});

describe("resolveLocations (TUI)", () => {
  test("lists every installed flavor and starts on retail", async () => {
    await mkdir(join(wow, "_classic_era_"));
    await mkdir(join(wow, "_retail_"));
    await mkdir(join(wow, "Data"));
    const { locations, initial } = await resolveLocations({ wowDir: wow });
    expect(locations.map((l) => [l.flavor, l.addonsDir])).toEqual([
      ["retail", join(wow, "_retail_", "Interface", "AddOns")],
      ["classic", join(wow, "_classic_era_", "Interface", "AddOns")],
    ]);
    expect(locations[initial]!.flavor).toBe("retail");
  });

  test("orders tabs retail first, then the Classic flavors by age", async () => {
    for (const f of ["_forever_", "_classic_", "_retail_", "_anniversary_", "_classic_era_"]) await mkdir(join(wow, f));
    const { locations } = await resolveLocations({ wowDir: wow });
    expect(locations.map((l) => l.flavor)).toEqual(["retail", "classic", "bcc", "mists", "forever"]);
  });

  test("starts on the requested flavor, and refuses one that isn't installed", async () => {
    await mkdir(join(wow, "_classic_era_"));
    await mkdir(join(wow, "_retail_"));
    const { locations, initial } = await resolveLocations({ wowDir: wow, flavor: "classic" });
    expect(locations[initial]!.flavor).toBe("classic");
    await expect(resolveLocations({ wowDir: wow, flavor: "mists" })).rejects.toThrow(LocationError);
  });

  test("with an AddOns folder there is only that one", async () => {
    const addonsDir = join(wow, "_retail_", "Interface", "AddOns");
    await mkdir(addonsDir, { recursive: true });
    expect(await resolveLocations({ addonsDir })).toEqual({ locations: [{ addonsDir, flavor: "retail" }], initial: 0 });
  });

  test("uses detection like the commands do", async () => {
    await mkdir(join(wow, "_retail_"));
    const detect = async () => [{ wowDir: wow, gameFolders: [{ folder: "_retail_", flavor: "retail" as const }], via: "test" }];
    const { locations } = await resolveLocations({ detect });
    expect(locations.map((l) => l.flavor)).toEqual(["retail"]);
    await expect(resolveLocations({ detect: async () => [] })).rejects.toThrow(/couldn't find World of Warcraft/);
  });
});
