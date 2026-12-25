# The index is our own, built daily in CI by rules, and committed to the repo

To install and search by name, adv needs an index. We build our own: a scheduled CI job builds it daily from the sources and commits the generated list to `main`. That list is the single source of truth: adv finds addons by name only through it, and never searches the sources itself. The job chooses entries by rules, not by hand, and keeps only addons adv can install right now. A hand-kept corrections file covers what rules can't decide: aliases, addons to include or exclude, and names claimed by two addons. Only the maintainer edits the rules and corrections; there are no outside submissions yet.

Where the entries come from (checked 2026-12-25):

- **GitHub:** repositories seeded from ogri-la/strongbox-catalogue, the only third-party list under a permissive grant (Creative Commons Public Domain Mark), plus repositories added in the corrections file. A repository is kept only while its latest release carries `release.json` (ADR-0003). Our own discovery may replace the seed later.
- **WoWInterface:** its full file list (8,353 entries), filtered: updated in the last 12 months, declaring a current game client, at least 20 downloads a month. About 870 entries pass, half of which are also on GitHub.
- **Tukui:** its two entries (ElvUI, Tukui).
- An addon with listings on several sources appears once, under the first in ADR-0002's order: GitHub, WoWInterface, Tukui.

Before publishing, the job checks the format and that every entry is installable. It refuses to publish if the entry count drops sharply. When a source is unreachable, its entries from the previous list are kept. Each build reports what entries were added, removed or moved to another source.

## Considered Options

- **Depend on a third-party catalog.** layday/github-wow-addon-catalogue is GPL-3.0, instawow-data has no licence and is three-quarters CurseForge data, and WowUp Hub's API is undocumented and finds few addons. Each is maintained by one person.
- **Search the sources live from adv.** GitHub allows 60 unauthenticated requests an hour and can't filter for releases with `release.json`.
- **Use WoWInterface's list unfiltered, or have adv filter it.** Unfiltered, it is mostly stale: only 795 entries changed in the last 90 days, and the copies of Questie (2021), Details! (2020) and Bagnon (2019) there are abandoned. Filtering in adv would split the source of truth between our list and each user's machine.
- **Curate WoWInterface by hand.** Too slow to keep up; rules do the same job and can be tuned.
- **GitHub only.** It covers about 55% of downloads among the 100 most-downloaded CurseForge addons, but would lose maintained WoWInterface-only addons such as TomTom, GTFO, Clique, HealBot and TradeSkillMaster.

## Consequences

- Addons only on CurseForge or Wago (Bagnon, Baganator, Auctionator, Details!, Leatrix Plus) can't be found by name, as they can't be installed (ADR-0002).
- WoWInterface's terms forbid automated access and redistribution. The index republishes a filtered part of its list, so it keeps only the facts adv needs: ID, name, folders, game versions and last update. It doesn't copy descriptions or images.
- The CLI's CI must ignore commits that change only the index data. The list is written sorted, one entry per line, so daily commits are small diffs.
