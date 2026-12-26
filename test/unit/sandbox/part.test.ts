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

function fixture(body = 'RIFF....WAVE') {
  const build = new Map([
    ['index.html', { type: 'text/html', body: '<p>Meter</p>' }],
    ['assets/part.js', { type: 'text/javascript', body: 'console.log(1)' }],
  ]);
  const files = new Map([['assets/kick drum.wav', { type: 'audio/wav', body }]]);
  const read = vi.fn(async (path: string, isAsset: boolean): Promise<PartFile | null> => {
    const file = (isAsset ? files : build).get(path);
    if (!file) return null;
    return {
      page,
      origins: [
        'https://api.example.com',
        'http://insecure.example.com',
        'https://x.example/path',
        'https://*.example.com',
      ],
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
  const policy = { page, origins: ['https://api.example'], paths };
  const nonce = crypto.randomUUID();
  const label = await workLabel(nonce, policy);
  expect(label).toMatch(/^[a-f0-9]{32}$/);
  const origin = 'https://' + label + '.work.example';
  const bytes = new Uint8Array([1, 2]);
  const reply = { nonce, policy, bytes, type: js.type };
  expect(await verifyFile(origin, reply)).toEqual({
    page,
    origins: policy.origins,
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
  ])
    expect(await verifyFile(origin, { ...reply, policy: { ...policy, ...change } })).toBeNull();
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

it('serves a single byte range of a work asset with the same policy as a full read', async () => {
  const { request } = fixture();
  const full = await request(asset, 'audio');
  expect(full.headers.get('accept-ranges')).toBe('bytes');
  expect(full.headers.has('content-range')).toBe(false);
  for (const [range, span, body] of [
    ['bytes=0-', '0-11', 'RIFF....WAVE'],
    ['bytes=1-2', '1-2', 'IF'],
    ['bytes=8-', '8-11', 'WAVE'],
    ['bytes=11-20', '11-11', 'E'],
    ['bytes=-3', '9-11', 'AVE'],
    ['bytes=-20', '0-11', 'RIFF....WAVE'],
    ['bytes=12-', '*', ''],
    ['bytes=-0', '*', ''],
  ]) {
    const response = await request(asset, 'audio', { headers: { range } });
    expect(response.status, range).toBe(span === '*' ? 416 : 206);
    expect(await response.text(), range).toBe(body);
    expect(Object.fromEntries(response.headers)).toEqual({
      ...Object.fromEntries(full.headers),
      'content-range': `bytes ${span}/12`,
      'content-length': String(body.length),
    });
  }
  const empty = await fixture('').request(asset, 'video', { headers: { range: 'bytes=0-' } });
  expect(empty.status).toBe(416);
  expect(empty.headers.get('content-range')).toBe('bytes */0');
  expect(empty.body).toBeNull();
});

it('ignores unsupported ranges and keeps ranges out of other requests', async () => {
  const { request, read } = fixture();
  const headers = { range: 'bytes=1-2' };
  expect((await request(asset, 'video', { headers, referrer: page })).status).toBe(403);
  expect(read).not.toHaveBeenCalled();
  expect((await request(FILES_PATH + 'missing', '', { headers })).status).toBe(404);
  const head = await request(asset, '', { method: 'HEAD', headers });
  expect(head.status).toBe(200);
  expect(head.headers.get('content-length')).toBe('12');
  expect(head.body).toBeNull();
  const script = await request('/assets/part.js', 'script', { headers });
  expect(script.status).toBe(200);
  expect(await script.text()).toBe('console.log(1)');
  for (const fields of [
    { range: 'bytes=0-1,8-9' },
    { range: 'items=1-2' },
    { range: 'bytes=-' },
    { range: 'bytes=3-2' },
    { range: 'bytes=1-two' },
    { ...headers, 'if-range': '"other"' },
  ]) {
    const response = await request(asset, '', { headers: fields });
    expect(response.status).toBe(200);
    expect(response.headers.has('content-range')).toBe(false);
    expect(await response.text()).toBe('RIFF....WAVE');
  }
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
