import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

/** Per-user cache folder: `~/Library/Caches/wpm`, `%LOCALAPPDATA%\wpm\Cache` or `$XDG_CACHE_HOME/wpm`. */
export function defaultCacheDir(
  platform: NodeJS.Platform = process.platform,
  env: NodeJS.ProcessEnv = process.env,
  home: string = homedir(),
): string {
  if (platform === "darwin") return join(home, "Library", "Caches", "wpm");
  if (platform === "win32") return join(env.LOCALAPPDATA || join(home, "AppData", "Local"), "wpm", "Cache");
  return join(env.XDG_CACHE_HOME || join(home, ".cache"), "wpm");
}

export const CACHE_HIT = {
  /** Downloaded during this call. */
  NETWORK: "network",
  /** Read from disk, still within its max-age. */
  FRESH: "fresh",
  /** Read from disk past its max-age, because the download failed. */
  STALE: "stale",
} as const;

export type CacheHit = (typeof CACHE_HIT)[keyof typeof CACHE_HIT];

export interface Cached<T> {
  value: T;
  hit: CacheHit;
  /** When the value was downloaded, ms since epoch. */
  fetchedAt: number;
}

export interface JsonCacheOptions {
  dir: string;
  /** Ignore fresh copies and download again (a stale copy is still used if the download fails). */
  refresh?: boolean;
  now?: () => number;
  /** Used when the response has no `Cache-Control: max-age`. */
  defaultMaxAgeMs?: number;
  /** How old a copy may be and still stand in for a failed download. */
  staleIfErrorMs?: number;
}

export interface JsonCache {
  /** GET `url` as JSON through the cache stored under `key` (e.g. `wowinterface/filelist`). */
  get<T>(key: string, url: string, init: { fetch: typeof fetch; headers?: Record<string, string> }): Promise<Cached<T>>;
}

interface Meta {
  url: string;
  fetchedAt: number;
  maxAgeMs: number;
}

const HOUR = 60 * 60 * 1000;
const KEY = /^[a-z0-9][a-z0-9_-]*(\/[a-z0-9][a-z0-9_-]*)*$/;

/** `max-age` in ms from a Cache-Control header, or undefined. `no-store`/`no-cache` count as 0. */
export function maxAgeFromCacheControl(header: string | null): number | undefined {
  if (!header) return undefined;
  if (/\bno-(store|cache)\b/i.test(header)) return 0;
  const m = /\bmax-age=(\d+)/i.exec(header);
  return m ? Number(m[1]) * 1000 : undefined;
}

async function writeAtomic(path: string, data: string): Promise<void> {
  const tmp = `${path}.${randomUUID()}.tmp`;
  await writeFile(tmp, data);
  await rename(tmp, path);
}

/**
 * A small on-disk cache for JSON responses. A copy is used while younger than
 * the response's `max-age`; after that it's downloaded again. If that download
 * fails, a copy younger than `staleIfErrorMs` is used instead and marked stale.
 * Files are written via rename, so a crash never leaves a half-written copy.
 */
export function createJsonCache(options: JsonCacheOptions): JsonCache {
  const now = options.now ?? Date.now;
  const defaultMaxAgeMs = options.defaultMaxAgeMs ?? HOUR;
  const staleIfErrorMs = options.staleIfErrorMs ?? 7 * 24 * HOUR;

  async function readCopy<T>(bodyPath: string, metaPath: string, url: string): Promise<{ value: T; meta: Meta } | undefined> {
    let meta: Meta;
    let body: string;
    try {
      [meta, body] = await Promise.all([
        readFile(metaPath, "utf8").then((t) => JSON.parse(t) as Meta),
        readFile(bodyPath, "utf8"),
      ]);
    } catch {
      return undefined; // missing or unreadable
    }
    if (meta.url !== url || typeof meta.fetchedAt !== "number") return undefined;
    try {
      return { value: JSON.parse(body) as T, meta };
    } catch {
      await rm(bodyPath, { force: true }); // corrupt: drop it
      return undefined;
    }
  }

  return {
    async get<T>(key: string, url: string, init: { fetch: typeof fetch; headers?: Record<string, string> }) {
      if (!KEY.test(key)) throw new Error(`invalid cache key: ${key}`);
      const bodyPath = join(options.dir, `${key}.json`);
      const metaPath = join(options.dir, `${key}.meta.json`);

      const copy = await readCopy<T>(bodyPath, metaPath, url);
      if (copy && !options.refresh && now() - copy.meta.fetchedAt < copy.meta.maxAgeMs) {
        return { value: copy.value, hit: CACHE_HIT.FRESH, fetchedAt: copy.meta.fetchedAt };
      }

      try {
        const res = await init.fetch(url, { headers: init.headers });
        if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
        const text = await res.text();
        const value = JSON.parse(text) as T;
        const fetchedAt = now();
        const meta: Meta = {
          url,
          fetchedAt,
          maxAgeMs: maxAgeFromCacheControl(res.headers.get("cache-control")) ?? defaultMaxAgeMs,
        };
        try {
          await mkdir(dirname(bodyPath), { recursive: true });
          await writeAtomic(bodyPath, text);
          await writeAtomic(metaPath, JSON.stringify(meta));
        } catch {
          // A cache that can't be written shouldn't fail the command.
        }
        return { value, hit: CACHE_HIT.NETWORK, fetchedAt };
      } catch (err) {
        if (copy && now() - copy.meta.fetchedAt < staleIfErrorMs) {
          return { value: copy.value, hit: CACHE_HIT.STALE, fetchedAt: copy.meta.fetchedAt };
        }
        throw err;
      }
    },
  };
}
