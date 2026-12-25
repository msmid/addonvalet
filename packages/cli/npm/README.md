# addonvalet

A command-line manager for World of Warcraft addons. It installs and updates addons from GitHub releases, WoWInterface and Tukui (ElvUI), and finds your WoW install by itself.

```sh
npm install -g addonvalet

adv         # interactive screen: list, update, install, remove
adv where   # show the WoW install and AddOns folder addonvalet will use
adv adopt   # take over addons you already have
adv install BigWigsMods/BigWigs tukui:elvui wowi:11190
adv update --check
adv update
adv list
adv remove bigwigs
```

addonvalet is a self-contained binary; npm installs the one for your platform (macOS, Linux and Windows, x64 and arm64). Node.js only runs a small launcher.

Back up your `Interface/AddOns` folder before the first run: addonvalet replaces existing folders with the same names as the addons it installs.

Status: prototype. License: MIT.
