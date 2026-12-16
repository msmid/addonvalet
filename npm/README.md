# wam

A command-line manager for World of Warcraft addons. It installs and updates addons from GitHub releases, WoWInterface and Tukui (ElvUI), and finds your WoW install by itself.

```sh
npm install -g @msmid/wam

wam where                                   # show the WoW install and AddOns folder wam will use
wam install BigWigsMods/BigWigs tukui:elvui wowi:11190
wam update --check
wam update
wam list
wam remove bigwigs
```

wam is a self-contained binary; npm installs the one for your platform (macOS, Linux and Windows, x64 and arm64). Node.js only runs a small launcher.

Back up your `Interface/AddOns` folder before the first run: wam replaces existing folders with the same names as the addons it installs.

Status: prototype. License: MIT.
