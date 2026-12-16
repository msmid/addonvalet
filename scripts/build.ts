/**
 * Build wam for distribution.
 *
 *   bun run scripts/build.ts            all platforms
 *   bun run scripts/build.ts --current  only this machine's platform
 *
 * Output in dist/:
 *   npm/wam/                 wrapper package: Node launcher + optionalDependencies
 *   npm/wam-<os>-<arch>/     one package per platform with the compiled binary
 *   release/                 wam-<version>-<os>-<arch>.tar.gz|.zip and SHA256SUMS
 *
 * Nothing is published; see docs/release.md.
 */
import { createHash } from "node:crypto";
import { chmod, copyFile, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { zipSync } from "fflate";

export const SCOPE = "@msmid";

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

const ROOT = join(import.meta.dir, "..");
const DIST = join(ROOT, "dist");

function exeName(t: Target): string {
  return t.os === "win32" ? "wam.exe" : "wam";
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

/** Fields copied from the root package.json into every published package. */
interface Shared {
  version: string;
  /** npm provenance requires this to match the GitHub repository that publishes. */
  repository?: unknown;
}

async function buildPlatform(t: Target, { version, repository }: Shared): Promise<string> {
  const dir = join(DIST, "npm", `wam-${platformId(t)}`);
  const bin = join(dir, "bin", exeName(t));
  await mkdir(join(dir, "bin"), { recursive: true });
  console.log(`compiling ${t.bun}`);
  await run([process.execPath, "build", "--compile", "--minify", `--target=${t.bun}`, "src/cli.ts", "--outfile", bin]);
  if (t.os !== "win32") await chmod(bin, 0o755);

  await copyFile(join(ROOT, "LICENSE"), join(dir, "LICENSE"));
  await writeJson(join(dir, "package.json"), {
    name: `${SCOPE}/wam-${platformId(t)}`,
    version,
    description: `wam binary for ${platformId(t)}`,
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
  const dir = join(DIST, "npm", "wam");
  await mkdir(join(dir, "bin"), { recursive: true });
  const launcher = (await readFile(join(ROOT, "npm", "launcher.js"), "utf8"))
    .replaceAll("__WAM_SCOPE__", SCOPE)
    .replaceAll("__WAM_PLATFORMS__", JSON.stringify(TARGETS.map(platformId)));
  if (/__WAM_[A-Z_]+__/.test(launcher)) throw new Error("launcher.js still has an unfilled placeholder");
  await writeFile(join(dir, "bin", "wam.js"), launcher);
  await chmod(join(dir, "bin", "wam.js"), 0o755);
  await copyFile(join(ROOT, "npm", "README.md"), join(dir, "README.md"));
  await copyFile(join(ROOT, "LICENSE"), join(dir, "LICENSE"));
  await writeJson(join(dir, "package.json"), {
    name: `${SCOPE}/wam`,
    version,
    description: "World of Warcraft addon manager",
    license: "MIT",
    repository,
    keywords: ["world-of-warcraft", "wow", "addons", "addon-manager", "cli"],
    bin: { wam: "bin/wam.js" },
    files: ["bin", "README.md", "LICENSE"],
    engines: { node: ">=18" },
    // Always every platform, even for a --current build: the wrapper must not depend on where it was built.
    optionalDependencies: Object.fromEntries(TARGETS.map((t) => [`${SCOPE}/wam-${platformId(t)}`, version])),
  });
  if (targets.length < TARGETS.length) {
    console.log("note: wrapper lists all platforms, but only some were built");
  }
}

/** A downloadable archive per platform for GitHub Releases (and later Homebrew/Scoop). */
async function buildArchive(t: Target, bin: string, version: string): Promise<string> {
  const out = join(DIST, "release");
  await mkdir(out, { recursive: true });
  const base = `wam-${version}-${platformId(t)}`;
  if (t.os === "win32") {
    const name = `${base}.zip`;
    const zip = zipSync({
      [exeName(t)]: new Uint8Array(await readFile(bin)),
      LICENSE: new Uint8Array(await readFile(join(ROOT, "LICENSE"))),
    });
    await writeFile(join(out, name), zip);
    return name;
  }
  // tar keeps the executable bit, which zip tools often drop on Unix.
  const stage = join(DIST, "stage", base);
  await rm(stage, { recursive: true, force: true });
  await mkdir(stage, { recursive: true });
  await copyFile(bin, join(stage, "wam"));
  await chmod(join(stage, "wam"), 0o755);
  await copyFile(join(ROOT, "LICENSE"), join(stage, "LICENSE"));
  const name = `${base}.tar.gz`;
  await run(["tar", "-czf", join(out, name), "-C", stage, "wam", "LICENSE"]);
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
  console.log(`\nbuilt ${pkg.version} for ${targets.map(platformId).join(", ")} in dist/`);
}

if (import.meta.main) await main();
