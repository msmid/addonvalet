import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LocationError, resolveLocation } from "../src/core/location.ts";

let wow: string;
beforeEach(async () => {
  wow = await mkdtemp(join(tmpdir(), "wpm-wow-"));
});
afterEach(async () => {
  await rm(wow, { recursive: true, force: true });
});

describe("resolveLocation with wowDir", () => {
  test("derives AddOns from the flavor's game folder", async () => {
    expect(await resolveLocation({ wowDir: wow, flavor: "retail" })).toEqual({
      addonsDir: join(wow, "_retail_", "Interface", "AddOns"),
      flavor: "retail",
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

test("rejects both folders, and neither", async () => {
  await expect(resolveLocation({ wowDir: wow, addonsDir: wow })).rejects.toThrow(/not both/);
  await expect(resolveLocation({})).rejects.toThrow(/WPM_WOW_DIR/);
});
