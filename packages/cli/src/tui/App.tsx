import { Box, Text, useApp, useInput, useStdout } from "ink";
import { useCallback, useEffect, useRef, useState } from "react";
import { displayRef, type UpdateOutcome } from "@addonvalet/core/addons.ts";
import type { Backend, ListedAddon, Target } from "./backend.ts";

/** What the TUI knows about one addon's version on its source. */
export type RowStatus =
  | { kind: "unknown" }
  | { kind: "checking" }
  | { kind: "current" }
  | { kind: "available"; version: string }
  | { kind: "working"; text: string }
  | { kind: "error"; message: string };

type Mode =
  | { kind: "list" }
  | { kind: "install"; text: string }
  | { kind: "confirm-remove"; addon: ListedAddon };

type Tone = "info" | "success" | "error";

export interface AppProps {
  targets: readonly Target[];
  initial: number;
  backend: Backend;
  /** Check every addon for updates when a flavor is shown. On by default. */
  checkOnShow?: boolean;
}

const KEYS = "[↑↓] move  [u] update  [U] update all  [c] check  [i] install  [r] remove  [a] adopt  [q] quit";

export function addonName(a: Pick<ListedAddon, "source" | "ref" | "title">): string {
  const ref = displayRef(a.source, a.ref);
  return a.title && a.title !== a.ref ? `${a.title} (${ref})` : ref;
}

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function statusText(s: RowStatus): { text: string; color?: string; dim?: boolean } {
  switch (s.kind) {
    case "unknown":
      return { text: "", dim: true };
    case "checking":
      return { text: "checking…", dim: true };
    case "current":
      return { text: "up to date", color: "green" };
    case "available":
      return { text: `→ ${s.version}`, color: "yellow" };
    case "working":
      return { text: s.text, color: "cyan" };
    case "error":
      return { text: `error: ${s.message}`, color: "red" };
  }
}

/**
 * State whose latest value key handlers can read at once. Keys can arrive faster
 * than React re-renders (↓ then u, or typing right after i), and a handler that
 * read the rendered value would act on the row or mode from before.
 */
function useLatest<T>(initial: T): [T, { readonly current: T }, (next: T | ((prev: T) => T)) => void] {
  const [value, setValue] = useState(initial);
  const ref = useRef(initial);
  const set = useCallback((next: T | ((prev: T) => T)) => {
    ref.current = typeof next === "function" ? (next as (prev: T) => T)(ref.current) : next;
    setValue(ref.current);
  }, []);
  return [value, ref, set];
}

const fit = (s: string, width: number) => (s.length > width ? `${s.slice(0, Math.max(0, width - 1))}…` : s.padEnd(width));

