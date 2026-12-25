import { render } from "ink";
import { defaultStateDir } from "@addonvalet/core/install.ts";
import { onRecovered } from "@addonvalet/core/journal.ts";
import { type LocationInput, resolveLocations } from "@addonvalet/core/location.ts";
import type { Source } from "@addonvalet/core/sources/source.ts";
import { App } from "./App.tsx";
import { createBackend, type Target } from "./backend.ts";

/** Open the TUI on every flavor of the WoW install; resolves with the exit code when it's closed. */
export async function runTui(input: LocationInput, sources: readonly Source[]): Promise<number> {
  const { locations, initial } = await resolveLocations(input);
  const targets: Target[] = locations.map((l) => ({
    flavor: l.flavor,
    layout: { addonsDir: l.addonsDir, stateDir: defaultStateDir(l.addonsDir) },
  }));
  // Repairs are shown on the screen's message line (backend.list); printing them would garble the screen.
  onRecovered(undefined);
  // Ctrl-C is handled by App like q, which waits while an action is running.
  const app = render(<App targets={targets} initial={initial} backend={createBackend(sources)} />, { exitOnCtrlC: false });
  await app.waitUntilExit();
  return 0;
}
