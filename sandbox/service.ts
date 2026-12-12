// Vite keeps only code-part build output and allowed network origins in memory.
// The development page controls each work with a fresh label and a separate secret.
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
export const LEASE_MS = 15 * 60 * 1000;
export interface Address {
  pageOrigin: string;
  workOrigin(label: string): string;
}
type Entry = {
  secret: string;
  origins: string[];
  build: Map<string, SandboxFile>;
  bytes: number;
  until: number;
  timer?: ReturnType<typeof setTimeout>;
  reports: Refusal[];
};
const empty = (status: number) =>
  new Response(null, { status, headers: { 'cache-control': 'no-store' } });

function readBuild(table: unknown) {
  if (!table || typeof table !== 'object' || Array.isArray(table)) throw Error('Expected files.');
  const entries = Object.entries(table);
  if (entries.length > BUILD_FILES) throw new RangeError();
  const build = new Map<string, SandboxFile>();
  let bytes = 0;
  for (const [path, f] of entries) {
    if (
      !path ||
      path.length > 512 ||
      path.split('/').some(p => !p || p === '.' || p === '..') ||
      typeof f?.type !== 'string' ||
      !/^[-\w.+]+\/[-\w.+]+$/.test(f.type) ||
      typeof f.data !== 'string'
    )
      throw Error('Invalid file.');
    const decoded = atob(f.data);
    bytes += decoded.length;
    if (bytes > BUILD_BYTES) throw new RangeError();
    const contents = new Uint8Array(decoded.length);
    for (let i = 0; i < decoded.length; i++) contents[i] = decoded.charCodeAt(i);
    build.set(path, { type: f.type, bytes: contents });
  }
  return { build, bytes };
}

export function sandboxService(address: Address, now = Date.now) {
  const works = new Map<string, Entry>();
  let publishing = 0;
  function close(label: string, entry: Entry) {
    clearTimeout(entry.timer);
    works.delete(label);
  }
  function renew(label: string, entry: Entry) {
    clearTimeout(entry.timer);
    entry.until = now() + LEASE_MS;
    entry.timer = setTimeout(() => close(label, entry), LEASE_MS);
    entry.timer.unref?.();
  }
  const dispose = () => {
    for (const [label, entry] of works) close(label, entry);
  };
  const handle = async (req: Request): Promise<Response> => {
    for (const [key, entry] of works) if (entry.until <= now()) close(key, entry);
    const url = new URL(req.url);
    if (url.origin !== address.pageOrigin) {
      const label = url.hostname.split('.')[0]!;
      const entry = url.origin === address.workOrigin(label) ? works.get(label) : null;
      return serveWork(
        req,
        entry
          ? {
              origins: entry.origins,
              file: (path, asset) => (asset ? null : (entry.build.get(path) ?? null)),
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
      if (entry) close(label, entry);
      return empty(204);
    }
    if (op === 'reports') {
      if (!entry) return empty(404);
      renew(label, entry);
      return Response.json(entry.reports.splice(0), { headers: { 'cache-control': 'no-store' } });
    }
    if (op !== 'open') return empty(400);
    if (publishing >= 2 || (!entry && works.size >= MAX_WORKS)) return empty(429);
    publishing++;
    try {
      // Allow for base64 and file metadata in the control message.
      const maxControl = BUILD_BYTES * 1.4;
      if (Number(req.headers.get('content-length')) > maxControl) return empty(413);
      const input = JSON.parse(new TextDecoder().decode(await limitedBytes(req.body, maxControl)));
      if (
        !Array.isArray(input.origins) ||
        input.origins.length > 64 ||
        !input.origins.every((o: unknown) => typeof o === 'string' && !!validOrigin(o)) ||
        Object.keys(input).some(key => key !== 'origins' && key !== 'build')
      )
        return empty(400);
      // A concurrent request may have registered or closed this label while we read the body.
      if (entry !== works.get(label)) return empty(409);
      if (!entry && works.size >= MAX_WORKS) return empty(429);
      const { build, bytes } = readBuild(input.build);
      const total = Array.from(works.values()).reduce((sum, work) => sum + work.bytes, 0);
      if (total + bytes - (entry?.bytes ?? 0) > TOTAL_BUILD_BYTES) return empty(413);
      const next = {
        secret,
        origins: input.origins,
        build,
        bytes,
        until: 0,
        reports: entry?.reports ?? [],
      };
      if (entry) close(label, entry);
      works.set(label, next);
      renew(label, next);
      return empty(204);
    } catch (error) {
      return empty(error instanceof RangeError ? 413 : 400);
    } finally {
      publishing--;
    }
  };
  return Object.assign(handle, { dispose });
}
