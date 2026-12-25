import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join, posix, win32 } from "node:path";

/** Per-user cache folder: `~/Library/Caches/addonvalet`, `%LOCALAPPDATA%\addonvalet\Cache` or `$XDG_CACHE_HOME/addonvalet`. */
export function defaultCacheDir(
  platform: NodeJS.Platform = process.platform,
  env: NodeJS.ProcessEnv = process.env,
  home: string = homedir(),
): string {
  // The platform's own separator, not the host's, so any platform's folder can be computed (and tested) anywhere.
  if (platform === "win32") {
    return win32.join(env.LOCALAPPDATA || win32.join(home, "AppData", "Local"), "addonvalet", "Cache");
  }
  if (platform === "darwin") return posix.join(home, "Library", "Caches", "addonvalet");
  return posix.join(env.XDG_CACHE_HOME || posix.join(home, ".cache"), "addonvalet");
}

export const CACHE_HIT = {
  /** Downloaded during this call. */
  NETWORK: "network",
  /** Read from disk, still within its max-age. */
  FRESH: "fresh",
  /** Read from disk past its max-age, because the download failed. */
  STALE: "stale",
  /** Past its max-age, but the server confirmed it unchanged (HTTP 304). */
  REVALIDATED: "revalidated",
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

export interface GetInit {
  fetch: typeof fetch;
  headers?: Record<string, string>;
  /** Override the cache-wide limit for this call; 0 means never fall back to a stale copy. */
  staleIfErrorMs?: number;
  /**
   * Called with any response that is neither 2xx nor 304; should throw a
   * meaningful error. Default: throw `HTTP <status>`.
   */
  onError?: (res: Response) => Promise<never> | never;
}

export interface JsonCache {
  /**
   * GET `url` as JSON through the copy stored under `key` (e.g. `wowinterface/filelist`).
   * Past max-age, a copy with an ETag or Last-Modified is revalidated with a conditional request.
   */
  get<T>(key: string, url: string, init: GetInit): Promise<Cached<T>>;
  /**
   * For content that never changes once published (e.g. a GitHub asset by ID):
   * return the stored copy, or call `load` once and store its result.
   */
  immutable<T>(key: string, load: () => Promise<T>): Promise<T>;
}

interface Meta {
  url: string;
  fetchedAt: number;
  maxAgeMs: number;
  etag?: string;
  lastModified?: string;
}

const HOUR = 60 * 60 * 1000;
const KEY = /^[a-z0-9][a-z0-9._-]*(\/[a-z0-9][a-z0-9._-]*)*$/;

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

  function paths(key: string): { bodyPath: string; metaPath: string } {
    if (!KEY.test(key)) throw new Error(`invalid cache key: ${key}`);
    return { bodyPath: join(options.dir, `${key}.json`), metaPath: join(options.dir, `${key}.meta.json`) };
  }

  /** Best effort: a cache that can't be written shouldn't fail the command. */
  async function store(bodyPath: string, metaPath: string | undefined, body: string | undefined, meta?: Meta) {
    try {
      await mkdir(dirname(bodyPath), { recursive: true });
      if (body !== undefined) await writeAtomic(bodyPath, body);
      if (metaPath && meta) await writeAtomic(metaPath, JSON.stringify(meta));
    } catch {
      // ignore
    }
  }

  function metaFrom(url: string, res: Response, fetchedAt: number): Meta {
    return {
      url,
      fetchedAt,
      maxAgeMs: maxAgeFromCacheControl(res.headers.get("cache-control")) ?? defaultMaxAgeMs,
      etag: res.headers.get("etag") ?? undefined,
      lastModified: res.headers.get("last-modified") ?? undefined,
    };
  }

  return {
    async get<T>(key: string, url: string, init: GetInit) {
      const { bodyPath, metaPath } = paths(key);
      const copy = await readCopy<T>(bodyPath, metaPath, url);
      if (copy && !options.refresh && now() - copy.meta.fetchedAt < copy.meta.maxAgeMs) {
        return { value: copy.value, hit: CACHE_HIT.FRESH, fetchedAt: copy.meta.fetchedAt };
      }

      const headers: Record<string, string> = { ...init.headers };
      if (copy?.meta.etag) headers["If-None-Match"] = copy.meta.etag;
      else if (copy?.meta.lastModified) headers["If-Modified-Since"] = copy.meta.lastModified;

      let res: Response;
      try {
        res = await init.fetch(url, { headers });
      } catch (err) {
        const limit = init.staleIfErrorMs ?? staleIfErrorMs;
        if (copy && now() - copy.meta.fetchedAt < limit) {
          return { value: copy.value, hit: CACHE_HIT.STALE, fetchedAt: copy.meta.fetchedAt };
        }
        throw err;
      }

      if (res.status === 304 && copy) {
        const fetchedAt = now();
        // A 304 may omit headers; keep what the copy already had.
        const maxAgeMs = maxAgeFromCacheControl(res.headers.get("cache-control")) ?? copy.meta.maxAgeMs;
        await store(bodyPath, metaPath, undefined, {
          url,
          fetchedAt,
          maxAgeMs,
          etag: res.headers.get("etag") ?? copy.meta.etag,
          lastModified: res.headers.get("last-modified") ?? copy.meta.lastModified,
        });
        return { value: copy.value, hit: CACHE_HIT.REVALIDATED, fetchedAt };
      }

      if (!res.ok) {
        const limit = init.staleIfErrorMs ?? staleIfErrorMs;
        if (copy && now() - copy.meta.fetchedAt < limit) {
          return { value: copy.value, hit: CACHE_HIT.STALE, fetchedAt: copy.meta.fetchedAt };
        }
        if (init.onError) await init.onError(res);
        throw new Error(`HTTP ${res.status} for ${url}`);
      }

      const text = await res.text();
      const value = JSON.parse(text) as T;
      const fetchedAt = now();
      await store(bodyPath, metaPath, text, metaFrom(url, res, fetchedAt));
      return { value, hit: CACHE_HIT.NETWORK, fetchedAt };
    },

    async immutable<T>(key: string, load: () => Promise<T>): Promise<T> {
      const { bodyPath } = paths(key);
      try {
        return JSON.parse(await readFile(bodyPath, "utf8")) as T;
      } catch {
        // missing or corrupt: load it
      }
      const value = await load();
      await store(bodyPath, undefined, JSON.stringify(value));
      return value;
    },
  };
}
