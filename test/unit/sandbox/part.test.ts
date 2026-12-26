// Exercise the service worker's Fetch handler with the editor's file and origin data.
import { expect, it, vi } from 'vite-plus/test';
import {
  answerPart,
  workerPaths,
  verifyFile,
  workLabel,
  type PartFile,
} from '../../../sandbox/part.ts';
import { FILES_PATH, REPORT_PATH } from '../../../sandbox/policy.ts';
import { WORKER_PATH } from '../../../sandbox/paths.ts';

const page = 'https://editor.example';
const work = `https://${'a'.repeat(32)}.work.example`;
const asset = FILES_PATH + 'assets/kick%20drum.wav';

function fixture(
  origins = [
    'https://api.example.com',
    'http://insecure.example.com',
    'https://x.example/path',
    'https://*.example.com',
  ],
  proxiedWebRTC = false,
) {
  const build = new Map([
    ['index.html', { type: 'text/html', body: '<p>Meter</p>' }],
    ['assets/part.js', { type: 'text/javascript', body: 'console.log(1)' }],
  ]);
  const files = new Map([['assets/kick drum.wav', { type: 'audio/wav', body: 'RIFF....WAVE' }]]);
  const read = vi.fn(async (path: string, isAsset: boolean): Promise<PartFile | null> => {
    const file = (isAsset ? files : build).get(path);
    if (!file) return null;
    return {
      page,
      origins,
      proxiedWebRTC,
      workers: 'blob: ' + work + '/assets/',
      bytes: new TextEncoder().encode(file.body),
      type: file.type,
    };
  });
  const refused = vi.fn();
  function request(
    path: string,
    destination: RequestDestination | 'serviceworker' = '',
    init: RequestInit = {},
  ) {
    const req = new Request(work + path, {
      referrer: destination === 'iframe' ? page : work,
      ...init,
    });
    // Browsers set this read-only property according to the initiator.
    Object.defineProperty(req, 'destination', { value: destination });
    return answerPart(req, read, refused);
  }
  return { build, read, refused, request };
}

it('binds each worker policy to a fresh label, keeping the service worker script out of dedicated worker paths', async () => {
  const js = { type: 'text/javascript' };
  const paths = workerPaths({
    'assets/chunk.js': js,
    'assets/part.js': js,
    'timer.js': js,
    [WORKER_PATH.slice(1)]: js,
    'index.html': { type: 'text/html' },
  });
  expect(paths).toEqual(['/assets/', '/timer.js']);
  const policy = { page, origins: ['https://api.example'], paths, proxiedWebRTC: false };
  const nonce = crypto.randomUUID();
  const label = await workLabel(nonce, policy);
  expect(label).toMatch(/^[a-f0-9]{32}$/);
  const origin = 'https://' + label + '.work.example';
  const bytes = new Uint8Array([1, 2]);
  const reply = { nonce, policy, bytes, type: js.type };
  expect(await verifyFile(origin, reply)).toEqual({
    page,
    origins: policy.origins,
    proxiedWebRTC: false,
    bytes,
    type: js.type,
    workers: `blob: ${origin}/assets/ ${origin}/timer.js`,
  });
  expect(await verifyFile(origin, null)).toBeNull();
  expect(await verifyFile(origin, { ...reply, nonce: crypto.randomUUID() })).toBeNull();
  for (const change of [
    { page: 'https://another.example' },
    { origins: ['https://tracker.example'] },
    { paths: ['/'] },
    { proxiedWebRTC: true },
  ])
    expect(await verifyFile(origin, { ...reply, policy: { ...policy, ...change } })).toBeNull();
});

it('accepts the four-field label of an open browser editor without enabling proxied WebRTC', async () => {
  const policy = { page, origins: ['https://api.example'], paths: [] };
  const reply = { nonce: 'work-1', policy, bytes: new Uint8Array(), type: 'text/html' };
  const origin = 'https://0a462c84e77c419db60d76d1ac73f899.work.example';
  expect((await verifyFile(origin, reply))?.proxiedWebRTC).toBe(false);
  const proxied = { ...policy, proxiedWebRTC: true };
  const label = await workLabel(reply.nonce, proxied);
  const work = `https://${label}.work.example`;
  expect((await verifyFile(work, { ...reply, policy: proxied }))?.proxiedWebRTC).toBe(true);
  expect(await verifyFile(work, reply)).toBeNull();
});

it('keeps parts and workers on their own origin without a valid grant, even with a proxy', async () => {
  for (const proxied of [false, true]) {
    for (const origins of [[], ['http://insecure.example']]) {
      const { request } = fixture(origins, proxied);
      for (const [path, dest] of [
        ['/', 'iframe'],
        ['/assets/part.js', 'worker'],
      ] as const) {
        const { headers } = await request(path, dest);
        expect(headers.get('connection-allowlist')).toBe('(response-origin)');
        expect(headers.get('content-security-policy')).toContain("connect-src 'self' blob:;");
      }
    }
  }
});

it('uses the same grants for HTTPS and WebSocket and leaves WebRTC only to a filtering proxy', async () => {
  for (const proxied of [false, true]) {
    const { request } = fixture(
      ['wss://live.example:8443', 'https://live.example:8443', 'https://api.example'],
      proxied,
    );
    const { headers } = await request('/', 'iframe');
    expect(headers.get('connection-allowlist')).toBe(
      '(response-origin "https://live.example:8443/*" "https://api.example/*");redirects=allow' +
        (proxied ? ';webrtc=allow' : ''),
    );
    expect(headers.get('content-security-policy')).toContain(
      "connect-src 'self' blob: https://live.example:8443 wss://live.example:8443 https://api.example wss://api.example;",
    );
  }
});

