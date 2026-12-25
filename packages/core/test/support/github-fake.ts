import { createHash } from "node:crypto";
import { strToU8, zipSync } from "fflate";


export interface FakeAsset {
  name: string;
  bytes: Uint8Array;
  /** Override the advertised digest (null = none, as on old assets). */
  digest?: string | null;
}
export interface FakeRelease {
  tag: string;
  prerelease?: boolean;
  draft?: boolean;
  assets: FakeAsset[];
}

function sha256(b: Uint8Array): string {
  return createHash("sha256").update(b).digest("hex");
}

export function releaseJson(entries: Array<{ filename: string; flavors: string[]; nolib?: boolean; version?: string }>) {
  return {
    name: "release.json",
    bytes: strToU8(
      JSON.stringify({
        releases: entries.map((e) => ({
          name: "Addon",
          version: e.version,
          filename: e.filename,
          nolib: e.nolib ?? false,
          metadata: e.flavors.map((flavor) => ({ flavor, interface: 1 })),
        })),
      }),
    ),
  };
}

export function fakeGitHub(repos: Record<string, FakeRelease[]>) {
  const requests: Array<{ url: string; headers: Headers }> = [];
  const byId = new Map<string, FakeAsset>();
  let nextId = 1;
  const api: Record<string, unknown[]> = {};
  /** Replace a repo's releases, as if the author published a new one. */
  function publish(repo: string, releases: FakeRelease[]) {
    api[repo] = releases.map((r) => ({
      tag_name: r.tag,
      html_url: `https://github.com/${repo}/releases/tag/${r.tag}`,
      draft: r.draft ?? false,
      prerelease: r.prerelease ?? false,
      assets: r.assets.map((a) => {
        const id = String(nextId++);
        byId.set(id, a);
        return {
          name: a.name,
          url: `https://api.github.com/repos/${repo}/releases/assets/${id}`,
          size: a.bytes.byteLength,
          digest: a.digest === undefined ? `sha256:${sha256(a.bytes)}` : a.digest,
        };
      }),
    }));
  }
  for (const [repo, releases] of Object.entries(repos)) publish(repo, releases);

  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    requests.push({ url, headers: new Headers(init?.headers) });
    let m = /^https:\/\/api\.github\.com\/repos\/([^/]+\/[^/]+)\/releases\?/.exec(url);
    if (m) {
      const list = api[m[1]!];
      if (!list) return new Response("{}", { status: 404 });
      const body = JSON.stringify(list);
      const etag = `W/"${createHash("sha256").update(body).digest("hex").slice(0, 16)}"`;
      if (new Headers(init?.headers).get("if-none-match") === etag) return new Response(null, { status: 304, headers: { etag } });
      return new Response(body, { headers: { "content-type": "application/json", etag, "cache-control": "public, max-age=60" } });
    }
    m = /\/releases\/assets\/(\d+)$/.exec(url);
    if (m) return new Response(null, { status: 302, headers: { location: `https://objects.example/${m[1]}` } });
    m = /^https:\/\/objects\.example\/(\d+)$/.exec(url);
    if (m) {
      const asset = byId.get(m[1]!);
      return asset ? new Response(asset.bytes) : new Response("", { status: 404 });
    }
    return new Response("unexpected", { status: 500 });
  }) as typeof fetch;

  return { fetch: fetchImpl, requests, publish };
}

export function addonZip(folders: Record<string, string>): Uint8Array {
  const files: Record<string, Uint8Array> = {};
  for (const [folder, version] of Object.entries(folders)) {
    files[`${folder}/${folder}.toc`] = strToU8(`## Interface: 120107\n## Version: ${version}\n${folder}.lua\n`);
    files[`${folder}/${folder}.lua`] = strToU8(`-- ${version}`);
  }
  return zipSync(files);
}

