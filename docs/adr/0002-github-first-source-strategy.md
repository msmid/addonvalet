# GitHub releases are the primary source

`addonvalet` installs from sources in this order: GitHub releases that carry a `release.json` asset; then WoWInterface and Tukui; then CurseForge and Wago only when the user supplies their own API key. GitHub needs no key, gives every asset a SHA-256 digest, and covers the major addons (checked 2026-12-05: BigWigs, DBM, WeakAuras, Details!, Questie, Masque, KuiNameplates). CurseForge's key is issued by manual review and must stay secret, so it can't ship inside an npm package or binary; Wago's API is undocumented and needs a paid key per user.

## Consequences

- Long-tail addons that exist only on CurseForge are unavailable without a user key.
- Downloads through GitHub don't pay authors the way CurseForge and Wago downloads do. Some authors may object; how `addonvalet` surfaces this is still open.
- The search index (WowUp Hub, instawow-data or our own) is a separate, still-open decision. The GitHub source works from `owner/repo` alone.