it('serves the current build and assets with the approved connections and frame policy', async () => {
  const { request, build } = fixture();
  for (const [path, destination, type, body] of [
    ['/?part=meter&el=m1', 'iframe', 'text/html', '<p>Meter</p>'],
    ['/assets/part.js', 'script', 'text/javascript', 'console.log(1)'],
    [asset, 'audio', 'audio/wav', 'RIFF....WAVE'],
  ] as const) {
    const response = await request(path, destination);
    expect(response.status).toBe(200);
    expect(await response.text()).toBe(body);
    const headers = response.headers;
    expect(headers.get('content-type')).toBe(type);
    expect(headers.get('content-length')).toBe(String(body.length));
    expect(headers.get('origin-agent-cluster')).toBe('?1');
    expect(headers.get('cross-origin-embedder-policy')).toBe('require-corp');
    expect(headers.get('cross-origin-resource-policy')).toBe('cross-origin');
    expect(headers.get('x-content-type-options')).toBe('nosniff');
    expect(headers.get('x-dns-prefetch-control')).toBe('off');
    expect(headers.get('cache-control')).toBe('no-store');
    expect(headers.get('set-cookie')).toBeNull();
    expect(headers.get('access-control-allow-origin')).toBeNull();
    expect(headers.get('allow-csp-from')).toBe(page);
    expect(headers.get('connection-allowlist')).toBe(
      '(response-origin "https://api.example.com/*");redirects=allow',
    );
    const csp = headers.get('content-security-policy')!;
    expect(csp).toContain("default-src 'self'");
    expect(csp).toContain("script-src 'self' 'wasm-unsafe-eval'");
    expect(csp).not.toContain("'unsafe-eval'");
    expect(csp).toContain(
      "connect-src 'self' blob: https://api.example.com wss://api.example.com;",
    );
    expect(csp).toContain("frame-src 'none'");
    expect(csp).toContain("form-action 'none'");
    expect(csp).toContain('frame-ancestors ' + page);
    expect(csp).toContain('report-uri ' + REPORT_PATH);
    expect(csp).toContain('worker-src blob: ' + work + '/assets/');
    expect(csp).not.toContain(WORKER_PATH);
  }
  const head = await request(asset, '', { method: 'HEAD' });
  expect(head.status).toBe(200);
  expect(head.headers.get('content-length')).toBe('12');
  expect(head.body).toBeNull();
  build.clear();
  build.set('index.html', { type: 'text/html', body: '<p>Rebuilt</p>' });
  expect(await (await request('/', 'iframe')).text()).toBe('<p>Rebuilt</p>');
  for (const path of [
    '/assets/part.js',
    '/constructor',
    '/assets/kick%20drum.wav',
    FILES_PATH + 'index.html',
    FILES_PATH + 'constructor',
    '//other.example/index.html',
    '/__kit/token',
  ])
    expect((await request(path)).status, path).toBe(404);
  expect((await request('/%')).status).toBe(400);
  expect((await request('/', '', { method: 'POST' })).status).toBe(405);
});

it('allows only the editor to embed the work and only the work to read its files', async () => {
  const { request, read } = fixture();
  for (const destination of ['document', 'frame', 'object', 'embed', 'serviceworker'] as const)
    expect((await request('/assets/part.js', destination)).status).toBe(403);
  for (const path of [asset, '/assets/part.js']) {
    expect((await request(path, '', { headers: { 'service-worker': 'script' } })).status).toBe(403);
    expect((await request(path, '', { headers: { upgrade: 'websocket' } })).status).toBe(403);
    for (const referrer of [page, '', 'https://another.work.example'])
      expect((await request(path, '', { referrer })).status).toBe(403);
  }
  expect((await request(asset, 'iframe')).status).toBe(403);
  expect(read).not.toHaveBeenCalled();
  for (const referrer of [work, '', 'https://other.example'])
    expect((await request('/', 'iframe', { referrer })).status).toBe(403);
});

it('accepts browser reports only, bounds the body and prefers the effective directive', async () => {
  const { request, refused, read } = fixture();
  const blocked = 'https://tracker.example';
  const report = (body: string, destination: RequestDestination = 'report') =>
    request(REPORT_PATH, destination, {
      method: 'POST',
      headers: { 'content-type': 'application/csp-report' },
      body,
    });
  const body = (fields: Record<string, unknown>) =>
    JSON.stringify({ 'csp-report': { 'blocked-uri': blocked, ...fields } });
  const fallback = body({ 'violated-directive': 'connect-src' });
  expect((await report(fallback, '')).status).toBe(403);
  expect((await request(REPORT_PATH, 'report')).status).toBe(403);
  const oversized = body({ 'effective-directive': 'connect-src', padding: 'x'.repeat(8193) });
  expect((await report(oversized)).status).toBe(400);
  expect((await report('{')).status).toBe(400);
  expect(refused).not.toHaveBeenCalled();
  expect((await report(fallback)).status).toBe(204);
  await report(body({ 'effective-directive': 'script-src', 'violated-directive': 'default-src' }));
  await report(body({ 'effective-directive': 1, 'violated-directive': 'font-src' }));
  expect(refused.mock.calls).toEqual([
    [{ blocked, directive: 'connect-src' }],
    [{ blocked, directive: 'script-src' }],
    [{ blocked, directive: 'font-src' }],
  ]);
  expect(read).not.toHaveBeenCalled();
});
