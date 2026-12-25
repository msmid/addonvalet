# Building and releasing addonvalet

## Build locally

```sh
bun run build        # this machine's platform only
bun run build:all    # all six platforms (cross-compiled; about 20 s)
```

Output in `packages/cli/dist/` (ignored by git); paths below are relative to it:

| Path | What |
|---|---|
| `npm/addonvalet/` | `addonvalet`: the Node launcher (`bin/adv.js`), README, and `optionalDependencies` on every platform package |
| `npm/@addonvalet/<os>-<arch>/` | `@addonvalet/<os>-<arch>`: the compiled binary in `bin/`, with `os`/`cpu` set so npm installs only the matching one |
| `release/` | `addonvalet-<version>-<os>-<arch>.tar.gz` (`.zip` for Windows) and `SHA256SUMS`, for GitHub Releases |

Platforms: `darwin-arm64`, `darwin-x64`, `linux-x64`, `linux-arm64`, `win32-x64`, `win32-arm64`. The platform list is set in `packages/cli/scripts/build.ts`. Why this layout: [ADR-0004](adr/0004-npm-binaries-as-optional-dependencies.md).

`packages/cli/scripts/build.ts` compiles with Bun's build API (`Bun.build` with `compile`) rather than the `bun build` command, for one reason: a plugin replaces `react-devtools-core` with an empty module. Ink (the interactive screen) imports it only when `DEV=true`, but the bundler must still resolve it, and leaving it external makes the binary fail at startup.

The binaries are compiled with Bun's `.env`, `bunfig.toml`, `tsconfig.json` and `package.json` autoloading turned off: by default a compiled Bun binary reads `.env` and `bunfig.toml` from the folder it runs in, and a `bunfig.toml` `preload` runs code. The build runs the host binary in a folder holding both files and fails if either takes effect.

Try a build without publishing:

```sh
cd packages/cli
dist/npm/@addonvalet/darwin-arm64/bin/adv --version
ADV_BINARY=dist/npm/@addonvalet/darwin-arm64/bin/adv node dist/npm/addonvalet/bin/adv.js where
```

## Release

The version lives in `packages/cli/package.json`. To release:

1. Set `version` in `packages/cli/package.json` and commit.
2. Tag and push: `git tag v0.1.0 && git push origin main v0.1.0`.

`.github/workflows/release.yml` then:

1. checks the tag matches `packages/cli/package.json`, typechecks, tests and builds all platforms;
2. runs every binary on its own OS (`--version`, `--help`) and runs the launcher under Node 22;
3. publishes the six platform packages with `--access public --provenance`, waits until npm shows all six (this can take several minutes), then publishes `addonvalet`, so an install never gets the launcher without its binary. Versions already on npm are skipped, so rerunning the job after a partial publish or a timeout finishes it;
4. creates a GitHub Release with the archives and `SHA256SUMS`.

`ci.yml` typechecks and tests on Linux, macOS and Windows for every push to `main` and every pull request, and checks that all platforms build.

### One-time setup

- **GitHub repository.** [msmid/addonvalet](https://github.com/msmid/addonvalet). `repository` in `packages/cli/package.json` must name it: the build copies it into every package, and npm provenance refuses to publish without a matching one.
- **Runners.** The smoke tests use `ubuntu-24.04-arm` and `windows-11-arm`, which are free for public repositories only; on a private repository, drop those two rows or use paid larger runners. `macos-15-intel` covers Intel Macs.
- **npm.** `addonvalet` is an unscoped package; the platform packages are published under the `@addonvalet` npm organization. Publishing uses npm's trusted publishing: npm trusts this repository's `release.yml` run in the `release` environment, through GitHub's OIDC token, so there is no npm token to store or renew. Each of the seven packages has it set on npmjs.com (package, Settings, Trusted Publisher: GitHub Actions, `msmid`, `addonvalet`, `release.yml`, environment `release`). A new package (a new platform, say) can't be configured before it exists: publish its first version by hand or with a short-lived token, then add the trusted publisher. Require approval on the `release` environment if you want a manual gate before publishing.

## Not done yet

- **Code signing.** The binaries are unsigned (macOS ad-hoc only).
  - npm installs don't set macOS's quarantine flag, so they run.
  - Archives downloaded from GitHub in a browser do get it; Gatekeeper then blocks the binary until `xattr -d com.apple.quarantine adv` or signing and notarization with an Apple Developer ID.
  - Windows Smart App Control and SmartScreen may block or warn about the unsigned `adv.exe`; an Authenticode certificate fixes that.
- **Homebrew and Scoop.** Both can install from the GitHub Release archives; a tap formula and a bucket manifest need the release URLs and checksums from `SHA256SUMS`.
- **musl (Alpine Linux).** Bun can build `bun-linux-x64-musl`, but npm versions without `libc` filtering would install it next to the glibc binary on every Linux x64 machine, so it's left out.
- **Size.** Each binary embeds the Bun runtime: 60–82 MB unpacked, 24–39 MB compressed.
