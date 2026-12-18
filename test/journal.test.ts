import { afterEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { installAddon, removeAddon } from "../src/core/addons.ts";
import { defaultStateDir, type InstallLayout } from "../src/core/install.ts";
import { recoverIfNeeded, SimulatedCrash } from "../src/core/journal.ts";
import { isProcessAlive, LockedError, withLock } from "../src/core/lock.ts";
import { readManifest } from "../src/core/manifest.ts";
import { createGitHubSource } from "../src/sources/github.ts";
import { CHANNEL } from "../src/sources/source.ts";
import { addonZip, type FakeRelease, fakeGitHub, releaseJson } from "./support/github-fake.ts";

const roots: string[] = [];
afterEach(async () => {
  for (const r of roots.splice(0)) await rm(r, { recursive: true, force: true });
});

function release(tag: string, folders: Record<string, string>): FakeRelease {
  return {
    tag,
    assets: [releaseJson([{ filename: `x-${tag}.zip`, flavors: ["mainline"] }]), { name: `x-${tag}.zip`, bytes: addonZip(folders) }],
  };
}

const retail = { flavor: "retail", channel: CHANNEL.STABLE } as const;
const KEY = "github:bigwigsmods/bigwigs";
const V1 = { BigWigs: "v1", BigWigs_Core: "v1", BigWigs_Old: "v1" };
const V2 = { BigWigs: "v2", BigWigs_Core: "v2", BigWigs_New: "v2" };

/** Every folder in AddOns with the version its files hold ("-" for a folder addonvalet didn't make). */
async function snapshot(layout: InstallLayout): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  for (const name of (await readdir(layout.addonsDir)).sort()) {
    const lua = await readFile(join(layout.addonsDir, name, `${name}.lua`), "utf8").catch(() => "-");
    out[name] = lua.replace(/^-- /, "");
  }
  return out;
}

async function leftovers(layout: InstallLayout): Promise<string[]> {
  const found: string[] = [];
  for (const dir of ["staging", "backup", "journal"]) {
    for (const name of await readdir(join(layout.stateDir, dir)).catch(() => [] as string[])) found.push(`${dir}/${name}`);
  }
  return found;
}

/** BigWigs v1 installed next to an unmanaged folder, with v2 published (drops BigWigs_Old, adds BigWigs_New). */
async function scenario() {
  const root = await mkdtemp(join(tmpdir(), "adv-journal-"));
  roots.push(root);
  const addonsDir = join(root, "_retail_", "Interface", "AddOns");
  const layout: InstallLayout = { addonsDir, stateDir: defaultStateDir(addonsDir) };
  const gh = fakeGitHub({ "BigWigsMods/BigWigs": [release("v1", V1)], "o/other": [release("1.0", { Other: "1.0" })] });
  const source = createGitHubSource({ fetch: gh.fetch });
  await installAddon(layout, source, { input: "BigWigsMods/BigWigs", ...retail });
  await mkdir(join(addonsDir, "Unmanaged"));
  gh.publish("BigWigsMods/BigWigs", [release("v2", V2)]);
  return { layout, source };
}

const BEFORE = { ...V1, Unmanaged: "-" };
const AFTER = { ...V2, Unmanaged: "-" };

function crashAt(step: string) {
  return (s: string) => {
    if (s === step) throw new SimulatedCrash(step);
  };
}

async function updateSteps(): Promise<string[]> {
  const { layout, source } = await scenario();
  const steps: string[] = [];
  await installAddon(layout, source, { input: "BigWigsMods/BigWigs", ...retail }, (s) => steps.push(s));
  return steps;
}

describe("an update that dies part-way", async () => {
  const steps = await updateSteps();

  test("goes through the steps the crash tests stop at", () => {
    expect(steps).toEqual([
      "journal written",
      "moved out BigWigs",
      "moved in BigWigs",
      "moved out BigWigs_Core",
      "moved in BigWigs_Core",
      "moved in BigWigs_New",
      "moved out BigWigs_Old",
      "committed",
    ]);
  });

  for (const step of steps) {
    const committed = step === "committed";
    test(`stopped after "${step}": the next run ${committed ? "finishes it" : "puts v1 back"}`, async () => {
      const { layout, source } = await scenario();
      await expect(
        installAddon(layout, source, { input: "BigWigsMods/BigWigs", ...retail }, crashAt(step)),
      ).rejects.toThrow(SimulatedCrash);

      const recovered = await recoverIfNeeded(layout);
      expect(recovered).toEqual([{ kind: "install", key: KEY, outcome: committed ? "finished" : "undone" }]);
      expect(await snapshot(layout)).toEqual(committed ? AFTER : BEFORE);
      expect((await readManifest(layout.stateDir)).addons[KEY]!.version).toBe(committed ? "v2" : "v1");
      expect(await leftovers(layout)).toEqual([]);
    });
  }

  test("half-way, AddOns really is broken until the next run", async () => {
    const { layout, source } = await scenario();
    await expect(
      installAddon(layout, source, { input: "BigWigsMods/BigWigs", ...retail }, crashAt("moved out BigWigs_Core")),
    ).rejects.toThrow(SimulatedCrash);
    expect(await snapshot(layout)).toEqual({ BigWigs: "v2", BigWigs_Old: "v1", Unmanaged: "-" });
  });

  test("any later change repairs it first", async () => {
    const { layout, source } = await scenario();
    await expect(
      installAddon(layout, source, { input: "BigWigsMods/BigWigs", ...retail }, crashAt("moved in BigWigs_New")),
    ).rejects.toThrow(SimulatedCrash);
    await installAddon(layout, source, { input: "o/other", ...retail });
    expect(await snapshot(layout)).toEqual({ ...BEFORE, Other: "1.0" });
  });

  test("undoing twice changes nothing more (a repair that is itself interrupted)", async () => {
    const { layout, source } = await scenario();
    await expect(
      installAddon(layout, source, { input: "BigWigsMods/BigWigs", ...retail }, crashAt("moved in BigWigs_Core")),
    ).rejects.toThrow(SimulatedCrash);
    const journalDir = join(layout.stateDir, "journal");
    const [name] = await readdir(journalDir);
    const journal = await readFile(join(journalDir, name!), "utf8");
    await recoverIfNeeded(layout);
    await mkdir(journalDir, { recursive: true });
    await writeFile(join(journalDir, name!), journal);
    await recoverIfNeeded(layout);
    expect(await snapshot(layout)).toEqual(BEFORE);
  });
});

