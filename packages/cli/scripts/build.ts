/**
 * Build addonvalet for distribution.
 *
 *   bun run build:all     all platforms (from the repo root, or packages/cli)
 *   bun run build         only this machine's platform
 *
 * Output in packages/cli/dist/:
 *   npm/addonvalet/             wrapper package: Node launcher + optionalDependencies
 *   npm/@addonvalet/<os>-<arch>/ one package per platform with the compiled binary
 *   release/                    addonvalet-<version>-<os>-<arch>.tar.gz|.zip and SHA256SUMS
 *
 * Nothing is published; see docs/release.md.
 */
import { createHash } from "node:crypto";
import { chmod, copyFile, exists, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { parseArgs } from "node:util";
import type { BunPlugin } from "bun";
import { zipSync } from "fflate";

/** Product name: npm packages and release archives. */
export const PACKAGE = "addonvalet";
/** Command name: the binary and the launcher. */
export const COMMAND = "adv";
/**
 * npm scope of the platform packages (@addonvalet/darwin-arm64, ...). Unscoped
 * addonvalet-<os>-<arch> names tripped npm's spam detection on the first release.
 */
export const PLATFORM_SCOPE = "@addonvalet";

/** npm's os/cpu names, and Bun's compile target for each. */
export const TARGETS = [
  { os: "darwin", cpu: "arm64", bun: "bun-darwin-arm64" },
  { os: "darwin", cpu: "x64", bun: "bun-darwin-x64" },
  { os: "linux", cpu: "x64", bun: "bun-linux-x64" },
  { os: "linux", cpu: "arm64", bun: "bun-linux-arm64" },
  { os: "win32", cpu: "x64", bun: "bun-windows-x64" },
  { os: "win32", cpu: "arm64", bun: "bun-windows-arm64" },
] as const;

type Target = (typeof TARGETS)[number];

/** The CLI package: sources, npm templates, package.json with the version. */
const ROOT = join(import.meta.dir, "..");
/** The repository: LICENSE. */
const REPO = join(ROOT, "..", "..");
const DIST = join(ROOT, "dist");

function exeName(t: Target): string {
  return t.os === "win32" ? `${COMMAND}.exe` : COMMAND;
}

function platformPackage(t: Target): string {
  return `${PLATFORM_SCOPE}/${platformId(t)}`;
}

function platformId(t: Target): string {
  return `${t.os}-${t.cpu}`;
}

async function run(cmd: string[], cwd = ROOT): Promise<void> {
  const proc = Bun.spawn(cmd, { cwd, stdout: "inherit", stderr: "inherit" });
  if ((await proc.exited) !== 0) throw new Error(`failed: ${cmd.join(" ")}`);
}

async function writeJson(path: string, value: unknown): Promise<void> {
  await writeFile(path, `${JSON.stringify(value, null, 2)}\n`);
}

async function sha256(path: string): Promise<string> {
  return createHash("sha256").update(await readFile(path)).digest("hex");
}

/** Fields copied from the CLI package.json into every published package. */
interface Shared {
  version: string;
  /** npm provenance requires this to match the GitHub repository that publishes. */
  repository?: unknown;
}

/**
 * A compiled Bun binary by default reads `.env` and `bunfig.toml` from the folder it is run in.
 * addonvalet runs from any folder, so that would let a stray `.env` set `GITHUB_TOKEN` or `ADV_ADDONS_DIR`,
 * and a `bunfig.toml` `preload` run arbitrary code (checked with Bun 1.4.2). Turn every autoload off,
 * including the ones that are off by default today.
 */
const NO_AUTOLOAD = {
  autoloadDotenv: false,
  autoloadBunfig: false,
  autoloadTsconfig: false,
  autoloadPackageJson: false,
} as const;

/**
 * Ink loads React DevTools only when DEV=true and the package is installed, but
 * the bundler still has to resolve the import, and marking it external makes the
 * binary fail at startup. Bundle an empty module in its place.
 */
const noReactDevtools: BunPlugin = {
  name: "no-react-devtools",
  setup(build) {
    build.onResolve({ filter: /^react-devtools-core$/ }, () => ({ path: "react-devtools-core", namespace: "stub" }));
    build.onLoad({ filter: /.*/, namespace: "stub" }, () => ({ contents: "export default {};", loader: "js" }));
  },
};

function isHost(t: Target): boolean {
  return t.os === process.platform && t.cpu === process.arch;
}

/** Run the binary in a folder holding a `.env` and a `bunfig.toml`; throw if either takes effect. */
export async function checkIgnoresWorkingFolder(bin: string): Promise<void> {
  const dir = await mkdtemp(join(tmpdir(), `${COMMAND}-autoload-`));
  try {
    const marker = join(dir, "preload-ran");
    await writeFile(join(dir, ".env"), `ADV_CACHE_DIR=${join(dir, "from-dotenv")}\n`);
    await writeFile(join(dir, "bunfig.toml"), `preload = ["./preload.ts"]\n`);
    await writeFile(join(dir, "preload.ts"), `require("node:fs").writeFileSync(${JSON.stringify(marker)}, "");\n`);
    const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith("ADV_")));
    const proc = Bun.spawn([bin, "where", "--json"], { cwd: dir, env, stdout: "pipe", stderr: "pipe" });
    const out = await new Response(proc.stdout).text();
    await proc.exited; // exits 1 when no WoW install is found; only the output matters here
    const { cacheDir } = JSON.parse(out) as { cacheDir: string };
    if (cacheDir.includes("from-dotenv")) throw new Error(`${bin} loaded .env from the working folder`);
    if (await exists(marker)) throw new Error(`${bin} ran a bunfig.toml preload from the working folder`);
    console.log("checked: ignores .env and bunfig.toml in the working folder");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

async function buildPlatform(t: Target, { version, repository }: Shared): Promise<string> {
  const dir = join(DIST, "npm", platformPackage(t));
  const bin = join(dir, "bin", exeName(t));
  await mkdir(join(dir, "bin"), { recursive: true });
  console.log(`compiling ${t.bun}`);
  const result = await Bun.build({
    entrypoints: [join(ROOT, "src", "cli.ts")],
    minify: true,
    plugins: [noReactDevtools],
    compile: { target: t.bun, outfile: bin, ...NO_AUTOLOAD },
  });
  if (!result.success) throw new AggregateError(result.logs, `compiling ${t.bun} failed`);
  if (t.os !== "win32") await chmod(bin, 0o755);
  if (isHost(t)) await checkIgnoresWorkingFolder(bin);

  await copyFile(join(REPO, "LICENSE"), join(dir, "LICENSE"));
  await writeJson(join(dir, "package.json"), {
    name: platformPackage(t),
    version,
    description: `${PACKAGE} binary for ${platformId(t)}`,
    license: "MIT",
    repository,
    os: [t.os],
    cpu: [t.cpu],
    files: ["bin", "LICENSE"],
    preferUnplugged: true,
  });
  return bin;
}

async function buildWrapper({ version, repository }: Shared, targets: readonly Target[]): Promise<void> {
  const dir = join(DIST, "npm", PACKAGE);
  const launcherPath = `bin/${COMMAND}.js`;
  await mkdir(join(dir, "bin"), { recursive: true });
  const launcher = (await readFile(join(ROOT, "npm", "launcher.js"), "utf8"))
    .replaceAll("__ADV_PLATFORMS__", JSON.stringify(TARGETS.map(platformId)))
    .replaceAll("__ADV_PLATFORM_SCOPE__", JSON.stringify(PLATFORM_SCOPE));
  if (/__ADV_[A-Z_]+__/.test(launcher)) throw new Error("launcher.js still has an unfilled placeholder");
  await writeFile(join(dir, launcherPath), launcher);
  await chmod(join(dir, launcherPath), 0o755);
  await copyFile(join(ROOT, "npm", "README.md"), join(dir, "README.md"));
  await copyFile(join(REPO, "LICENSE"), join(dir, "LICENSE"));
  await writeJson(join(dir, "package.json"), {
    name: PACKAGE,
    version,
    description: "World of Warcraft addon manager",
    license: "MIT",
    repository,
    keywords: ["world-of-warcraft", "wow", "addons", "addon-manager", "cli"],
    bin: { [COMMAND]: launcherPath },
    files: ["bin", "README.md", "LICENSE"],
    engines: { node: ">=18" },
    // Always every platform, even for a --current build: the wrapper must not depend on where it was built.
    optionalDependencies: Object.fromEntries(TARGETS.map((t) => [platformPackage(t), version])),
  });
  if (targets.length < TARGETS.length) {
    console.log("note: wrapper lists all platforms, but only some were built");
  }
}

/** A downloadable archive per platform for GitHub Releases (and later Homebrew/Scoop). */
async function buildArchive(t: Target, bin: string, version: string): Promise<string> {
  const out = join(DIST, "release");
  await mkdir(out, { recursive: true });
  const base = `${PACKAGE}-${version}-${platformId(t)}`;
  if (t.os === "win32") {
    const name = `${base}.zip`;
    const zip = zipSync({
      [exeName(t)]: new Uint8Array(await readFile(bin)),
      LICENSE: new Uint8Array(await readFile(join(REPO, "LICENSE"))),
    });
    await writeFile(join(out, name), zip);
    return name;
  }
  // tar keeps the executable bit, which zip tools often drop on Unix.
  const stage = join(DIST, "stage", base);
  await rm(stage, { recursive: true, force: true });
  await mkdir(stage, { recursive: true });
  await copyFile(bin, join(stage, COMMAND));
  await chmod(join(stage, COMMAND), 0o755);
  await copyFile(join(REPO, "LICENSE"), join(stage, "LICENSE"));
  const name = `${base}.tar.gz`;
  await run(["tar", "-czf", join(out, name), "-C", stage, COMMAND, "LICENSE"]);
  return name;
}

async function main(): Promise<void> {
  const { values } = parseArgs({ options: { current: { type: "boolean", default: false } } });
  const pkg = JSON.parse(await readFile(join(ROOT, "package.json"), "utf8")) as Shared;
  if (!pkg.repository) console.log("note: no repository in package.json; npm provenance needs one before publishing");
  const targets = values.current
    ? TARGETS.filter((t) => t.os === process.platform && t.cpu === process.arch)
    : TARGETS;
  if (targets.length === 0) throw new Error(`no target for ${process.platform}-${process.arch}`);

  await rm(DIST, { recursive: true, force: true });
  const archives: string[] = [];
  for (const t of targets) {
    const bin = await buildPlatform(t, pkg);
    archives.push(await buildArchive(t, bin, pkg.version));
  }
  await buildWrapper(pkg, targets);
  await rm(join(DIST, "stage"), { recursive: true, force: true });

  const sums = await Promise.all(archives.map(async (a) => `${await sha256(join(DIST, "release", a))}  ${a}`));
  await writeFile(join(DIST, "release", "SHA256SUMS"), `${sums.join("\n")}\n`);
  console.log(`\nbuilt ${pkg.version} for ${targets.map(platformId).join(", ")} in ${relative(process.cwd(), DIST) || "."}/`);
}

if (import.meta.main) await main();
