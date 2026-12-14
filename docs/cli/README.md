# Using the wpm CLI

`wpm` installs and updates World of Warcraft addons from GitHub releases and from Tukui (ElvUI and Tukui). It is a prototype: it has `install` and `list` only.

## Running it

There is no published package yet. Run it from the repository with Bun:

```sh
bun install                 # once, to fetch dependencies
bun run src/cli.ts --help
```

`bun run wpm <args>` is a shorthand for the same thing. The examples below write `wpm` for brevity.

## Choosing where addons go

Every command acts on one flavor's `Interface/AddOns` folder. There are two ways to name it.

**The WoW folder and a flavor (normal use).** Point `--wow-dir` at the World of Warcraft install folder; wpm picks the game folder for the flavor and uses its `Interface/AddOns`:

```sh
wpm install BigWigsMods/BigWigs --wow-dir "/Applications/World of Warcraft" --flavor retail
# installs into /Applications/World of Warcraft/_retail_/Interface/AddOns
```

`--flavor` can be left out when the WoW folder contains only one game folder. With several, wpm lists them and asks for `--flavor`.

**An AddOns folder directly (override).** `--addons-dir` uses the folder exactly as given. Use it for a test copy, for test clients such as `_ptr_`, or for flavors without a known game folder. The flavor is guessed from a game folder name in the path (`_retail_`, `_classic_era_`, `_classic_`, `_anniversary_`); otherwise pass `--flavor`:

```sh
wpm install BigWigsMods/BigWigs --addons-dir ~/wow-test/AddOns --flavor retail
```

Pass one of `--wow-dir` and `--addons-dir`, not both. See [WoW addon directories](../wow/addons-directories.md) for which game folder belongs to which flavor.

## Commands

### `wpm install <addon>...`

Installs each addon, or updates it if a newer release exists. An addon already at the latest version is left alone. One command can mix sources.

`<addon>` names the addon and, through its form, the source:

| Source | Forms |
|---|---|
| GitHub | `BigWigsMods/BigWigs`, `github:BigWigsMods/BigWigs`, `https://github.com/BigWigsMods/BigWigs`, `https://github.com/BigWigsMods/BigWigs/releases/latest` |
| Tukui | `tukui:elvui`, `tukui:tukui`, `https://tukui.org/elvui` |

A bare name such as `elvui` is refused, because it doesn't say which source to use. `wpm list` prints each addon in the form `install` accepts.

For each addon wpm:

1. finds the newest release and the package for the flavor (see the sources below);
2. downloads it and checks it as well as the source allows;
3. unpacks it into a staging folder, then moves each addon folder into `AddOns`, replacing folders of the same name;
4. on update, deletes folders the previous version had and the new one doesn't;
5. records the addon in the manifest.

An install is refused if:

- the source has no package for the flavor (the error lists the flavors it offers);
- the package would overwrite folders that belong to another addon wpm installed;
- the source lists the folders a package should contain and the package holds different ones.

#### GitHub

- wpm takes the newest release, skipping drafts, and prereleases unless `--pre` is given.
- It reads the release's `release.json`, written by the author's packager, to find the package built for the flavor, preferring one that bundles its libraries. A release without `release.json` is refused, because wpm can't tell which file to install.
- The download is checked against GitHub's SHA-256 digest, or only its size for old assets without a digest.
- Set `GITHUB_TOKEN` when installing many addons; see below.

#### Tukui

- Tukui's API lists only ElvUI (`tukui:elvui`) and Tukui (`tukui:tukui`). ElvUI publishes no GitHub releases, so this is the way to install it.
- Each addon has one current version and one ZIP for all flavors. wpm checks that the flavor appears in the game versions Tukui lists for it; `--pre` has no effect.
- Tukui gives no checksum. wpm compares the download against the `ETag` header, which Tukui sets to the file's MD5 (observed, not documented), and refuses the package unless it holds exactly the folders Tukui lists.
- Download links expire within minutes. wpm fetches a fresh one on every install, so this only shows up as an error if a download stalls; run the command again.

A folder of the same name that wpm didn't install is overwritten, and the output names it. Back up `AddOns` before the first run against a real install.

### `wpm list`

Lists the addons wpm installed in the chosen AddOns folder, with version, flavor and folder count. Addons installed by hand or by other managers aren't listed.

## Options

| Option | Commands | Meaning |
|---|---|---|
| `--wow-dir <dir>` | all | The World of Warcraft install folder. Default: `WPM_WOW_DIR`. |
| `--flavor <name>` | all | `retail`, `classic`, `bcc`, `wrath`, `cata`, `mists`, `titan` or `forever`. Optional when it can be worked out from the folders. |
| `--addons-dir <dir>` | all | Use this `Interface/AddOns` folder instead of the one in the WoW folder. Default: `WPM_ADDONS_DIR`. |
| `--pre` | install | Allow prereleases. |
| `--force` | install | Reinstall even if already at the latest version. |
| `--json` | all | Print one JSON document instead of text. |
| `-h`, `--help` | | Show usage. |

Flavors as used by wpm:

| Flavor | Game |
|---|---|
| `retail` | The current expansion |
| `classic` | Classic Era (also Hardcore and Season of Discovery) |
| `bcc` | Burning Crusade Classic (Anniversary realms) |
| `wrath` | Wrath of the Lich King Classic |
| `cata` | Cataclysm Classic |
| `mists` | Mists of Pandaria Classic |
| `titan` | Wrath "Titan-Reforged" (China) |
| `forever` | As named in addon `release.json` files; no known game folder |

