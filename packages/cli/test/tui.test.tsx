import { describe, expect, test } from "bun:test";
import { render } from "ink-testing-library";
import type { AdoptReport } from "@addonvalet/core/adopt.ts";
import type { InstallResult, RemoveResult, UpdateOutcome } from "@addonvalet/core/addons.ts";
import { SOURCE, VERIFIED_BY } from "@addonvalet/core/sources/source.ts";
import { App } from "../src/tui/App.tsx";
import type { Backend, ListedAddon, Target } from "../src/tui/backend.ts";

const KEY = { down: "\u001B[B", enter: "\r", escape: "\u001B", tab: "\t", ctrlC: "\u0003" };

function addon(key: string, ref: string, version: string, extra: Partial<ListedAddon> = {}): ListedAddon {
  return {
    key,
    source: SOURCE.GITHUB,
    ref,
    version,
    flavor: "retail",
    folders: [ref.split("/")[1]!],
    installedAt: "2026-12-16T00:00:00.000Z",
    ...extra,
  };
}

const retail: Target = { flavor: "retail", layout: { addonsDir: "/wow/_retail_/Interface/AddOns", stateDir: "/s" } };
const classic: Target = { flavor: "classic", layout: { addonsDir: "/wow/_classic_era_/Interface/AddOns", stateDir: "/c" } };

/** A backend whose addons live in memory; records what the TUI asked it to do. */
function fakeBackend(
  initial: Record<string, ListedAddon[]>,
  latest: Record<string, string> = {},
  opts: { notes?: string[]; updateGate?: Promise<void> } = {},
) {
  let notes = opts.notes ?? [];
  const data = structuredClone(initial);
  const calls: string[] = [];
  const outcome = (a: ListedAddon, checkOnly: boolean): UpdateOutcome => {
    const version = latest[a.key] ?? a.version;
    const base = { key: a.key, source: a.source, ref: a.ref, title: a.title, version };
    if (version === a.version) return { status: "up-to-date", ...base, folders: a.folders };
    if (checkOnly) return { status: "update-available", ...base, previousVersion: a.version, warnings: [] };
    a.version = version;
    return {
      status: "updated",
      ...base,
      previousVersion: a.version,
      packageName: "x.zip",
      warnings: [],
      folders: a.folders,
      removedFolders: [],
      replacedUnmanaged: [],
      verifiedBy: VERIFIED_BY.SHA256,
    };
  };
  const backend: Backend = {
    async list(t) {
      calls.push(`list ${t.flavor}`);
      const shown = notes;
      notes = [];
      return { addons: structuredClone(data[t.flavor] ?? []), unmanaged: t.flavor === "retail" ? ["DBM-Core"] : [], notes: shown };
    },
    async check(t, onResult) {
      calls.push(`check ${t.flavor}`);
      for (const a of data[t.flavor] ?? []) onResult(outcome(a, true));
    },
    async update(t, keys, onResult) {
      calls.push(`update ${t.flavor} ${keys?.join(",") ?? "all"}`);
      await opts.updateGate;
      for (const a of data[t.flavor] ?? []) if (!keys || keys.includes(a.key)) onResult(outcome(a, false));
    },
    async remove(t, key): Promise<RemoveResult> {
      calls.push(`remove ${t.flavor} ${key}`);
      const list = data[t.flavor]!;
      const gone = list.find((a) => a.key === key)!;
      data[t.flavor] = list.filter((a) => a.key !== key);
      return { key, addon: gone, removedFolders: gone.folders, missingFolders: [] };
    },
    async adopt(t): Promise<AdoptReport> {
      calls.push(`adopt ${t.flavor}`);
      return { adopted: [], unmatched: [{ folders: ["DBM-Core"], otherIds: [], reasons: [] }] };
    },
    async install(t, input): Promise<InstallResult> {
      calls.push(`install ${t.flavor} ${input}`);
      const a = addon(`github:${input.toLowerCase()}`, input, "1.0");
      (data[t.flavor] ??= []).push(a);
      return {
        status: "installed",
        key: a.key,
        source: a.source,
        ref: a.ref,
        version: a.version,
        packageName: "x.zip",
        warnings: [],
        folders: a.folders,
        removedFolders: [],
        replacedUnmanaged: [],
        verifiedBy: VERIFIED_BY.SHA256,
      };
    },
  };
  return { backend, calls };
}

/** Wait until the screen shows `text` (Ink renders asynchronously). */
async function waitFor(frame: () => string | undefined, text: string): Promise<string> {
  const end = Date.now() + 2000;
  while (Date.now() < end) {
    const f = frame() ?? "";
    if (f.includes(text)) return f;
    await Bun.sleep(10);
  }
  throw new Error(`screen never showed ${JSON.stringify(text)}; last frame:\n${frame()}`);
}

/** Wait until the screen no longer shows `text`. */
async function waitForGone(frame: () => string | undefined, text: string): Promise<string> {
  const end = Date.now() + 2000;
  while (Date.now() < end) {
    const f = frame() ?? "";
    if (!f.includes(text)) return f;
    await Bun.sleep(10);
  }
  throw new Error(`screen kept showing ${JSON.stringify(text)}; last frame:\n${frame()}`);
}

const twoAddons = {
  retail: [addon("github:o/bigwigs", "o/BigWigs", "v1"), addon("github:o/dominos", "o/Dominos", "12.2.0", { adopted: true })],
};

