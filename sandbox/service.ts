// Each page controls a leased work origin. Build files live in memory; the host
// supplies separate storage for binary assets, which are streamed on demand.
import { HASH, WORK_LIMITS } from '../src/work/files.ts';
import { assetStream, type AssetStorage, type StoredAsset } from './asset-storage.ts';
import {
  CONTROL_PATH,
  limitedBytes,
  serveWork,
  validOrigin,
  type Refusal,
  type SandboxFile,
} from './policy.ts';
const MAX_WORKS = 64,
  BUILD_FILES = 1024,
  BUILD_BYTES = 32 * 1024 * 1024,
  TOTAL_BUILD_BYTES = 128 * 1024 * 1024;
// Keep enough disk for the old and new manifests of one full work during an update.
const TOTAL_ASSET_BYTES = 2 * WORK_LIMITS.workBytes;
export const LEASE_MS = 15 * 60 * 1000;
export interface Address {
  pageOrigin: string;
  workOrigin(label: string): string;
}
type AssetRef = { hash: string; type: string; bytes: number };
type Entry = {
  secret: string;
  origins: string[];
  build: Map<string, SandboxFile>;
  files: Map<string, AssetRef>;
  retained: Map<string, { asset: StoredAsset; size: number }>;
  needed: Map<string, number>;
  bytes: number;
  until: number;
  timer?: ReturnType<typeof setTimeout>;
  reports: Refusal[];
};
const empty = (status: number) =>
  new Response(null, { status, headers: { 'cache-control': 'no-store' } });