describe("a first install that dies part-way", () => {
  test("leaves nothing behind after the next run", async () => {
    const { layout, source } = await scenario();
    await expect(installAddon(layout, source, { input: "o/other", ...retail }, crashAt("moved in Other"))).rejects.toThrow(
      SimulatedCrash,
    );
    expect(await snapshot(layout)).toEqual({ ...BEFORE, Other: "1.0" });
    await recoverIfNeeded(layout);
    expect(await snapshot(layout)).toEqual(BEFORE);
    expect((await readManifest(layout.stateDir)).addons["github:o/other"]).toBeUndefined();
  });
});

describe("an update that fails part-way (a folder can't be moved)", () => {
  test("is undone at once, without waiting for the next run", async () => {
    const { layout, source } = await scenario();
    const fail = (s: string) => {
      if (s === "moved in BigWigs_Core") throw new Error("EPERM: operation not permitted");
    };
    await expect(installAddon(layout, source, { input: "BigWigsMods/BigWigs", ...retail }, fail)).rejects.toThrow(/EPERM/);
    expect(await snapshot(layout)).toEqual(BEFORE);
    expect((await readManifest(layout.stateDir)).addons[KEY]!.version).toBe("v1");
    expect(await leftovers(layout)).toEqual([]);
  });
});

describe("a removal that dies part-way", () => {
  for (const step of ["journal written", "moved out BigWigs", "moved out BigWigs_Core", "moved out BigWigs_Old", "committed"]) {
    const committed = step === "committed";
    test(`stopped after "${step}": the next run ${committed ? "finishes it" : "puts the addon back"}`, async () => {
      const { layout } = await scenario();
      await expect(removeAddon(layout, KEY, crashAt(step))).rejects.toThrow(SimulatedCrash);
      const recovered = await recoverIfNeeded(layout);
      expect(recovered).toEqual([{ kind: "remove", key: KEY, outcome: committed ? "finished" : "undone" }]);
      expect(await snapshot(layout)).toEqual(committed ? { Unmanaged: "-" } : BEFORE);
      expect(Boolean((await readManifest(layout.stateDir)).addons[KEY])).toBe(!committed);
      expect(await leftovers(layout)).toEqual([]);
    });
  }
});

describe("leftovers without a journal", () => {
  test("are deleted by the next change (a run that died while unpacking)", async () => {
    const { layout, source } = await scenario();
    await mkdir(join(layout.stateDir, "staging", "dead-run", "Half"), { recursive: true });
    await installAddon(layout, source, { input: "o/other", ...retail });
    expect(await leftovers(layout)).toEqual([]);
  });
});

describe("the lock", () => {
  async function stateDir() {
    const root = await mkdtemp(join(tmpdir(), "adv-lock-"));
    roots.push(root);
    return root;
  }

  test("isProcessAlive tells running and ended processes apart", async () => {
    expect(isProcessAlive(process.pid)).toBe(true);
    const ended = Bun.spawn([process.execPath, "-e", ""]);
    await ended.exited;
    expect(isProcessAlive(ended.pid)).toBe(false);
    expect(isProcessAlive(0)).toBe(false);
  });

  test("refuses while another running adv holds it", async () => {
    const dir = await stateDir();
    const other = Bun.spawn([process.execPath, "-e", "setTimeout(() => {}, 30000)"]);
    try {
      await writeFile(join(dir, "lock"), `${other.pid}\n`);
      await expect(withLock(dir, async () => "ran")).rejects.toThrow(LockedError);
    } finally {
      other.kill();
      await other.exited;
    }
  });

  test("takes over a lock left by a process that has ended, and releases it", async () => {
    const dir = await stateDir();
    const ended = Bun.spawn([process.execPath, "-e", ""]);
    await ended.exited;
    await writeFile(join(dir, "lock"), `${ended.pid}\n`);
    expect(await withLock(dir, async () => "ran")).toBe("ran");
    expect(await readdir(dir)).toEqual([]);
  });

  test("a change refuses to start while another adv holds the lock", async () => {
    const { layout } = await scenario();
    const other = Bun.spawn([process.execPath, "-e", "setTimeout(() => {}, 30000)"]);
    try {
      await writeFile(join(layout.stateDir, "lock"), `${other.pid}\n`);
      await expect(removeAddon(layout, KEY)).rejects.toThrow(/another adv \(process \d+\) is changing these addons/);
      expect(await snapshot(layout)).toEqual(BEFORE);
    } finally {
      other.kill();
      await other.exited;
    }
  });
});
