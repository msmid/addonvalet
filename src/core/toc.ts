import { readdir } from "node:fs/promises";
import { join } from "node:path";
import { type Flavor, tocSuffixes } from "./flavor.ts";

export interface Toc {
  /** `## Key: Value` directives. Keys keep their original case; look up with `tocField`. */
  fields: Record<string, string>;
  /** Interface versions from `## Interface`, which may be a comma-separated list. */
  interfaces: number[];
  /** File lines in load order, exactly as written (may include `[Family]`-style variables). */
  files: string[];
}

export function parseToc(text: string): Toc {
  const fields: Record<string, string> = {};
  const files: string[] = [];
  for (const raw of text.replace(/^﻿/, "").split(/\r?\n/)) {
    const line = raw.trim();
    if (line === "") continue;
    if (line.startsWith("##")) {
      const m = /^##\s*([^:]+?)\s*:\s*(.*)$/.exec(line);
      if (m) fields[m[1]!] = m[2]!.trim();
      continue;
    }
    if (line.startsWith("#")) continue;
    files.push(line);
  }
  const iface = tocField({ fields, interfaces: [], files }, "Interface");
  const interfaces = (iface ?? "")
    .split(",")
    .map((s) => Number.parseInt(s.trim(), 10))
    .filter((n) => Number.isFinite(n));
  return { fields, interfaces, files };
}

/** Case-insensitive field lookup; the client treats directive names case-insensitively. */
export function tocField(toc: Toc, name: string): string | undefined {
  const want = name.toLowerCase();
  for (const [k, v] of Object.entries(toc.fields)) {
    if (k.toLowerCase() === want) return v;
  }
  return undefined;
}

/** Source IDs an author may have embedded in the TOC; the cheapest way to adopt. */
export function tocSourceIds(toc: Toc): {
  curseforge?: string;
  wowinterface?: string;
  wago?: string;
} {
  return {
    curseforge: tocField(toc, "X-Curse-Project-ID"),
    wowinterface: tocField(toc, "X-WoWI-ID"),
    wago: tocField(toc, "X-Wago-ID"),
  };
}

/**
 * Pick the TOC file name the client would load for `flavor` from the files in
 * an addon folder, or undefined if the folder has none (and so isn't loaded).
 */
export function selectTocFile(
  folderName: string,
  fileNames: readonly string[],
  flavor: Flavor,
): string | undefined {
  const byLower = new Map(fileNames.map((f) => [f.toLowerCase(), f]));
  const base = folderName.toLowerCase();
  for (const suffix of tocSuffixes(flavor)) {
    for (const sep of ["_", "-"]) {
      const hit = byLower.get(`${base}${sep}${suffix.toLowerCase()}.toc`);
      if (hit) return hit;
    }
  }
  return byLower.get(`${base}.toc`);
}

/** Read and parse the TOC the client would load from an addon folder on disk. */
export async function readFolderToc(
  folderPath: string,
  folderName: string,
  flavor: Flavor,
): Promise<{ file: string; toc: Toc } | undefined> {
  const names = await readdir(folderPath);
  const file = selectTocFile(folderName, names, flavor);
  if (!file) return undefined;
  const text = await Bun.file(join(folderPath, file)).text();
  return { file, toc: parseToc(text) };
}
