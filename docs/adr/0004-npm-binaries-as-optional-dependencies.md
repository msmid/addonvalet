# npm ships compiled binaries as per-platform optional dependencies

addonvalet is distributed as Bun-compiled, self-contained binaries (60–82 MB each). On npm, the package `addonvalet` holds only a small Node launcher and lists one package per platform (`@addonvalet/darwin-arm64`, `@addonvalet/win32-x64`, ...) as `optionalDependencies`; each platform package declares `os` and `cpu`, so npm installs only the matching one. This is the pattern esbuild, Biome and others use.

## Considered Options

- **Download the binary in a `postinstall` script.** Rejected: pnpm (10+) and Bun skip lifecycle scripts by default, corporate proxies and offline mirrors break it, and the download wouldn't be covered by the registry's integrity checks.
- **Ship the TypeScript source and require Bun.** Rejected: most WoW players have neither Node nor Bun; the npm package is one channel among several (GitHub Releases archives now, Homebrew and Scoop later), and all of them use the same binaries.
- **One package containing every binary.** Rejected: about 450 MB per install.
- **Unscoped platform packages (`addonvalet-<os>-<arch>`).** Tried first. In the first release, npm accepted four of them and then refused the fifth with "Package name triggered spam detection". The platform packages now live under the `@addonvalet` npm organization, as esbuild's (`@esbuild/*`) and Biome's (`@biomejs/*`) do. Only the scope's owners can publish there, so the names can't be squatted. The four unscoped packages that attempt published are unused, and their 0.1.0 versions are to be unpublished.

## Consequences

- Installing with `--omit=optional` / `--no-optional` leaves no binary; the launcher says so.
- Every release publishes seven packages, platform packages before the wrapper, all with the same version.
- Node is needed only for the launcher; `ADV_BINARY` points the launcher at another binary for testing.