## Environment variables

| Variable | Meaning |
|---|---|
| `WPM_WOW_DIR` | Default for `--wow-dir`. |
| `WPM_ADDONS_DIR` | Default for `--addons-dir`. |
| `GITHUB_TOKEN` | A GitHub personal access token. Without one GitHub allows 60 API requests an hour; with one, 5000. Each install uses about three. The token is sent only to `api.github.com`. |

A flag always wins over an environment variable. With `WPM_WOW_DIR` set, passing `--addons-dir` uses that folder; it isn't an error.

## Examples

Set the WoW folder once and install a few addons:

```sh
export WPM_WOW_DIR="/Applications/World of Warcraft"
wpm install BigWigsMods/BigWigs DeadlyBossMods/DeadlyBossMods --flavor retail
```

```
installed BigWigsMods/BigWigs v431.1 (BigWigs-v431.1.zip, SHA-256 checked)
  folders: BigWigs, BigWigs_Core, BigWigs_Options, BigWigs_Plugins, ...
installed DeadlyBossMods/DeadlyBossMods 12.1.29 (DBM-Core-12.1.29.zip, SHA-256 checked)
  folders: DBM-Core, DBM-GUI, DBM-StatusBarTimers, ...
```

Run the same command later to update; addons already current are reported as such:

```
BigWigsMods/BigWigs v431.1 is up to date
updated DeadlyBossMods/DeadlyBossMods 12.1.29 -> 12.1.30 (DBM-Core-12.1.30.zip, SHA-256 checked)
  folders: DBM-Core, DBM-GUI, DBM-StatusBarTimers, ...
```

Install ElvUI from Tukui:

```sh
wpm install tukui:elvui --flavor retail
```

```
installed tukui:elvui 16.04 (elvui-16.04.zip, MD5 checked)
  folders: ElvUI, ElvUI_Libraries, ElvUI_Options
```

Install for Classic Era:

```sh
wpm install Questie/Questie --flavor classic
```

An addon that doesn't support the flavor fails with the flavors it does support; other addons in the same command still install:

```
error: WeakAuras/WeakAuras2: WeakAuras/WeakAuras2 5.22.1 has no package for retail (offers: mists, titan, cata, classic, bcc)
```

Try wpm on a copy instead of the real install:

```sh
mkdir -p ~/wow-test
cp -R "/Applications/World of Warcraft/_retail_/Interface/AddOns" ~/wow-test/AddOns
wpm install BigWigsMods/BigWigs --addons-dir ~/wow-test/AddOns --flavor retail
```

List what wpm installed:

```sh
wpm list --flavor retail
```

```
BigWigsMods/BigWigs  v431.1  [retail]  13 folder(s)
DeadlyBossMods/DeadlyBossMods  12.1.29  [retail]  8 folder(s)
tukui:elvui  16.04  [retail]  3 folder(s)
```

## JSON output

With `--json`, each command prints one JSON document.

`install` prints the flavor, the folder and one result per requested addon:

```json
{
  "flavor": "retail",
  "addonsDir": "/Applications/World of Warcraft/_retail_/Interface/AddOns",
  "results": [
    {
      "status": "installed",
      "key": "github:bigwigsmods/bigwigs",
      "source": "github",
      "ref": "BigWigsMods/BigWigs",
      "version": "v431.1",
      "packageName": "BigWigs-v431.1.zip",
      "pageUrl": "https://github.com/BigWigsMods/BigWigs/releases/tag/v431.1",
      "folders": ["BigWigs", "BigWigs_Core", "BigWigs_Options"],
      "removedFolders": [],
      "replacedUnmanaged": [],
      "verifiedBy": "sha256"
    },
    { "status": "up-to-date", "key": "tukui:elvui", "source": "tukui", "ref": "elvui", "version": "16.04", "folders": ["ElvUI", "ElvUI_Libraries", "ElvUI_Options"] },
    { "status": "error", "input": "WeakAuras/WeakAuras2", "error": "WeakAuras/WeakAuras2 5.22.1 has no package for retail (offers: ...)" }
  ]
}
```

`status` is one of `installed`, `updated` (with `previousVersion`), `up-to-date` or `error`. `verifiedBy` is the strongest check the download passed: `sha256`, `md5`, `size` or `none`.

`list` prints the folder and the manifest entries; `name` is the form `install` accepts:

```json
{
  "addonsDir": "/Applications/World of Warcraft/_retail_/Interface/AddOns",
  "addons": [
    {
      "name": "BigWigsMods/BigWigs",
      "source": "github",
      "ref": "BigWigsMods/BigWigs",
      "version": "v431.1",
      "flavor": "retail",
      "folders": ["BigWigs", "BigWigs_Core", "BigWigs_Options"],
      "packageName": "BigWigs-v431.1.zip",
      "installedAt": "2026-12-14T10:12:03.000Z"
    }
  ]
}
```

## Exit codes

| Code | Meaning |
|---|---|
| 0 | Success. |
| 1 | At least one addon failed to install, or an unexpected error. |
| 2 | Bad usage: unknown command or option, missing folder, unknown flavor. |

## Where wpm keeps its state

wpm keeps its files in `Interface/.wpm/`, next to `AddOns`, in each game folder:

```
_retail_/Interface/
├── AddOns/              addons
└── .wpm/
    ├── manifest.json    which addons wpm installed and which folders each owns
    ├── staging/         temporary, emptied after each install
    └── backup/          temporary, holds replaced folders until an install finishes
```

The game ignores this folder. Deleting it makes wpm forget what it installed; the addons stay in place.
