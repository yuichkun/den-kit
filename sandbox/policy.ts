// Response policies shared by the work service worker and the playable build.
export const FILES_PATH = '/__den-kit/files/';
export const REPORT_PATH = '/__den-kit/csp-report';
export interface Refusal {
  blocked: string;
  directive: string;
}
export function validOrigin(value: string) {
  try {
    const url = new URL(value);
    return ['https:', 'wss:'].includes(url.protocol) &&
      /^[a-z0-9.-]+$/.test(url.hostname) &&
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

export function workHeaders(
  origins: readonly string[],
  pageOrigin: string,
  workers: string,
  proxiedWebRTC = false,
) {
  const hosts = new Set<string>();
  for (const candidate of origins) {
    const origin = validOrigin(candidate);
    if (origin) hosts.add(new URL(origin).host);
  }
  return sandboxHeaders([pageOrigin], {
    hosts: [...hosts],
    proxiedWebRTC,
    report: REPORT_PATH,
    workers,
  });
}

function connectionAllowlist(hosts: readonly string[], proxiedWebRTC: boolean) {
  if (!hosts.length) return '(response-origin)';
  // WebSockets match HTTPS patterns. CSP still checks each redirect target.
  const patterns = hosts.map(host => `"https://${host}/*"`).join(' ');
  return `(response-origin ${patterns});redirects=allow` + (proxiedWebRTC ? ';webrtc=allow' : '');
}

export const isolationHeaders = {
  'origin-agent-cluster': '?1',
  'cross-origin-embedder-policy': 'require-corp',
  'cross-origin-resource-policy': 'cross-origin',
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'origin',
  'x-dns-prefetch-control': 'off',
  'cache-control': 'no-store',
};

/** Shared works have no editor to grant connections or receive violation reports. */
export function sandboxHeaders(
  ancestors: string[],
  options: {
    hosts?: string[];
    proxiedWebRTC?: boolean;
    workers?: string;
    report?: string;
    player?: { scripts: string; parts: string };
  } = {},
) {
  const { player, hosts = [], proxiedWebRTC = false } = options;
  const headers: Record<string, string> = {
    'content-security-policy': [
      "default-src 'self'",
      `script-src ${player ? player.scripts + ' blob:' : "'self'"} 'wasm-unsafe-eval'`,
      'worker-src ' + (player?.scripts ?? options.workers ?? "'self' blob:"),
      [
        "connect-src 'self' blob:",
        ...hosts.flatMap(host => ['https://' + host, 'wss://' + host]),
      ].join(' '),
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
    ...isolationHeaders,
  };
  if (!player) headers['connection-allowlist'] = connectionAllowlist(hosts, proxiedWebRTC);
  return headers;
}

export function forbiddenDestination(req: Request) {
  const dest = req.destination || req.headers.get('sec-fetch-dest');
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
