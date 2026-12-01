import { createHash } from "node:crypto";

const REPO = "nflverse/nflverse-data";
const UA = "PropLensAI-sync (+nflverse CC BY 4.0 consumer)";

export type AssetMeta = { name: string; size: number; digest: string | null; updatedAt: Date; url: string };
export type ReleaseIndex = Map<string, AssetMeta>;

function headers(): Record<string, string> {
  const h: Record<string, string> = { "User-Agent": UA, Accept: "application/vnd.github+json" };
  if (process.env.GITHUB_TOKEN) h.Authorization = `Bearer ${process.env.GITHUB_TOKEN}`;
  return h;
}

async function fetchWithRetry(url: string, init: RequestInit, tries = 3): Promise<Response> {
  let last: unknown;
  for (let i = 0; i < tries; i++) {
    try {
      const res = await fetch(url, { ...init, signal: AbortSignal.timeout(120_000) });
      if (res.status >= 500 || res.status === 429) throw new Error(`HTTP ${res.status}`);
      return res;
    } catch (err) {
      last = err;
      await new Promise((r) => setTimeout(r, 750 * (i + 1)));
    }
  }
  throw new Error(`Request failed after ${tries} attempts: ${url} (${last instanceof Error ? last.message : String(last)})`);
}

/** One metadata call per release tag; avoids downloading anything to learn whether it changed. */
export async function listRelease(tag: string): Promise<ReleaseIndex> {
  const res = await fetchWithRetry(`https://api.github.com/repos/${REPO}/releases/tags/${tag}`, { headers: headers() });
  if (!res.ok) throw new Error(`GitHub release "${tag}" unavailable (HTTP ${res.status})`);
  const body = (await res.json()) as { assets: { name: string; size: number; digest?: string | null; updated_at: string; browser_download_url: string }[] };
  const idx: ReleaseIndex = new Map();
  for (const a of body.assets) idx.set(a.name, { name: a.name, size: a.size, digest: a.digest ?? null, updatedAt: new Date(a.updated_at), url: a.browser_download_url });
  return idx;
}

export async function download(url: string): Promise<{ buf: Buffer; sha256: string }> {
  const res = await fetchWithRetry(url, { headers: { "User-Agent": UA }, redirect: "follow" });
  if (!res.ok) throw new Error(`Download failed (HTTP ${res.status}): ${url}`);
  const buf = Buffer.from(await res.arrayBuffer());
  if (!buf.length) throw new Error(`Empty download: ${url}`);
  return { buf, sha256: createHash("sha256").update(buf).digest("hex") };
}
