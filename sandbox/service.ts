// Per-page control of work origins. A label and its capability belong to one
// browser page. The service can be constructed with a clock for contract tests.
import {
  CONTROL_PATH,
  limitedBytes,
  serveWork,
  validOrigin,
  type Refusal,
  type SandboxFile,
} from './policy.ts';
const MAX_WORKS = 64,
  MAX_FILES = 1024,
  MAX_BYTES = 32 * 1024 * 1024,
  TOTAL_BYTES = 128 * 1024 * 1024;
export const LEASE_MS = 15 * 60 * 1000;
export interface Address {
  pageOrigin: string;
  workOrigin(label: string): string;
}
type Entry = {
  secret: string;
  origins: string[];
  build: Map<string, SandboxFile>;
  files: Map<string, SandboxFile>;
  bytes: number;
  until: number;
  reports: Refusal[];
};
export function sandboxService(address: Address, now = Date.now) {
  const works = new Map<string, Entry>();
  let uploads = 0;
  const empty = (status: number) =>
    new Response(null, { status, headers: { 'cache-control': 'no-store' } });
  function sweep() {
    for (const [key, entry] of works) if (entry.until <= now()) works.delete(key);
  }
  return async (req: Request): Promise<Response> => {
    sweep();
    const url = new URL(req.url);
    if (url.origin !== address.pageOrigin) {
      const label = url.hostname.split('.')[0]!;
      const entry = url.origin === address.workOrigin(label) ? works.get(label) : null;
      return serveWork(
        req,
        entry
          ? {
              origins: entry.origins,
              file: (path, asset) => (asset ? entry.files : entry.build).get(path) ?? null,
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
      req.headers.get('origin') !== address.pageOrigin ||
      req.headers.get('content-type') !== 'application/json'
    )
      return empty(403);
    const label = req.headers.get('x-work-label') ?? '',
      secret = req.headers.get('x-work-secret') ?? '';
    if (!/^[a-f0-9]{32}$/.test(label) || !/^[a-f0-9]{64}$/.test(secret)) return empty(403);
    const entry = works.get(label);
    if (entry && entry.secret !== secret) return empty(403);
    const op = req.headers.get('x-work-operation');
    if (op === 'close') {
      works.delete(label);
      return empty(204);
    }
    if (op === 'reports') {
      if (!entry) return empty(404);
      entry.until = now() + LEASE_MS;
      return Response.json(entry.reports.splice(0), { headers: { 'cache-control': 'no-store' } });
    }
    if (op !== 'open') return empty(400);
    if (!entry && works.size >= MAX_WORKS) return empty(429);
    if (Number(req.headers.get('content-length')) > MAX_BYTES * 1.4) return empty(413);
    if (uploads >= 2) return empty(429);
    uploads++;
    try {
      const input = JSON.parse(
        new TextDecoder().decode(await limitedBytes(req.body, MAX_BYTES * 1.4)),
      );
      if (
        !Array.isArray(input.origins) ||
        input.origins.length > 64 ||
        !input.origins.every((o: unknown) => typeof o === 'string' && !!validOrigin(o))
      )
        return empty(400);
      let bytes = 0,
        count = 0;
      function files(table: unknown) {
        if (!table || typeof table !== 'object' || Array.isArray(table))
          throw Error('Expected files.');
        const result = new Map<string, SandboxFile>();
        for (const [path, raw] of Object.entries(table)) {
          const f = raw as { type: string; data: string };
          if (++count > MAX_FILES || path.length > 512) throw new RangeError();
          if (
            !path ||
            path.split('/').some(p => !p || p === '.' || p === '..') ||
            typeof f?.data !== 'string' ||
            typeof f.type !== 'string' ||
            !/^[-\w.+]+\/[-\w.+]+$/.test(f.type)
          )
            throw Error('Invalid file.');
          const contents = Uint8Array.from(atob(f.data), c => c.charCodeAt(0));
          bytes += contents.length;
          if (bytes > MAX_BYTES) throw new RangeError();
          result.set(path, { type: f.type, bytes: contents });
        }
        return result;
      }
      const build = files(input.build),
        assets = files(input.files);
      // Recheck after the asynchronous body read before replacing any entry.
      const current = works.get(label);
      if (current && current.secret !== secret) return empty(403);
      if (!current && works.size >= MAX_WORKS) return empty(429);
      if (
        Array.from(works.values()).reduce((n, w) => n + w.bytes, bytes - (current?.bytes ?? 0)) >
        TOTAL_BYTES
      )
        return empty(413);
      works.set(label, {
        secret,
        origins: input.origins,
        build,
        files: assets,
        bytes,
        until: now() + LEASE_MS,
        reports: current?.reports ?? [],
      });
      return empty(204);
    } catch (error) {
      return empty(error instanceof RangeError ? 413 : 400);
    } finally {
      uploads--;
    }
  };
}