function entries(table: unknown, max: number) {
  if (!table || typeof table !== 'object' || Array.isArray(table)) throw Error('Expected files.');
  const result = Object.entries(table);
  if (result.length > max) throw new RangeError();
  for (const [path, f] of result) {
    if (
      !path ||
      path.length > 512 ||
      path.split('/').some(p => !p || p === '.' || p === '..') ||
      typeof f?.type !== 'string' ||
      !/^[-\w.+]+\/[-\w.+]+$/.test(f.type)
    )
      throw Error('Invalid file.');
  }
  return result;
}
function assetManifest(table: unknown) {
  const files = new Map<string, AssetRef>(),
    hashes = new Map<string, number>();
  let size = 0;
  for (const [path, f] of entries(table, WORK_LIMITS.files)) {
    if (
      typeof f.hash !== 'string' ||
      !HASH.test(f.hash) ||
      !Number.isSafeInteger(f.bytes) ||
      f.bytes < 0
    )
      throw Error('Invalid asset.');
    if (f.bytes > WORK_LIMITS.fileBytes) throw new RangeError();
    if (hashes.has(f.hash) && hashes.get(f.hash) !== f.bytes)
      throw Error('Conflicting asset sizes.');
    if (!hashes.has(f.hash)) size += f.bytes;
    if (size > WORK_LIMITS.workBytes) throw new RangeError();
    files.set(path, { hash: f.hash, type: f.type, bytes: f.bytes });
    hashes.set(f.hash, f.bytes);
  }
  return { files, hashes };
}
export function sandboxService(address: Address, storage: AssetStorage, now = Date.now) {
  const works = new Map<string, Entry>();
  let uploads = 0,
    assetBytes = 0;
  async function prune(entry: Entry) {
    const keep = new Set([
      ...entry.needed.keys(),
      ...Array.from(entry.files.values(), f => f.hash),
    ]);
    const removed: Promise<void>[] = [];
    for (const [hash, item] of entry.retained)
      if (!keep.has(hash)) {
        entry.retained.delete(hash);
        removed.push(
          item.asset.remove().then(() => {
            assetBytes -= item.size;
          }),
        );
      }
    await Promise.all(removed);
  }
  function close(label: string, entry: Entry) {
    clearTimeout(entry.timer);
    works.delete(label);
    entry.needed.clear();
    entry.files.clear();
    return prune(entry);
  }
  // An idle editor may disappear without sending close. Keep the original timer
  // on renewal and let it check the current deadline when it wakes.
  function scheduleExpiry(label: string, entry: Entry) {
    entry.timer = setTimeout(
      () => {
        entry.timer = undefined;
        if (works.get(label) !== entry) return;
        if (now() < entry.until) scheduleExpiry(label, entry);
        else
          void close(label, entry).catch(() =>
            console.warn('Could not remove expired project assets.'),
          );
      },
      Math.max(0, entry.until - now()),
    );
    entry.timer.unref?.();
  }
  const dispose = async () => {
    await Promise.all(Array.from(works, ([label, entry]) => close(label, entry)));
  };
  const handle = async (req: Request): Promise<Response> => {
    for (const [key, entry] of works) if (entry.until <= now()) await close(key, entry);
    const url = new URL(req.url);
    if (url.origin !== address.pageOrigin) {
      const label = url.hostname.split('.')[0]!;
      const entry = url.origin === address.workOrigin(label) ? works.get(label) : null;
      return serveWork(
        req,
        entry
          ? {
              origins: entry.origins,
              file(path, asset) {
                if (!asset) return entry.build.get(path) ?? null;
                const f = entry.files.get(path),
                  item = f && entry.retained.get(f.hash);
                return item && f
                  ? { type: f.type, size: item.size, body: () => item.asset.body() }
                  : null;
              },
              refused: report => {
                entry.reports.push(report);
                if (entry.reports.length > 20) entry.reports.shift();
              },
            }
          : null,
        address.pageOrigin,
      );
    }
    if (
      url.pathname !== CONTROL_PATH ||
      req.method !== 'POST' ||
      req.headers.get('origin') !== address.pageOrigin
    )
      return empty(403);
    const label = req.headers.get('x-work-label') ?? '',
      secret = req.headers.get('x-work-secret') ?? '';
    if (!/^[a-f0-9]{32}$/.test(label) || !/^[a-f0-9]{64}$/.test(secret)) return empty(403);
    let entry = works.get(label);
    if (entry && entry.secret !== secret) return empty(403);
    const op = req.headers.get('x-work-operation');
    if (
      req.headers.get('content-type') !==
      (op === 'asset' ? 'application/octet-stream' : 'application/json')
    )
      return empty(403);
    if (op === 'close') {
      if (entry) await close(label, entry);
      return empty(204);
    }
    if (op === 'reports') {
      if (!entry) return empty(404);
      entry.until = now() + LEASE_MS;
      return Response.json(entry.reports.splice(0), { headers: { 'cache-control': 'no-store' } });
    }
    if (op !== 'open' && op !== 'asset') return empty(400);
    if (uploads >= 2 || (!entry && works.size >= MAX_WORKS)) return empty(429);
    uploads++;
    try {
      if (op === 'asset') {
        const hash = req.headers.get('x-work-asset') ?? '',
          size = entry?.needed.get(hash);
        if (!entry || size === undefined || !req.body) return empty(404);
        if (entry.retained.has(hash)) return empty(204);
        if (
          assetBytes + size > TOTAL_ASSET_BYTES ||
          Number(req.headers.get('content-length')) > size
        )
          return empty(413);
        assetBytes += size;
        let kept = false;
        try {
          const item = await storage.put(assetStream(req.body, size, AbortSignal.timeout(120_000)));
          if (works.get(label) !== entry || entry.needed.get(hash) !== size) {
            await item.remove();
            return empty(409);
          }
          if (entry.retained.has(hash)) await item.remove();
          else {
            entry.retained.set(hash, { asset: item, size });
            kept = true;
          }
          return empty(204);
        } finally {
          if (!kept) assetBytes -= size;
        }
      }
      const maxControl = BUILD_BYTES * 1.4;
      if (Number(req.headers.get('content-length')) > maxControl) return empty(413);
      const input = JSON.parse(new TextDecoder().decode(await limitedBytes(req.body, maxControl)));
      if (
        !Array.isArray(input.origins) ||
        input.origins.length > 64 ||
        !input.origins.every((o: unknown) => typeof o === 'string' && !!validOrigin(o))
      )
        return empty(400);
      const { files, hashes } = assetManifest(input.files);
      const build = new Map<string, SandboxFile>();
      let bytes = 0;
      for (const [path, f] of entries(input.build, BUILD_FILES)) {
        if (typeof f.data !== 'string') return empty(400);
        const decoded = atob(f.data);
        const contents = new Uint8Array(decoded.length);
        for (let i = 0; i < decoded.length; i++) contents[i] = decoded.charCodeAt(i);
        bytes += contents.length;
        if (bytes > BUILD_BYTES) return empty(413);
        build.set(path, { type: f.type, bytes: contents });
      }
      entry = works.get(label);
      if (entry && entry.secret !== secret) return empty(403);
      if (!entry) {
        if (works.size >= MAX_WORKS) return empty(429);
        entry = {
          secret,
          files: new Map(),
          origins: [],
          build: new Map(),
          bytes: 0,
          until: now() + LEASE_MS,
          reports: [],
          retained: new Map(),
          needed: new Map(),
        };
        works.set(label, entry);
        scheduleExpiry(label, entry);
      }
      for (const [hash, size] of hashes)
        if (entry.retained.has(hash) && entry.retained.get(hash)!.size !== size) return empty(400);
      const retained = entry.retained;
      const missing = Array.from(hashes.keys()).filter(hash => !retained.has(hash));
      entry.until = now() + LEASE_MS;
      if (missing.length) {
        entry.needed = hashes;
        await prune(entry);
        return Response.json(
          { missing },
          { status: 202, headers: { 'cache-control': 'no-store' } },
        );
      }
      if (
        Array.from(works.values()).reduce((total, w) => total + w.bytes, bytes - entry.bytes) >
        TOTAL_BUILD_BYTES
      )
        return empty(413);
      Object.assign(entry, { origins: input.origins, build, files, bytes, needed: new Map() });
      await prune(entry);
      return empty(204);
    } catch (error) {
      return empty(error instanceof RangeError ? 413 : 400);
    } finally {
      uploads--;
    }
  };
  return Object.assign(handle, { dispose });
}
