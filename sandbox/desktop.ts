// Electron serves work data through the shared Fetch handler. The app adds its
// per-launch header and enforces window navigation and device permissions.
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { createServer, type Server } from 'node:net';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { serveWork, validOrigin, workHeaders } from './policy.ts';
import { nodeSandbox } from './node.ts';
export { FILES_PATH, REPORT_PATH, validOrigin } from './policy.ts';
export const SECRET_HEADER = 'x-den-kit-sandbox';
export const DEVICES = ['microphone', 'camera', 'midi'] as const;
type Device = (typeof DEVICES)[number];
const LABEL = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
export interface SandboxWork {
  /** Origins the person allowed for this work's code parts (https://api.example.com). */
  origins: string[];
  /** Devices the person allowed for them. */
  devices: Device[];
  /** The work's files: path → content hash and media type. */
  files: Record<string, { hash: string; type: string }>;
  /** The code parts as last built (path → content hash and media type), served on this work’s origin. */
  build?: Record<string, { hash: string; type: string }>;
}

function contents(value: unknown): Record<string, { hash: string; type: string }> {
  const out: Record<string, { hash: string; type: string }> = Object.create(null);
  if (!value || typeof value !== 'object') return out;
  for (const [path, entry] of Object.entries(value as Record<string, unknown>)) {
    const e = entry as { hash?: unknown; type?: unknown } | null;
    if (typeof e?.hash === 'string' && typeof e.type === 'string')
      out[path] = { hash: e.hash, type: e.type };
  }
  return out;
}

export interface SandboxOptions {
  /** The port of the server it runs on (0 until that server listens). */
  port: number;
  /** A content of the host's storage by hash. */
  content(hash: string): Uint8Array | null;
  /** A work's code part tried to reach what it may not (a CSP report). */
  refused(work: string, report: { blocked: string; directive: string }): void;
}

export class SandboxServer {
  readonly secret = randomBytes(32).toString('hex');
  private readonly works = new Map<string, SandboxWork>();
  private readonly listeners = new Set<() => void>();
  private readonly options: SandboxOptions;
  constructor(options: SandboxOptions) {
    this.options = { ...options };
  }

  /** The port it answers on, once its server listens. */
  get port() {
    return this.options.port;
  }
  set port(port: number) {
    this.options.port = port;
  }

  /** The work's origin: where its frames load from. */
  origin(work: string) {
    return `http://${work}.localhost:${this.options.port}`;
  }

  /** The open work a URL or origin belongs to, or null. */
  workOf(url: string): string | null {
    try {
      const u = new URL(url);
      const m = /^([^.]+)\.localhost$/.exec(u.hostname);
      if (u.protocol !== 'http:' || !m || Number(u.port) !== this.options.port) return null;
      return this.works.has(m[1]!) ? m[1]! : null;
    } catch {
      return null;
    }
  }

  open(work: string, settings: SandboxWork) {
    if (!LABEL.test(work)) throw new Error('A work id is a host name label.');
    this.works.set(work, {
      origins: [...new Set(settings.origins.map(validOrigin).filter((o): o is string => !!o))],
      devices: settings.devices.filter(d => (DEVICES as readonly string[]).includes(d)),
      files: contents(settings.files),
      build: contents(settings.build),
    });
    for (const l of this.listeners) l();
  }

  close(work: string) {
    if (this.works.delete(work)) for (const l of this.listeners) l();
  }

  devices(work: string): Device[] {
    return this.works.get(work)?.devices ?? [];
  }

  /** The hosts the open works may connect to (they go around the refusing proxy). */
  allowedHosts(): string[] {
    return [
      ...new Set([...this.works.values()].flatMap(w => w.origins.map(o => new URL(o).hostname))),
    ];
  }

  onChange(listener: () => void) {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  headers(work: string) {
    return workHeaders(this.works.get(work)?.origins ?? [], 'http://127.0.0.1:' + this.port);
  }
  handle(req: IncomingMessage, res: ServerResponse) {
    const hostname = req.headers.host ?? '';
    if (!hostname.endsWith('.localhost:' + this.port)) return false;
    const given = Buffer.from(String(req.headers[SECRET_HEADER] ?? ''));
    const expected = Buffer.from(this.secret);
    if (given.length !== expected.length || !timingSafeEqual(given, expected)) {
      res.writeHead(403).end();
      return true;
    }
    const id = hostname.split('.')[0]!;
    const work = hostname === new URL(this.origin(id)).host ? this.works.get(id) : null;
    nodeSandbox(
      request =>
        serveWork(
          request,
          work
            ? {
                origins: work.origins,
                file: (path, asset) => {
                  const record = (asset ? work.files : work.build)?.[path];
                  const bytes = record ? this.options.content(record.hash) : null;
                  return record && bytes ? { type: record.type, bytes } : null;
                },
                refused: report => this.options.refused(id, report),
              }
            : null,
          'http://127.0.0.1:' + this.port,
        ),
      req,
      res,
    );
    return true;
  }
}

export async function refusingPort(): Promise<{ port: number; server: Server }> {
  const server = createServer(socket => socket.destroy());
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  return { port: (server.address() as { port: number }).port, server };
}

/** The proxy rules: den-kit's own hosts and the open works' allowed hosts connect directly, nothing else. */
export function proxyConfig(refusePort: number, direct: readonly string[]) {
  return {
    proxyRules: `http=127.0.0.1:${refusePort};https=127.0.0.1:${refusePort}`,
    proxyBypassRules: [...direct].join(','),
  };
}

/**
 * Whether a frame may go to `url`: a code part's frame only within its own work's origin; den-kit's own frames
 * to an open work, about:blank, den-kit's own origin or den-kit's own services.
 */
export function mayNavigate(
  sandbox: SandboxServer,
  from: { url: string; origin: string },
  url: string,
  own: { origin: string; hosts: readonly string[] },
): boolean {
  const current = sandbox.workOf(from.origin) ?? sandbox.workOf(from.url);
  let target: URL;
  try {
    target = new URL(url);
  } catch {
    return false;
  }
  if (current) return target.origin === sandbox.origin(current);
  if (url === 'about:blank' || url === 'about:srcdoc') return true;
  if (sandbox.workOf(url)) return true;
  if (target.origin === own.origin) return true;
  return (
    target.protocol === 'https:' &&
    own.hosts.some(h =>
      h.startsWith('*.') ? target.hostname.endsWith(h.slice(1)) : target.hostname === h,
    )
  );
}
