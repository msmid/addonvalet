# Using the addonvalet CLI

`addonvalet` installs and updates World of Warcraft addons from GitHub releases, WoWInterface and Tukui (ElvUI and Tukui). It is a prototype with six commands: `install`, `update`, `remove`, `adopt`, `list` and `where`, and an interactive screen that does the same from one view.

## Installing and running

Once released, install from npm (this installs a self-contained binary for your platform; Node.js only runs a small launcher):

```sh
npm install -g addonvalet
adv --version
```

Or download the archive for your platform from the project's GitHub Releases and put `adv` (`adv.exe` on Windows) on your `PATH`. See [Building and releasing](../release.md) for the state of releases and code signing.

From the repository, run it with Bun:

```sh
bun install                 # once, to fetch dependencies
bun run adv --help          # the CLI is packages/cli/src/cli.ts
```

The command is `adv`; the examples below use it.

### Trying it without World of Warcraft

addonvalet needs only the folder layout, not the game. `bun run demo` builds a fake WoW folder in `~/wow-addonvalet-test` (or `--dir <folder>`) with `_retail_` and `_classic_era_`, and installs real addons from GitHub, WoWInterface and Tukui into it: some managed, one recorded as outdated so `update` has work, and some on disk only so `adopt` has something to match (DBM, which it can't match, included). Point addonvalet at it:

```sh
bun run demo
export ADV_WOW_DIR=~/wow-addonvalet-test
bun run adv                  # interactive screen
bun run adv update --check
bun run adv adopt --check
```

Running `bun run demo` again starts over. `bun run demo:clean` deletes the folder; afterwards run `unset ADV_WOW_DIR`. Both delete the folder only if the demo made it (it leaves a `.addonvalet-demo` file there), and both take `-- --dir <folder>`. The download cache (see [Cache](#cache)) is shared with normal use and stays.

On a machine where WoW is installed, leaving out `ADV_WOW_DIR` makes addonvalet use the real install; `adv where` shows which one it picked.

## Choosing where addons go

Every command acts on one flavor's `Interface/AddOns` folder. addonvalet finds it in this order:

1. `--addons-dir` or `--wow-dir`, if given;
2. `ADV_ADDONS_DIR` or `ADV_WOW_DIR`, if set;
3. otherwise, the WoW install it finds on this machine.

Run `adv where` to see what it found and which folder it will use.

**Found automatically (normal use).** With no folder option, addonvalet looks for World of Warcraft:

| OS | Where it looks |
|---|---|
| macOS | `/Applications/World of Warcraft`, `~/Applications/World of Warcraft` |
| Windows | the install path the Battle.net launcher records in the registry, then `World of Warcraft` under Program Files (x86) and Program Files |
| Linux | `World of Warcraft` under `drive_c/Program Files (x86)` or `drive_c/Program Files` of: `$WINEPREFIX` (default `~/.wine`), every Lutris prefix in `~/Games/`, Steam Proton prefixes, and Bottles bottles (native and Flatpak) |

A folder counts as an install when it contains at least one known game folder (`_retail_`, `_classic_era_`, `_classic_`, `_anniversary_`). If addonvalet finds several installs, it lists them and asks for `--wow-dir`.

```sh
adv install BigWigsMods/BigWigs  # uses the install addonvalet found, if it has a single game folder
adv install BigWigsMods/BigWigs --flavor classic
```

**The WoW folder and a flavor.** Point `--wow-dir` at the World of Warcraft install folder when it's somewhere else; addonvalet picks the game folder for the flavor and uses its `Interface/AddOns`:

```sh
adv install BigWigsMods/BigWigs --wow-dir "/Applications/World of Warcraft" --flavor retail
# installs into /Applications/World of Warcraft/_retail_/Interface/AddOns
```

`--flavor` can be left out when the WoW folder contains only one game folder. With several, addonvalet lists them and asks for `--flavor`. A flavor whose game folder isn't there is refused (addonvalet never creates a game folder).

**An AddOns folder directly (override).** `--addons-dir` uses the folder exactly as given. Use it for a test copy, for test clients such as `_ptr_`, or for flavors without a known game folder. The flavor is guessed from a game folder name in the path (`_retail_`, `_classic_era_`, `_classic_`, `_anniversary_`); otherwise pass `--flavor`:

```sh
adv install BigWigsMods/BigWigs --addons-dir ~/wow-test/AddOns --flavor retail
```

Pass one of `--wow-dir` and `--addons-dir`, not both. See [WoW addon directories](../wow/addons-directories.md) for which game folder belongs to which flavor.

## Commands

### `adv` (interactive screen)

Run `adv` with no command in a terminal to open an interactive screen for the chosen WoW install. The location options (`--wow-dir`, `--addons-dir`, `--flavor`) work as for the commands; `--flavor` picks the flavor it opens on (default: retail). When `adv` isn't run in a terminal (piped, in a script), it prints the usage instead.

Git Bash's own window (mintty) isn't a Windows console as far as programs can tell, so there `adv` prints the usage too. Start it through winpty, which comes with Git for Windows: `winpty adv.cmd` when installed with npm, `winpty ./adv.exe` for the downloaded binary. Git Bash inside Windows Terminal, PowerShell and cmd are real consoles and need nothing extra.

```
addonvalet   retail  classic   [tab] flavor
/Applications/World of Warcraft/_retail_/Interface/AddOns

  Bartender4 (wowinterface:11190)                    4.19.3   up to date  adopted
› BigWigs (Boss Timers & Tools) (wowinterface:5086)  v431.1   → v432.0    adopted
  Dominos (tullamods/Dominos)                        12.2.0   up to date  adopted
  ElvUI (tukui:elvui)                                16.04    up to date  adopted
8 folders not managed by addonvalet (DBM-Brawlers, DBM-Core, DBM-GUI, …): [a] adopt

[↑↓] move  [u] update  [U] update all  [c] check  [i] install  [r] remove  [a] adopt  [q] quit
```

It lists the addons addonvalet manages in that flavor and checks them for updates when it opens.

| Key | Does |
|---|---|
| `↑` `↓` (or `k` `j`), PgUp PgDn | Move the selection. |
| `u` | Update the selected addon. |
| `U` | Update every addon. |
| `c` | Check for updates again. |
| `i` | Install: type `owner/repo`, `wowi:<id>` or `tukui:<name>`, then Enter (Esc cancels). |
| `r` | Remove the selected addon, after confirming with `y`. |
| `a` | Adopt addons installed some other way (as `adv adopt`); the details are in `adv adopt --check`. |
| Tab | Switch to the next flavor installed in the WoW folder (retail first, then the Classic flavors by age). |
| `q`, Esc | Quit (Ctrl-C also works). |

Actions run one at a time; while one runs, only moving the selection works. The checks and safeguards are those of the commands below.

### `adv install <addon>...`

Installs each addon, or updates it if a newer release exists. An addon already at the latest version is left alone. One command can mix sources.

`<addon>` names the addon and, through its form, the source:

| Source | Forms |
|---|---|
| GitHub | `BigWigsMods/BigWigs`, `github:BigWigsMods/BigWigs`, `https://github.com/BigWigsMods/BigWigs`, `https://github.com/BigWigsMods/BigWigs/releases/latest` |
| WoWInterface | `wowinterface:11190`, `wowi:11190`, `https://www.wowinterface.com/downloads/info11190-Bartender4.html` |
| Tukui | `tukui:elvui`, `tukui:tukui`, `https://tukui.org/elvui` |

A bare name such as `elvui` is refused, because it doesn't say which source to use. WoWInterface addons are named by the number in their page URL (`info11190-...` is `wowi:11190`). `adv list` prints each addon in the form `install` accepts.

For each addon addonvalet:

1. finds the newest release and the package for the flavor (see the sources below);
2. downloads it and checks it as well as the source allows;
3. unpacks it into a staging folder, then moves each addon folder into `AddOns`, replacing folders of the same name;
4. on update, moves aside folders the previous version had and the new one doesn't;
5. records the addon in the manifest, then deletes what it moved aside.

### If adv is interrupted

An install, update or removal writes down which folders it is about to move before moving any. If something goes wrong part-way, it puts every folder back where it was, so `AddOns` holds either the old version or the new one, never a mix:

- **A folder can't be moved** (WoW is running and holds a file open, for example): the change is undone at once and the error says why.
- **The run is stopped** (Ctrl-C, a closed terminal window, a crash, a power cut): the next `adv` run that changes this AddOns folder, or `adv list`, or opening the interactive screen, finishes the change if the manifest already records it, and undoes it otherwise. It says which it did (`note: undid an interrupted install or update of …`).

Ctrl-C while folders are being moved waits for the move to finish, which takes a moment, and then stops; a second Ctrl-C stops at once. In the interactive screen, Ctrl-C works like `q`: it waits until the current action finishes.

Only one `adv` changes an AddOns folder at a time. A second one (a command run while the interactive screen updates, say) is refused with `another adv (process …) is changing these addons`. If that process has ended, its lock is taken over automatically.

An install is refused if:

- the source has no package for the flavor (the error lists the flavors it offers);
- the package would overwrite folders that belong to another addon addonvalet installed;
- the source lists the folders a package should contain and the package holds different ones.

#### GitHub

- addonvalet takes the newest release, skipping drafts, and prereleases unless `--pre` is given.
- It reads the release's `release.json`, written by the author's packager, to find the package built for the flavor, preferring one that bundles its libraries. A release without `release.json` is refused, because addonvalet can't tell which file to install.
- The download is checked against GitHub's SHA-256 digest, or only its size for old assets without a digest.
- Set `GITHUB_TOKEN` when installing many addons; see below.

#### WoWInterface

- Each addon has one current file. WoWInterface has no prerelease channel; `--pre` has no effect.
- The download is checked against the MD5 WoWInterface publishes.
- addonvalet checks the flavor against the game versions the author marked. About half of WoWInterface's entries mark none; those install with a warning saying support can't be confirmed.
- WoWInterface keeps abandoned entries listed. addonvalet warns when an addon hasn't been updated there for over a year. Many addons moved to GitHub; for example, Questie on WoWInterface is a 2021 version, while the maintained one is `Questie/Questie` on GitHub.
- addonvalet reads game versions from WoWInterface's catalog (about 6 MB). It is cached for an hour (see [Cache](#cache)), so an addon uploaded in the last hour may install with the "lists no game versions" warning; `--refresh` avoids that.

#### Tukui

- Tukui's API lists only ElvUI (`tukui:elvui`) and Tukui (`tukui:tukui`). ElvUI publishes no GitHub releases, so this is the way to install it.
- Each addon has one current version and one ZIP for all flavors. addonvalet checks that the flavor appears in the game versions Tukui lists for it; `--pre` has no effect.
- Tukui gives no checksum. addonvalet compares the download against the `ETag` header, which Tukui sets to the file's MD5 (observed, not documented), and refuses the package unless it holds exactly the folders Tukui lists.
- Download links expire within minutes. addonvalet fetches a fresh one on every install, so this only shows up as an error if a download stalls; run the command again.

A folder of the same name that addonvalet didn't install is overwritten, and the output names it. Back up `AddOns` before the first run against a real install. To take over addons that are already installed without replacing them, use [`adopt`](#adv-adopt).

### `adv update [<addon>...]`

Checks every addon addonvalet installed in the chosen AddOns folder, or only the named ones, and updates those with a newer version. Each addon is updated from the source it was installed from. A failure is reported and the other addons still update.

- `--check` only lists which addons have a newer version; nothing is downloaded or changed.
- An addon installed with `--pre` keeps following prereleases. `adv update <addon> --pre` switches named addons to prereleases.
- `--force` reinstalls even addons that are up to date.

Addons are named as `list` prints them (`BigWigsMods/BigWigs`, `tukui:elvui`, `wowinterface:11190`), or, case-insensitively, by GitHub repo name (`bigwigs`) or title (`bartender4`, `"Titan Panel"`). A name matching several addons is refused with the list of matches.

### `adv remove <addon>...`

Deletes the named addons' folders from `AddOns` and removes them from the manifest. Names work as for `update`. Only folders addonvalet recorded for the addon are deleted; addons it didn't install can't be removed with it. Settings in `WTF/.../SavedVariables` are kept, so reinstalling restores them.

### `adv adopt`

Finds the addons in the chosen AddOns folder that addonvalet doesn't manage yet (installed by hand or by another manager), matches them to a source, and records them in the manifest so `update`, `remove` and `list` cover them. It changes no addon files. Run `adv update` afterwards to bring adopted addons to the source's version.

How an addon is matched:

1. **A source link in its TOC.** Packagers and authors write these into the addon's TOC: `X-WoWI-ID` (WoWInterface), a github.com repository URL in an `X-` field such as `X-Website` (GitHub), and `X-Tukui-ProjectID` (ElvUI and Tukui). When a TOC links to several sources, GitHub is tried first, then WoWInterface, then Tukui.
2. **The link is checked.** The addon must resolve on that source for the flavor, and its package must contain the folder that linked to it. To learn the package's folders, addonvalet uses the source's folder list (Tukui) or downloads the package and reads its contents (GitHub, WoWInterface), with the usual checksum check.
3. **Folders.** The adopted addon owns every folder of that package that is in AddOns. Folders the package has but AddOns lacks are listed; `update` adds them. When one package contains another addon's folder (Dominos's package includes Masque_Dominos), the bigger package claims it.
4. **Version.** If the installed TOC's `## Version` matches the source's version (`v16.04` and `16.04` count as the same), the addon is recorded as up to date. Otherwise the installed version is recorded and `update` replaces it with the source's.

An addon isn't adopted when:

- its TOCs link to no source addonvalet can install from. Many addons link only to CurseForge or Wago, and BigWigs names only its GitHub organization (it is still adopted through its WoWInterface ID). The output lists these with the CurseForge and Wago IDs it found;
- the only source copy looks abandoned (WoWInterface, not updated for over a year) and isn't the installed version, because updating from it could install an older version;
- its package would take folders that belong to an addon addonvalet already manages.

To manage an addon that wasn't matched, install it from a source: `adv install DeadlyBossMods/DeadlyBossMods` replaces its folders with the source's package and records it.

`--check` shows what would be adopted without writing the manifest (packages are still downloaded to read their folders). GitHub costs about three API requests per addon linked there; see [Cache](#cache) for the hourly limit.

### `adv where`

Shows the WoW installs addonvalet found (or was given), how it found each, the products and builds the launcher recorded in `.build.info`, each game folder with its `AddOns` path, the folder other commands will use, and the cache folder. It changes nothing. It exits with 1 when commands couldn't pick a folder, and says why:

```
WoW folder:   /Applications/World of Warcraft  (default location)
Products:     wow 10.0.2.47631
Game folder:  _retail_ (retail)  /Applications/World of Warcraft/_retail_/Interface/AddOns
Using:        /Applications/World of Warcraft/_retail_/Interface/AddOns (retail)
Cache:        /Users/me/Library/Caches/addonvalet
```

### `adv list`

Lists the addons addonvalet manages in the chosen AddOns folder, with version, flavor and folder count, the channel when it isn't stable, and `adopted` for addons brought in by `adopt` and not reinstalled since. Addons installed by hand or by other managers aren't listed; the last line says how many folders that leaves, so you know when `adopt` has something to do.

## Options

| Option | Commands | Meaning |
|---|---|---|
| `--wow-dir <dir>` | all | The World of Warcraft install folder. Default: `ADV_WOW_DIR`, then the install addonvalet finds. |
| `--flavor <name>` | all | `retail`, `classic`, `bcc`, `wrath`, `cata`, `mists`, `titan` or `forever`. Optional when it can be worked out from the folders. |
| `--addons-dir <dir>` | all | Use this `Interface/AddOns` folder instead of the one in the WoW folder. Default: `ADV_ADDONS_DIR`. |
| `--pre` | install, update | Allow prereleases (GitHub only). For `update`, switches the addons to prereleases. |
| `--force` | install, update | Reinstall even if already at the latest version. |
| `--check` | update, adopt | `update`: only show which addons have a newer version. `adopt`: only show what would be adopted. |
| `--refresh` | install, update | Download source catalogs again instead of using cached copies. |
| `--json` | all | Print one JSON document instead of text. |
| `-h`, `--help` | | Show usage. |
| `-v`, `--version` | | Print the version. |

Flavors as used by addonvalet:

| Flavor | Game |
|---|---|
| `retail` | The current expansion |
| `classic` | Classic Era (also Hardcore and Season of Discovery) |
| `bcc` | Burning Crusade Classic (Anniversary realms) |
| `wrath` | Wrath of the Lich King Classic |
| `cata` | Cataclysm Classic |
| `mists` | Mists of Pandaria Classic |
| `titan` | Wrath "Titan-Reforged" (China) |
| `forever` | WoW Forever (`_forever_`; runs on the modern client, addons ship `_Camelot` or `_Mainline` TOC files) |

## Environment variables

| Variable | Meaning |
|---|---|
| `ADV_WOW_DIR` | Default for `--wow-dir`. |
| `ADV_ADDONS_DIR` | Default for `--addons-dir`. |
| `ADV_CACHE_DIR` | Where catalogs are cached. Default: the system cache folder (see [Cache](#cache)). |
| `GITHUB_TOKEN` | A GitHub personal access token. Without one GitHub allows 60 API requests an hour; with one, 5000. A first install uses three; checking an installed addon for updates uses one (see [Cache](#cache)). The token is sent only to `api.github.com`. |

addonvalet reads only the environment it is started with: it doesn't load `.env` or `bunfig.toml` files from the current folder (running from source with `bun run` does load `.env`).

A flag always wins over an environment variable. With `ADV_WOW_DIR` set, passing `--addons-dir` uses that folder; it isn't an error.

## Examples

Set the WoW folder once and install a few addons:

```sh
export ADV_WOW_DIR="/Applications/World of Warcraft"
adv install BigWigsMods/BigWigs DeadlyBossMods/DeadlyBossMods --flavor retail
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
adv install tukui:elvui --flavor retail
```

```
installed tukui:elvui 16.04 (elvui-16.04.zip, MD5 checked)
  folders: ElvUI, ElvUI_Libraries, ElvUI_Options
```

Install from WoWInterface, by ID or page URL:

```sh
adv install wowi:11190 https://www.wowinterface.com/downloads/info9085-Dominos.html --flavor retail
```

```
installed wowinterface:11190 (Bartender4) 4.19.3 (Bartender4-4.19.3.zip, MD5 checked)
  folders: Bartender4
installed wowinterface:9085 (Dominos) 12.2.0 (Dominos-12.2.0.zip, MD5 checked)
  folders: Dominos, Dominos_Cast, Dominos_Config, Dominos_Progress, Dominos_Roll, Masque_Dominos
```

Warnings don't stop an install; they are printed under it:

```
installed wowinterface:18255 (HandyNotes_FlightMasters) v1.0.4 (HandyNotes_FlightMasters-v1.0.4.zip, MD5 checked)
  folders: HandyNotes_FlightMasters
  warning: WoWInterface lists no game versions for HandyNotes_FlightMasters; addonvalet can't confirm it supports retail
```

Install for Classic Era:

```sh
adv install Questie/Questie --flavor classic
```

An addon that doesn't support the flavor fails with the flavors it does support; other addons in the same command still install:

```
error: WeakAuras/WeakAuras2: WeakAuras/WeakAuras2 5.22.1 has no package for retail (offers: mists, titan, cata, classic, bcc)
```

Try addonvalet on a copy instead of the real install:

```sh
mkdir -p ~/wow-test
cp -R "/Applications/World of Warcraft/_retail_/Interface/AddOns" ~/wow-test/AddOns
adv install BigWigsMods/BigWigs --addons-dir ~/wow-test/AddOns --flavor retail
```

List what addonvalet installed:

```sh
adv list --flavor retail
```

```
BigWigsMods/BigWigs  v431.1  [retail]  13 folder(s)
DeadlyBossMods/DeadlyBossMods  12.1.29  [retail]  8 folder(s)
tukui:elvui  16.04  [retail]  3 folder(s)
wowinterface:11190 (Bartender4)  4.19.3  [retail]  1 folder(s)
```

The same addon installed from two sources would share folders, so the second install is refused. Pick one source per addon.

Check for updates, then update everything:

```sh
adv update --check --flavor retail
```

```
BigWigsMods/BigWigs v431.1 -> v432.0 available
tukui:elvui (ElvUI) 16.04 is up to date
wowinterface:11190 (Bartender4) 4.19.3 is up to date
1 update(s) available, 2 up to date
```

```sh
adv update --flavor retail
```

Take over addons that were installed before addonvalet, then update the one that's behind:

```sh
adv adopt --flavor retail
```

```
adopted wowinterface:11190 (Bartender4) 4.19.0, 4.19.3 available (1 folder, linked from Bartender4)
adopted wowinterface:5086 (BigWigs (Boss Timers & Tools)) v431.1, up to date (13 folders, linked from BigWigs)
adopted tullamods/Dominos (Dominos) 12.2.0, up to date (6 folders, linked from Dominos)
adopted tukui:elvui (ElvUI) 16.04, up to date (3 folders, linked from ElvUI)
adopted tukui:tukui (Tukui) 20.463, up to date (1 folder, linked from Tukui)
not matched to a source:
  DBM-Core and 7 more folders (<DBM Core> Main Core)
    no link to GitHub, WoWInterface or Tukui in its TOC
    also on CurseForge 3358, Wago qv633o6b
5 adopted, 1 not matched
To manage an addon that wasn't matched, install it from a source (owner/repo, wowi:<id>, tukui:<name>); that replaces its folders.
```

```sh
adv update --flavor retail
adv install DeadlyBossMods/DeadlyBossMods --flavor retail
```

Update or remove single addons by name:

```sh
adv update bigwigs elvui --flavor retail
adv remove "Titan Panel" --flavor retail
```

```
removed wowinterface:8092 (Titan Panel) 9.3.7 (16 folder(s))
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
      "warnings": [],
      "verifiedBy": "sha256"
    },
    { "status": "up-to-date", "key": "tukui:elvui", "source": "tukui", "ref": "elvui", "version": "16.04", "folders": ["ElvUI", "ElvUI_Libraries", "ElvUI_Options"] },
    { "status": "error", "input": "WeakAuras/WeakAuras2", "error": "WeakAuras/WeakAuras2 5.22.1 has no package for retail (offers: ...)" }
  ]
}
```

`status` is one of `installed`, `updated` (with `previousVersion`; equal to `version` after `--force`), `up-to-date` or `error`. `warnings` lists anything the user should know that didn't stop the install; `title` is the source's display name, when it has one. `verifiedBy` is the strongest check the download passed: `sha256`, `md5`, `size` or `none`.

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

`update` prints the same shape as `install`, with an extra `errors` list for names that matched no installed addon. With `--check`, results have `status` `update-available` (with `previousVersion`) or `up-to-date`.

`list` also returns `unmanaged`: the folders in AddOns no manifest entry owns.

`adopt` prints `adopted` (each with `key`, `source`, `ref`, `title`, `version` as recorded, `latestVersion`, `current`, `folders`, `missingFolders`, `linkedFrom` and `warnings`) and `unmatched` (each with `folders`, main folder first, `title`, `otherIds` such as `CurseForge 3358`, and `reasons`), plus `checkOnly`.

`remove` prints the removed addons (each with its former manifest entry, `removedFolders` and `missingFolders`) and any errors:

```json
{
  "addonsDir": "/Applications/World of Warcraft/_retail_/Interface/AddOns",
  "removed": [
    {
      "key": "wowinterface:8092",
      "addon": { "source": "wowinterface", "ref": "8092", "title": "Titan Panel", "version": "9.3.7", "folders": ["Titan", "TitanBag"] },
      "removedFolders": ["Titan", "TitanBag"],
      "missingFolders": []
    }
  ],
  "errors": []
}
```

## Exit codes

| Code | Meaning |
|---|---|
| 0 | Success. |
| 1 | At least one addon failed (install, update or remove), a name matched no installed addon or several, or an unexpected error. |
| 2 | Bad usage: unknown command or option, missing folder, unknown flavor. |

## Cache

addonvalet keeps a per-user cache, shared by all game folders:

| What | Kept for | Why |
|---|---|---|
| WoWInterface file list | its `max-age` (1 hour), then downloaded again | only read for the game versions each addon supports |
| GitHub release lists | its `max-age` (60 seconds), then revalidated | GitHub answers `304 Not Modified` when nothing changed, so only changed lists are downloaded again |
| GitHub `release.json` files | forever, by asset ID | assets never change once uploaded; skipping them halves the API requests per update check |

WoWInterface and Tukui versions, download links and checksums are always fetched fresh, and GitHub release lists are never older than a minute without being confirmed, so the cache doesn't hide updates.

Without a token, GitHub counts each `304` against its 60-requests-an-hour limit (checked 2026-12-14), so revalidating saves bandwidth but not requests. GitHub documents conditional requests as free; that may hold with a token and is untested.

| OS | Folder |
|---|---|
| macOS | `~/Library/Caches/addonvalet/` |
| Windows | `%LOCALAPPDATA%\addonvalet\Cache\` |
| Linux | `$XDG_CACHE_HOME/addonvalet/` (default `~/.cache/addonvalet/`) |

- A copy is used for as long as the source's `Cache-Control: max-age` allows (an hour for WoWInterface), then downloaded again.
- If the WoWInterface download fails, a copy up to 7 days old is used instead and the install prints a warning saying so. GitHub release lists never fall back to an old copy: the command fails instead of possibly missing an update.
- `--refresh` ignores fresh copies for one run.
- Deleting the folder is always safe.

## Where addonvalet keeps its state

addonvalet keeps its files in `Interface/.addonvalet/`, next to `AddOns`, in each game folder:

```
_retail_/Interface/
├── AddOns/              addons
└── .addonvalet/
    ├── manifest.json    which addons addonvalet installed and which folders each owns
    ├── lock             while an adv run is changing this AddOns folder
    ├── journal/         while a change is in progress: which folders move where
    ├── staging/         temporary: a new version's folders before they move into AddOns
    └── backup/          temporary: folders moved out of AddOns until the change is recorded
```

The game ignores this folder. Deleting it makes addonvalet forget what it installed; the addons stay in place.
