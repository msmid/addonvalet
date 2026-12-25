# WoW addon directories

Where World of Warcraft keeps addons for each flavor, and what addonvalet assumes about it. Written from general knowledge of the client on 2026-12-14, not checked against every install. The titan entries are unknown. The forever entries were checked on a Windows install on 2026-12-16.

## Layout

```
World of Warcraft/                    WoW folder (--wow-dir)
│                                       Windows: C:\Program Files (x86)\World of Warcraft
│                                       macOS:   /Applications/World of Warcraft
├── .build.info                       installed products and their versions
├── Data/                             game data shared by all game folders
│
├── _retail_/                         retail
│   ├── Interface/
│   │   ├── AddOns/                   addons
│   │   │   ├── BigWigs/
│   │   │   │   ├── BigWigs.toc
│   │   │   │   └── ...
│   │   │   └── DBM-Core/ ...
│   │   └── .addonvalet/                     addonvalet's state (manifest, journal, staging)
│   ├── WTF/                          settings and SavedVariables
│   │   └── Account/<ACCOUNT>/
│   │       ├── SavedVariables/                       account-wide addon data
│   │       └── <Realm>/<Character>/SavedVariables/   per-character addon data
│   └── Cache/, Logs/, Screenshots/, ...
│
├── _classic_era_/                    classic (Classic Era, Hardcore, Season of Discovery)
│   └── Interface/AddOns/
│
├── _classic_/                        current progression Classic: mists as of 2026-12
│   └── Interface/AddOns/               (earlier wrath, then cata)
│
├── _anniversary_/                    bcc (Anniversary realms)
│   └── Interface/AddOns/
│
├── _forever_/                        forever (WoW Forever)
│   └── Interface/AddOns/
│
├── _ptr_/  _xptr_/  _beta_/          retail test clients, if installed
├── _classic_ptr_/  _classic_beta_/   progression Classic test clients
└── _classic_era_ptr_/                Classic Era test client
```

## By flavor

| Flavor | Game folder | Addon folder | Certainty |
|---|---|---|---|
| `retail` | `_retail_` | `_retail_/Interface/AddOns` | Sure |
| `classic` | `_classic_era_` | `_classic_era_/Interface/AddOns` | Sure |
| `mists` | `_classic_` | `_classic_/Interface/AddOns` | Sure for now; the folder moves to each new progression Classic |
| `bcc` | `_anniversary_` | `_anniversary_/Interface/AddOns` | Fairly sure |
| `wrath`, `cata` | formerly `_classic_` | none today | Replaced by Mists in `_classic_` |
| `titan` | unknown | unknown | China-only client |
| `forever` | `_forever_` | `_forever_/Interface/AddOns` | Sure: seen on a Windows install. Modern client: addons ship `_Camelot` or `_Mainline` TOC files |

addonvalet's mapping lives in `GAME_FOLDER` in `packages/core/src/flavor.ts`. Flavors without an entry can only be targeted with `--addons-dir`.

## What follows for addonvalet

- **Each game folder has its own `AddOns` and `WTF`.** Nothing is shared between flavors: an addon used on retail and Classic Era is installed twice, once per game folder, and addonvalet keeps a separate manifest in each.
- **Addon data lives in `WTF`, not `AddOns`.** `WTF/.../SavedVariables` holds addon settings, so replacing an addon folder keeps the user's configuration. addonvalet never writes to `WTF`.
- **The client loads only folders with a matching TOC.** A folder under `AddOns` is an addon only if it contains `<FolderName>.toc` or a flavored variant such as `<FolderName>_Mainline.toc`. One addon often ships several such folders (BigWigs installs 13).
- **`_classic_` changes meaning over time.** When Blizzard moves progression Classic to the next expansion, `GAME_FOLDER.mists` has to move with it, or addonvalet will install the wrong flavor's packages there.
- **Test clients aren't mapped.** Use `--addons-dir <game folder>/Interface/AddOns --flavor <flavor>` for `_ptr_`, `_beta_` and the other test folders.

## Where installs are found

When no folder is given, addonvalet looks in these places (`packages/core/src/detect.ts`) and keeps those containing at least one known game folder:

| OS | Places |
|---|---|
| macOS | `/Applications/World of Warcraft`, `~/Applications/World of Warcraft` |
| Windows | `InstallPath` under `HKLM\SOFTWARE\WOW6432Node\Blizzard Entertainment\World of Warcraft` (usually ends in a game folder such as `\_retail_\`, so addonvalet uses its parent), then `%ProgramFiles(x86)%\World of Warcraft` and `%ProgramFiles%\World of Warcraft` |
| Linux (Wine) | `<prefix>/drive_c/Program Files (x86)/World of Warcraft` and `.../Program Files/World of Warcraft`, for the prefixes `$WINEPREFIX` or `~/.wine`, `~/Games/*` (Lutris), `~/.steam/steam/steamapps/compatdata/*/pfx` and `~/.local/share/Steam/steamapps/compatdata/*/pfx` (Proton), `~/.local/share/bottles/bottles/*` and the Flatpak Bottles equivalent |

Checked on a real macOS install only (2026-12-14). The Windows registry lookup and the Linux prefixes are covered by tests with a simulated file system.

## Checking an install

`adv where` shows what addonvalet found. By hand:

```sh
ls "/Applications/World of Warcraft"
```

`.build.info` names the installed products and their builds. It is a pipe-separated table whose header names the columns (`Branch!STRING:0|Active!DEC:1|...|Version!STRING:0|Product!STRING:0`); `adv where` prints its `Product` and `Version` columns. Its product codes (such as `wow`, `wow_classic`, `wow_classic_era`) are the authoritative link between game folders and products; addonvalet could match on them instead of folder names in future.
