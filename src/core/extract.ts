import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join, resolve, sep } from "node:path";
import { unzipSync } from "fflate";

export class UnsafeArchiveError extends Error {
  override name = "UnsafeArchiveError";
}

/**
 * Validate a ZIP entry name and return it as relative POSIX segments.
 * Rejects anything that could land outside the extraction root (zip-slip):
 * absolute paths, drive letters, UNC paths, `..` segments and NUL bytes.
 */
export function safeEntrySegments(entryName: string): string[] {
  if (entryName.includes("\0")) throw new UnsafeArchiveError(`NUL byte in entry name: ${JSON.stringify(entryName)}`);
  const name = entryName.replaceAll("\\", "/");
  if (name.startsWith("/") || /^[a-zA-Z]:/.test(name)) {
    throw new UnsafeArchiveError(`absolute path in archive: ${entryName}`);
  }
  const segments = name.split("/").filter((s) => s !== "" && s !== ".");
  if (segments.some((s) => s === "..")) {
    throw new UnsafeArchiveError(`parent-directory segment in archive: ${entryName}`);
  }
  return segments;
}

/**
 * Extract a package ZIP into `destDir` (which should be empty) and return the
 * top-level folder names, i.e. the addon folders the package contains.
 * A package with files at its root isn't an addon package and is rejected.
 */
export async function extractPackage(zip: Uint8Array, destDir: string): Promise<string[]> {
  const entries = unzipSync(zip);
  const root = resolve(destDir);
  const topLevel = new Set<string>();
  const writes: Array<{ path: string; data: Uint8Array }> = [];

  for (const [entryName, data] of Object.entries(entries)) {
    const segments = safeEntrySegments(entryName);
    if (segments.length === 0) continue;
    const isDir = entryName.endsWith("/") || entryName.endsWith("\\");
    if (segments.length === 1 && !isDir) {
      throw new UnsafeArchiveError(`file at package root (not an addon folder): ${entryName}`);
    }
    topLevel.add(segments[0]!);
    if (isDir) continue;
    const target = resolve(root, ...segments);
    // Belt and braces: the segment check above should make this unreachable.
    if (!target.startsWith(root + sep)) throw new UnsafeArchiveError(`entry escapes root: ${entryName}`);
    writes.push({ path: target, data });
  }

  if (topLevel.size === 0) throw new UnsafeArchiveError("package contains no addon folders");

  for (const folder of topLevel) await mkdir(join(root, folder), { recursive: true });
  for (const w of writes) {
    await mkdir(dirname(w.path), { recursive: true });
    await writeFile(w.path, w.data);
  }
  return [...topLevel].sort((a, b) => a.localeCompare(b));
}
