// The sandbox serves only the files registered for a work. Both Node and a
// Fetch-based host call this handler and supply their own storage.
export const FILES_PATH = '/__den-kit/files/';
export const REPORT_PATH = '/__den-kit/csp-report';
export const CONTROL_PATH = '/__kit/works';
export interface Refusal {
  blocked: string;
  directive: string;
}
export interface SandboxFile {
  type: string;
  bytes: Uint8Array;
}
export interface WorkResponse {
  origins: readonly string[];
  file(path: string, asset: boolean): SandboxFile | null;
  refused(report: Refusal): void;
}

export function validOrigin(value: string) {
  try {
    const url = new URL(value);
    return ['https:', 'wss:'].includes(url.protocol) &&
      !url.username &&
      !url.password &&
      url.pathname === '/' &&
      !url.search &&
      !url.hash
      ? url.origin
      : null;
  } catch {
    return null;
  }
}

export function workHeaders(origins: readonly string[], pageOrigin: string) {
  const allowed = new Set<string>();
  for (const candidate of origins) {
    const origin = validOrigin(candidate);
    if (origin) {
      const { host } = new URL(origin);
      allowed.add('https://' + host);
      allowed.add('wss://' + host);
    }
  }
  return sandboxHeaders([pageOrigin], { connections: [...allowed], report: REPORT_PATH });
}

/** Shared works have no editor to grant connections or receive violation reports. */
export function sandboxHeaders(
  ancestors: string[],
  options: {
    connections?: string[];
    report?: string;
    player?: { scripts: string; parts: string };
  } = {},
) {
  const { player } = options;
  return {
    'content-security-policy': [
      "default-src 'self'",
      `script-src ${player ? player.scripts + ' blob:' : "'self'"} 'wasm-unsafe-eval'`,
      player ? 'worker-src ' + player.scripts : "worker-src 'self' blob:",
      ["connect-src 'self' blob:", ...(options.connections ?? [])].join(' '),
      "img-src 'self' data: blob:",
      "media-src 'self' data: blob:",
      player ? "font-src 'self' data: blob:" : "font-src 'self' data:",
      "style-src 'self' 'unsafe-inline'",
      'frame-src ' + (player?.parts ?? "'none'"),
      "form-action 'none'",
      "base-uri 'none'",
      "object-src 'none'",
      'frame-ancestors ' + ancestors.join(' '),
      ...(options.report ? ['report-uri ' + options.report] : []),
    ].join('; '),
    'origin-agent-cluster': '?1',
    'cross-origin-embedder-policy': 'require-corp',
    'cross-origin-resource-policy': 'cross-origin',
    'x-content-type-options': 'nosniff',
    'referrer-policy': 'origin',
    'x-dns-prefetch-control': 'off',
    'cache-control': 'no-store',
  };
}

export function forbiddenDestination(req: Request) {
  const dest = req.headers.get('sec-fetch-dest');
  return (
    req.headers.has('upgrade') ||
    dest === 'serviceworker' ||
    req.headers.get('service-worker') === 'script' ||
    dest === 'document' ||
    dest === 'frame' ||
    dest === 'object' ||
    dest === 'embed'
  );
}

/** Reject oversized requests before retaining their whole bodies. */
export async function limitedBytes(body: ReadableStream<Uint8Array> | null, max: number) {
  if (!body) return new Uint8Array();
  const reader = body.getReader(),
    chunks: Uint8Array[] = [];
  let size = 0;
  let expired = false;
  const timer = setTimeout(() => {
    expired = true;
    void reader.cancel().catch(() => {});
  }, 30_000);
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (expired) throw new Error('The request expired.');
      if (done) break;
      size += value.byteLength;
      if (size > max) {
        await reader.cancel();
        throw new RangeError('File is too large.');
      }
      chunks.push(value);
    }
  } finally {
    clearTimeout(timer);
    reader.releaseLock();
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.length;
  }
  return bytes;
}

export async function serveWork(
  req: Request,
  work: WorkResponse | null,
  pageOrigin: string,
): Promise<Response> {
  const url = new URL(req.url);
  const headers = workHeaders(work?.origins ?? [], pageOrigin);
  const refuse = (status: number) => new Response(null, { status, headers });
  if (!work) return refuse(404);
  const dest = req.headers.get('sec-fetch-dest');
  if (forbiddenDestination(req)) return refuse(403);
  if (url.pathname === REPORT_PATH) {
    if (
      req.method !== 'POST' ||
      req.headers.get('origin') !== url.origin ||
      !req.headers.get('content-type')?.startsWith('application/csp-report')
    )
      return refuse(403);
    try {
      const report = JSON.parse(new TextDecoder().decode(await limitedBytes(req.body, 8192)))[
        'csp-report'
      ];
      const effective = report?.['effective-directive'];
      const directive = typeof effective === 'string' ? effective : report?.['violated-directive'];
      if (typeof report?.['blocked-uri'] === 'string' && typeof directive === 'string')
        work.refused({
          blocked: report['blocked-uri'].slice(0, 512),
          directive: directive.slice(0, 128),
        });
      return refuse(204);
    } catch {
      return refuse(400);
    }
  }
  if (req.method !== 'GET' && req.method !== 'HEAD') return refuse(405);
  const asset = url.pathname.startsWith(FILES_PATH);
  let path: string;
  try {
    path = decodeURIComponent(url.pathname.slice(asset ? FILES_PATH.length : 1));
  } catch {
    return refuse(400);
  }
  if (!asset && (!path || path.endsWith('/'))) path += 'index.html';
  const file = work.file(path, asset);
  if (!file) return refuse(404);
  // A document is embedded by the editor. Work subresources come from that work.
  const from = req.headers.get('referer');
  const origin = from ? URL.parse(from)?.origin : null;
  if (dest === 'iframe' ? origin !== pageOrigin : origin !== url.origin) return refuse(403);
  const body = req.method === 'HEAD' ? null : new Uint8Array(file.bytes);
  return new Response(body, {
    headers: {
      ...headers,
      'content-type': file.type,
      'content-length': String(file.bytes.byteLength),
    },
  });
}