describe("TUI", () => {
  test("lists addons, checks them on open, and shows unmanaged folders", async () => {
    const { backend, calls } = fakeBackend(twoAddons, { "github:o/bigwigs": "v2" });
    const ui = render(<App targets={[retail]} initial={0} backend={backend} />);

    const frame = await waitFor(ui.lastFrame, "up to date");
    expect(frame).toContain("o/BigWigs");
    expect(frame).toContain("→ v2");
    expect(frame).toContain("adopted");
    expect(frame).toContain("1 folder not managed by addonvalet (DBM-Core): [a] adopt");
    expect(calls).toEqual(["list retail", "check retail"]);
    ui.unmount();
  });

  test("updates the selected addon, then everything", async () => {
    const { backend, calls } = fakeBackend(twoAddons, { "github:o/bigwigs": "v2", "github:o/dominos": "12.3.0" });
    const ui = render(<App targets={[retail]} initial={0} backend={backend} />);
    await waitFor(ui.lastFrame, "→ 12.3.0");

    ui.stdin.write(KEY.down);
    ui.stdin.write("u");
    await waitFor(ui.lastFrame, "updated o/Dominos");
    expect(calls).toContain("update retail github:o/dominos");

    ui.stdin.write("U");
    await waitFor(ui.lastFrame, "updated o/BigWigs");
    expect(calls).toContain("update retail all");
    ui.unmount();
  });

  test("removes only after confirmation", async () => {
    const { backend, calls } = fakeBackend(twoAddons);
    const ui = render(<App targets={[retail]} initial={0} backend={backend} checkOnShow={false} />);
    await waitFor(ui.lastFrame, "o/BigWigs");

    ui.stdin.write("r");
    await waitFor(ui.lastFrame, "remove o/BigWigs and its 1 folder(s)?");
    ui.stdin.write("n");
    await waitForGone(ui.lastFrame, "remove o/BigWigs");
    expect(calls.some((c) => c.startsWith("remove"))).toBe(false);

    ui.stdin.write("r");
    await waitFor(ui.lastFrame, "remove o/BigWigs");
    ui.stdin.write("y");
    const frame = await waitFor(ui.lastFrame, "removed o/BigWigs (1 folder)");
    expect(frame).not.toContain("› o/BigWigs");
    expect(calls).toContain("remove retail github:o/bigwigs");
    ui.unmount();
  });

  test("installs what is typed at the prompt; escape cancels", async () => {
    const { backend, calls } = fakeBackend({ retail: [] });
    const ui = render(<App targets={[retail]} initial={0} backend={backend} />);
    await waitFor(ui.lastFrame, "no addons managed here yet");

    ui.stdin.write("i");
    await waitFor(ui.lastFrame, "install:");
    ui.stdin.write("o/Nope");
    ui.stdin.write(KEY.escape);
    await waitForGone(ui.lastFrame, "install:");

    ui.stdin.write("i");
    await waitFor(ui.lastFrame, "install:");
    ui.stdin.write("o/Plater");
    await waitFor(ui.lastFrame, "install: o/Plater");
    ui.stdin.write(KEY.enter);
    const frame = await waitFor(ui.lastFrame, "installed o/Plater 1.0");
    expect(frame).toContain("› o/Plater");
    expect(calls.filter((c) => c.startsWith("install"))).toEqual(["install retail o/Plater"]);
    ui.unmount();
  });

  test("says when it repaired a change an earlier run left unfinished", async () => {
    const note = "undid an interrupted install or update of github:o/bigwigs; its folders are back as they were";
    const { backend } = fakeBackend(twoAddons, {}, { notes: [note] });
    const ui = render(<App targets={[retail]} initial={0} backend={backend} checkOnShow={false} />);
    await waitFor(ui.lastFrame, "undid an interrupted install or update of github:o/bigwigs");
    ui.unmount();
  });

  test("Ctrl-C waits while an action is running, like q", async () => {
    let open = () => {};
    const updateGate = new Promise<void>((resolve) => (open = resolve));
    const { backend } = fakeBackend(twoAddons, { "github:o/bigwigs": "2.0" }, { updateGate });
    const ui = render(<App targets={[retail]} initial={0} backend={backend} checkOnShow={false} />);
    await waitFor(ui.lastFrame, "o/BigWigs");
    ui.stdin.write("u");
    await waitFor(ui.lastFrame, "other keys wait");
    ui.stdin.write(KEY.ctrlC);
    await waitFor(ui.lastFrame, "wait until");
    open();
    await waitForGone(ui.lastFrame, "other keys wait");
    ui.unmount();
  });

  test("tab switches flavor and loads it", async () => {
    const { backend, calls } = fakeBackend({ ...twoAddons, classic: [addon("github:q/questie", "Questie/Questie", "12.20.0")] });
    const ui = render(<App targets={[classic, retail]} initial={1} backend={backend} />);
    await waitFor(ui.lastFrame, "o/BigWigs");

    ui.stdin.write(KEY.tab);
    const frame = await waitFor(ui.lastFrame, "Questie/Questie");
    expect(frame).toContain("/wow/_classic_era_/Interface/AddOns");
    expect(frame).not.toContain("o/BigWigs");
    expect(calls).toEqual(["list retail", "check retail", "list classic", "check classic"]);
    ui.unmount();
  });

  test("adopt reports what wasn't matched", async () => {
    const { backend } = fakeBackend(twoAddons);
    const ui = render(<App targets={[retail]} initial={0} backend={backend} checkOnShow={false} />);
    await waitFor(ui.lastFrame, "o/BigWigs");

    ui.stdin.write("a");
    await waitFor(ui.lastFrame, "adopted 0; not matched: DBM-Core");
    ui.unmount();
  });
});
