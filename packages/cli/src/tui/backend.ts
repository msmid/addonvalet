import { type AdoptReport, adoptAddons, unmanagedFolderNames } from "@addonvalet/core/adopt.ts";
import {
  type InstallResult,
  installAddon,
  type RemoveResult,
  removeAddon,
  type UpdateOutcome,
  updateAddons,
} from "@addonvalet/core/addons.ts";
import type { Flavor } from "@addonvalet/core/flavor.ts";
import type { InstallLayout } from "@addonvalet/core/install.ts";
import { describeRecovered, recoverIfNeeded } from "@addonvalet/core/journal.ts";
import { type InstalledAddon, readManifest } from "@addonvalet/core/manifest.ts";
import { routeInput } from "@addonvalet/core/sources/route.ts";
import { CHANNEL, type Source } from "@addonvalet/core/sources/source.ts";

/** One AddOns folder the TUI can show: a flavor of the WoW install. */
export interface Target {
  flavor: Flavor;
  layout: InstallLayout;
}

export interface ListedAddon extends InstalledAddon {
  key: string;
}

/** What the TUI can do. Each call is one of the CLI's commands on one target. */
export interface Backend {
  /** Also repairs a change an earlier run left unfinished, and says so in `notes`. */
  list(target: Target): Promise<{ addons: ListedAddon[]; unmanaged: string[]; notes: string[] }>;
  /** Report each addon's state as it is checked, like `update --check`. */
  check(target: Target, onResult: (outcome: UpdateOutcome) => void): Promise<void>;
  /** Update the given addons, or all of them. */
  update(target: Target, keys: string[] | undefined, onResult: (outcome: UpdateOutcome) => void): Promise<void>;
  remove(target: Target, key: string): Promise<RemoveResult>;
  adopt(target: Target): Promise<AdoptReport>;
  install(target: Target, input: string): Promise<InstallResult>;
}

export function createBackend(sources: readonly Source[]): Backend {
  return {
    async list({ layout }) {
      const notes = (await recoverIfNeeded(layout)).map(describeRecovered);
      const manifest = await readManifest(layout.stateDir);
      const addons = Object.entries(manifest.addons).map(([key, a]) => ({ key, ...a }));
      return { addons, unmanaged: await unmanagedFolderNames(layout.addonsDir, manifest), notes };
    },
    async check({ layout, flavor }, onResult) {
      await updateAddons(layout, sources, { flavor, checkOnly: true }, onResult);
    },
    async update({ layout, flavor }, keys, onResult) {
      await updateAddons(layout, sources, { flavor, keys }, onResult);
    },
    remove: ({ layout }, key) => removeAddon(layout, key),
    adopt: ({ layout, flavor }) => adoptAddons(layout, sources, { flavor }),
    install: ({ layout, flavor }, input) =>
      installAddon(layout, routeInput(input, sources), { input, flavor, channel: CHANNEL.STABLE }),
  };
}