export function App({ targets, initial, backend, checkOnShow = true }: AppProps) {
  const { exit } = useApp();
  const { stdout } = useStdout();
  const [targetIndex, setTargetIndex] = useState(initial);
  const target = targets[targetIndex]!;
  const [unmanaged, setUnmanaged] = useState<string[]>([]);
  const [statuses, setStatuses] = useState<Record<string, RowStatus>>({});
  const [selected, selectedRef, setSelected] = useLatest(0);
  const [busy, setBusy] = useState<string | undefined>();
  const [message, setMessage] = useState<{ text: string; tone: Tone } | undefined>();
  const [mode, modeRef, setMode] = useLatest<Mode>({ kind: "list" });
  const [addons, addonsRef, setAddons] = useLatest<ListedAddon[]>([]);
  /** The flavor shown has been listed at least once. */
  const [loaded, setLoaded] = useState(false);
  const busyRef = useRef(false);

  const setStatus = (key: string, status: RowStatus) => setStatuses((s) => ({ ...s, [key]: status }));

  const reload = useCallback(async () => {
    const { addons: list, unmanaged: rest, notes } = await backend.list(target);
    if (notes.length) setMessage({ text: notes.join("; "), tone: "info" });
    list.sort((a, b) => addonName(a).localeCompare(addonName(b), undefined, { sensitivity: "base" }));
    setAddons(list);
    setUnmanaged(rest);
    setLoaded(true);
    setSelected((i) => Math.min(i, Math.max(0, list.length - 1)));
    return list;
  }, [backend, target]);

  /** Run one action at a time: each writes the manifest. */
  const run = useCallback(async (label: string, action: () => Promise<void>) => {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(label);
    try {
      await action();
    } catch (err) {
      setMessage({ text: errorText(err), tone: "error" });
    } finally {
      busyRef.current = false;
      setBusy(undefined);
    }
  }, []);

  const applyOutcome = (o: UpdateOutcome, done: string[], failed: string[]) => {
    switch (o.status) {
      case "up-to-date":
        setStatus(o.key, { kind: "current" });
        break;
      case "update-available":
        setStatus(o.key, { kind: "available", version: o.version });
        break;
      case "installed":
      case "updated":
        setStatus(o.key, { kind: "current" });
        done.push(`${addonName(o)} ${o.previousVersion && o.previousVersion !== o.version ? `${o.previousVersion} → ` : ""}${o.version}`);
        break;
      case "error":
        setStatus(o.key, { kind: "error", message: o.error });
        failed.push(displayRef(o.source, o.ref));
        break;
    }
  };

  /** Check every listed addon; call inside `run`. */
  const checkAll = async (list: readonly ListedAddon[]) => {
    setBusy("checking for updates");
    setStatuses(Object.fromEntries(list.map((a) => [a.key, { kind: "checking" } as RowStatus])));
    const failed: string[] = [];
    await backend.check(target, (o) => applyOutcome(o, [], failed));
    if (failed.length) setMessage({ text: `couldn't check ${failed.join(", ")}`, tone: "error" });
  };

  // Load, then check, whenever another flavor is shown. Flavors can't change while
  // this runs: tab is ignored while busy.
  useEffect(() => {
    setStatuses({});
    setMessage(undefined);
    setSelected(0);
    setLoaded(false);
    void run("loading", async () => {
      const list = await reload();
      if (checkOnShow && list.length > 0) await checkAll(list);
    });
  }, [targetIndex]);

  const update = (keys: string[] | undefined) =>
    run(keys ? "updating" : "updating all", async () => {
      for (const a of addons) {
        if (!keys || keys.includes(a.key)) setStatus(a.key, { kind: "working", text: "updating…" });
      }
      const done: string[] = [];
      const failed: string[] = [];
      await backend.update(target, keys, (o) => applyOutcome(o, done, failed));
      await reload();
      if (failed.length) setMessage({ text: `failed: ${failed.join(", ")}`, tone: "error" });
      else if (done.length) setMessage({ text: `updated ${done.join(", ")}`, tone: "success" });
      else setMessage({ text: "everything is up to date", tone: "info" });
    });

  const remove = (addon: ListedAddon) =>
    run("removing", async () => {
      setStatus(addon.key, { kind: "working", text: "removing…" });
      const r = await backend.remove(target, addon.key);
      await reload();
      setMessage({ text: `removed ${addonName(addon)} (${r.removedFolders.length} folder${r.removedFolders.length === 1 ? "" : "s"})`, tone: "success" });
    });

  const adopt = () =>
    run("adopting", async () => {
      const report = await backend.adopt(target);
      await reload();
      const missed = report.unmatched.map((u) => u.folders[0]).join(", ");
      setMessage({
        text:
          `adopted ${report.adopted.length}` +
          (report.unmatched.length ? `; not matched: ${missed} (adv adopt --check explains why)` : ""),
        tone: report.adopted.length ? "success" : "info",
      });
      for (const a of report.adopted) {
        setStatus(a.key, a.current ? { kind: "current" } : { kind: "available", version: a.latestVersion });
      }
    });

  const install = (input: string) =>
    run("installing", async () => {
      const r = await backend.install(target, input);
      await reload();
      setStatus(r.key, { kind: "current" });
      if (r.status === "up-to-date") {
        setMessage({ text: `${addonName(r)} ${r.version} is already installed`, tone: "info" });
      } else {
        const warn = "warnings" in r && r.warnings.length ? ` (warning: ${r.warnings.join("; ")})` : "";
        setMessage({ text: `installed ${addonName(r)} ${r.version}${warn}`, tone: "success" });
      }
    });

  useInput((input, key) => {
    const mode = modeRef.current;
    const addons = addonsRef.current;
    if (mode.kind === "install") {
      if (key.escape) setMode({ kind: "list" });
      else if (key.return) {
        const text = mode.text.trim();
        setMode({ kind: "list" });
        if (text) void install(text);
      } else if (key.backspace || key.delete) setMode({ kind: "install", text: mode.text.slice(0, -1) });
      else if (input && !key.ctrl && !key.meta) setMode({ kind: "install", text: mode.text + input });
      return;
    }
    if (mode.kind === "confirm-remove") {
      if (input === "y") void remove(mode.addon);
      setMode({ kind: "list" });
      return;
    }

    // Ctrl-C too: Ink's own handler (off, see index.tsx) would quit in the middle of an action.
    if (input === "q" || key.escape || (key.ctrl && input === "c")) {
      if (busyRef.current) setMessage({ text: `wait until ${busy ?? "the current action"} finishes`, tone: "info" });
      else exit();
      return;
    }
    if (key.upArrow || input === "k") setSelected((i) => Math.max(0, i - 1));
    else if (key.downArrow || input === "j") setSelected((i) => Math.min(addons.length - 1, i + 1));
    else if (key.pageUp) setSelected((i) => Math.max(0, i - 10));
    else if (key.pageDown) setSelected((i) => Math.min(addons.length - 1, i + 10));
    if (busyRef.current) return;

    const current = addons[selectedRef.current];
    if (key.tab && targets.length > 1) setTargetIndex((i) => (i + 1) % targets.length);
    else if (input === "c" && addons.length) void run("checking for updates", () => checkAll(addons));
    else if (input === "u" && current) void update([current.key]);
    else if (input === "U" && addons.length) void update(undefined);
    else if (input === "r" && current) setMode({ kind: "confirm-remove", addon: current });
    else if (input === "a") void adopt();
    else if (input === "i") setMode({ kind: "install", text: "" });
  });

  // A terminal's stdout knows its size; a test's stream may not.
  const size = stdout as Partial<Pick<NodeJS.WriteStream, "columns" | "rows">>;
  const width = size.columns || 100;
  const height = Math.max(3, (size.rows || 24) - 8);
  const offset = Math.min(Math.max(0, selected - height + 1), Math.max(0, addons.length - height));
  const visible = addons.slice(offset, offset + height);
  const nameWidth = Math.min(Math.max(20, ...addons.map((a) => addonName(a).length)), Math.floor(width * 0.45));
  const versionWidth = Math.min(Math.max(7, ...addons.map((a) => a.version.length)), 16);

  return (
    <Box flexDirection="column" width={width}>
      <Box>
        <Text bold color="cyan">
          addonvalet
        </Text>
        <Text>{"  "}</Text>
        {targets.map((t, i) => (
          <Text key={t.flavor} inverse={i === targetIndex} dimColor={i !== targetIndex}>
            {` ${t.flavor} `}
          </Text>
        ))}
        {targets.length > 1 ? <Text dimColor>{"  [tab] flavor"}</Text> : null}
      </Box>
      <Text dimColor wrap="truncate">
        {target.layout.addonsDir}
      </Text>
      <Box flexDirection="column" marginTop={1}>
        {addons.length === 0 ? (
          <Text dimColor>{loaded ? "no addons managed here yet: [i] install one, or [a] adopt what's installed" : "loading…"}</Text>
        ) : (
          visible.map((a, i) => {
            const index = offset + i;
            const s = statusText(statuses[a.key] ?? { kind: "unknown" });
            const isSelected = index === selected;
            const notes = [a.channel && a.channel !== "stable" ? a.channel : "", a.adopted ? "adopted" : ""].filter(Boolean);
            return (
              <Box key={a.key}>
                <Text color={isSelected ? "cyan" : undefined} bold={isSelected} wrap="truncate">
                  {isSelected ? "› " : "  "}
                  {fit(addonName(a), nameWidth)}
                  {"  "}
                  {fit(a.version, versionWidth)}
                  {"  "}
                </Text>
                <Text color={s.color} dimColor={s.dim} wrap="truncate">
                  {s.text}
                </Text>
                <Text dimColor wrap="truncate">
                  {notes.length ? `  ${notes.join(", ")}` : ""}
                </Text>
              </Box>
            );
          })
        )}
      </Box>
      {unmanaged.length > 0 ? (
        <Text color="yellow" wrap="truncate">
          {`${unmanaged.length} folder${unmanaged.length === 1 ? "" : "s"} not managed by addonvalet (${unmanaged.slice(0, 3).join(", ")}${unmanaged.length > 3 ? ", …" : ""}): [a] adopt`}
        </Text>
      ) : null}
      <Box marginTop={1}>
        {mode.kind === "install" ? (
          <Text>
            <Text bold>install: </Text>
            {mode.text}
            <Text inverse> </Text>
            <Text dimColor>{"   owner/repo, wowi:<id> or tukui:<name>; [enter] install  [esc] cancel"}</Text>
          </Text>
        ) : mode.kind === "confirm-remove" ? (
          <Text>
            <Text bold color="red">{`remove ${addonName(mode.addon)} and its ${mode.addon.folders.length} folder(s)? `}</Text>
            <Text>[y] yes  [any other key] no</Text>
          </Text>
        ) : busy ? (
          <Text color="cyan">
            {`${busy}…`}
            <Text dimColor>{"  (other keys wait until this finishes)"}</Text>
          </Text>
        ) : message ? (
          <Text color={message.tone === "error" ? "red" : message.tone === "success" ? "green" : undefined} wrap="truncate">
            {message.text}
          </Text>
        ) : (
          <Text> </Text>
        )}
      </Box>
      <Text dimColor wrap="truncate">
        {KEYS}
      </Text>
    </Box>
  );
}
