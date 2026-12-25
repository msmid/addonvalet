# addonvalet

A command-line and terminal UI manager that installs and updates World of Warcraft addons from public release sources.

## Language

### Game side

**Flavor**:
One variant of the game client with its own `Interface/AddOns` folder and interface version range, such as Retail, Classic Era or Mists Classic.
_Avoid_: game version, client, edition

**WoW folder**:
The World of Warcraft install folder; it holds one game folder per installed flavor.
_Avoid_: game dir, install path

**Game folder**:
The folder inside the WoW folder for one flavor's client (`_retail_`, `_classic_era_`, `_classic_`, `_anniversary_`), containing its `Interface/AddOns`.
_Avoid_: product folder, flavor folder

**Interface version**:
The integer a client reports for its build (e.g. 120107); an addon folder's TOC declares which ones it supports.
_Avoid_: TOC version, patch number

**Addon folder**:
One directory directly under `AddOns` that the client loads, identified by a TOC file of the same name.
_Avoid_: module, plugin

**TOC**:
The metadata file inside an addon folder that names its title, interface versions, dependencies and files to load; a folder may carry a flavored TOC per flavor alongside a generic one.
_Avoid_: manifest

**Addon**:
What the user installs as one unit: everything one release package unpacks, which may be several addon folders (e.g. DBM installs DBM-Core plus many DBM-* folders).
_Avoid_: mod, package (for the installed thing)

### Distribution side

**Source**:
A place `addonvalet` downloads addons from (GitHub, WoWInterface, Tukui, CurseForge, Wago), each reached through its own adapter.
_Avoid_: provider, registry (except for the hosted sites specifically), repo

**Release**:
One published version of an addon on a source, which may offer several packages.
_Avoid_: build, tag

**Release channel**:
Which releases an addon follows: stable, or prerelease (also accepts alphas and betas). Only GitHub has prereleases.
_Avoid_: track, branch, release type

**Package**:
The installable ZIP the author's packager built for a release and one or more flavors.
_Avoid_: archive, asset (asset is GitHub's word for any attached file)

**Source archive**:
A snapshot of the addon's repository (tag zip, branch zip). Not installable; see ADR-0003.
_Avoid_: source zip, tarball

**Release metadata**:
The `release.json` asset the packager attaches to a GitHub release, mapping each package to the flavors and interface versions it supports.

**Index**:
`addonvalet`'s own curated catalog of addons that can be installed now, chosen by rules from every source and published as the single source of truth for finding addons by name. An addon available on several sources appears once, under its preferred source.
_Avoid_: registry, database, catalogue (for third-party lists, say "catalog" with its owner's name)

**Listing**:
One addon's entry on one source, such as a GitHub repository or a WoWInterface file ID. The same addon may have listings on several sources.
_Avoid_: entry (for a source's own record), project

### Ownership

**Manifest**:
`addonvalet`'s record of which addons it installed, from which source and release, and which addon folders each owns.
_Avoid_: lockfile (until pinning exists), database

**Adopt**:
Taking an addon that was installed without `addonvalet` into the manifest by matching its folders to a source.
_Avoid_: reconcile, link, import

**Fingerprint**:
A hash over an addon folder's TOC and loaded files that a source uses to identify which release is installed.
