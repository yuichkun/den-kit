// Exercise the same sandbox contract directly and over the loopback HTTP adapter.
import { afterEach, describe, expect, it, vi } from 'vite-plus/test';
import { createServer, request } from 'node:http';
import { randomBytes } from 'node:crypto';
import { browserSandbox } from '../../web/sandbox.ts';
import { sandboxService, type Address, LEASE_MS } from '../../sandbox/service.ts';
import { nodeSandbox } from '../../sandbox/node.ts';
import { CONTROL_PATH, REPORT_PATH } from '../../sandbox/policy.ts';

type Contract = (r: Request) => Promise<Response>;
function local(port: number): Address {
  return {
    pageOrigin: 'http://127.0.0.1:' + port,
    workOrigin: label => 'http://' + label + '.localhost:' + port,
  };
}
function controls({ send, address }: { send: Contract; address: Address }) {
  const label = randomBytes(16).toString('hex');
  const secret = randomBytes(32).toString('hex');
  const work = address.workOrigin(label);
  const control = (op: string, body?: string, extra?: Record<string, string>) =>
    send(
      new Request(address.pageOrigin + CONTROL_PATH, {
        method: 'POST',
        headers: {
          origin: address.pageOrigin,
          'content-type': 'application/json',
          'x-work-label': label,
          'x-work-secret': secret,
          'x-work-operation': op,
          ...extra,
        },
        body,
      }),
    );
  const read = (extra?: Record<string, string>) =>
    send(
      new Request(work + '/', {
        headers: { 'sec-fetch-dest': 'iframe', referer: address.pageOrigin + '/', ...extra },
      }),
    );
  return { control, read, work };
}
const html = { type: 'text/html', data: btoa('<p>Meter</p>') };
const update = JSON.stringify({
  origins: ['https://audio.example'],
  build: { 'index.html': html },
});
export function sandboxContract(
  entry: () => Promise<{ send: Contract; address: Address; expire(): void }>,
) {
  it('publishes a build with its policy, reports refusals and expires its contents', async () => {
    const api = await entry();
    const { control, read, work } = controls(api);
    expect((await control('open', update)).status).toBe(204);
    const page = await read();
    expect(await page.text()).toBe('<p>Meter</p>');
    expect(page.headers.get('origin-agent-cluster')).toBe('?1');
    expect(page.headers.get('x-dns-prefetch-control')).toBe('off');
    expect(page.headers.get('content-security-policy')).toContain(
      'frame-ancestors ' + api.address.pageOrigin,
    );
    expect(page.headers.get('content-security-policy')).toContain(
      "connect-src 'self' blob: https://audio.example wss://audio.example",
    );
    const blocked = 'https://unknown.example';
    const report = (origin: string, fields: Record<string, unknown>) =>
      api.send(
        new Request(work + REPORT_PATH, {
          method: 'POST',
          headers: { origin, 'content-type': 'application/csp-report' },
          body: JSON.stringify({ 'csp-report': { 'blocked-uri': blocked, ...fields } }),
        }),
      );
    expect(
      (await report(api.address.pageOrigin, { 'effective-directive': 'img-src' })).status,
    ).toBe(403);
    expect(await (await control('reports')).json()).toEqual([]);
    expect((await report(work, { 'violated-directive': 'connect-src' })).status).toBe(204);
    expect(
      (
        await report(work, {
          'effective-directive': 'script-src',
          'violated-directive': 'default-src',
        })
      ).status,
    ).toBe(204);
    expect(
      (await report(work, { 'effective-directive': 1, 'violated-directive': 'font-src' })).status,
    ).toBe(204);
    expect(await (await control('reports')).json()).toEqual([
      { blocked, directive: 'connect-src' },
      { blocked, directive: 'script-src' },
      { blocked, directive: 'font-src' },
    ]);
    expect(await (await control('reports')).json()).toEqual([]);
    api.expire();
    expect((await read()).status).toBe(404);
    expect((await control('open', update)).status).toBe(204);
    expect((await control('close')).status).toBe(204);
    expect((await read()).status).toBe(404);
  });
  it('requires the editor origin and the owning page secret to control a work', async () => {
    const { control, read } = controls(await entry());
    const foreign = { origin: 'https://another.example' };
    expect((await control('open', update, foreign)).status).toBe(403);
    expect((await read()).status).toBe(404);
    expect((await control('open', update)).status).toBe(204);
    for (const op of ['open', 'close', 'reports']) {
      expect((await control(op, update, foreign)).status).toBe(403);
      expect(
        (await control(op, update, { 'x-work-secret': randomBytes(32).toString('hex') })).status,
      ).toBe(403);
    }
    expect(await (await read()).text()).toBe('<p>Meter</p>');
  });
  it('blocks documents, service workers and frames from other pages or works', async () => {
    const api = await entry();
    const { control, read } = controls(api);
    expect((await control('open', update)).status).toBe(204);
    for (const dest of ['document', 'serviceworker', 'object', 'embed', 'frame'])
      expect((await read({ 'sec-fetch-dest': dest })).status).toBe(403);
    expect((await read({ 'service-worker': 'script' })).status).toBe(403);
    for (const referer of ['', 'https://unrelated.example', controls(api).work])
      expect((await read({ referer })).status).toBe(403);
    expect((await read()).status).toBe(200);
  });
  it('rejects work assets and oversized builds without displacing the current build', async () => {
    const { control, read } = controls(await entry());
    expect((await control('open', update)).status).toBe(204);
    const build = Object.fromEntries(Array.from({ length: 1025 }, (_, i) => [i, html]));
    expect((await control('open', JSON.stringify({ origins: [], build }))).status).toBe(413);
    expect(
      (await control('open', JSON.stringify({ origins: [], build: {}, files: {} }))).status,
    ).toBe(400);
    expect(
      (await control('asset', 'data', { 'content-type': 'application/octet-stream' })).status,
    ).toBe(403);
    expect(await (await read()).text()).toBe('<p>Meter</p>');
  });
  it('bounds the number of open works and frees capacity on close', async () => {
    const api = await entry();
    const first = controls(api);
    expect((await first.control('open', update)).status).toBe(204);
    for (let i = 1; i < 64; i++)
      expect((await controls(api).control('open', update)).status).toBe(204);
    const next = controls(api);
    expect((await next.control('open', update)).status).toBe(429);
    expect((await first.control('close')).status).toBe(204);
    expect((await next.control('open', update)).status).toBe(204);
  });
}

it('the development page sends only build output and allowed origins to loopback', async () => {
  const address = local(5180);
  const readContent = vi.fn(async (_key: string) => new TextEncoder().encode('<p>Meter</p>'));
  const send = vi.fn(
    async (_input: URL, _init: RequestInit) => new Response(null, { status: 204 }),
  );
  vi.stubGlobal('fetch', send);
  vi.stubGlobal('location', new URL(address.pageOrigin));
  try {
    const client = browserSandbox(address.workOrigin, { readContent });
    const files = { 'assets/private.wav': { hash: 'audio', type: 'audio/wav', bytes: 1024 } };
    await client.open('fixture', { origins: [], devices: [], build: {}, files });
    expect(send).not.toHaveBeenCalled();
    await client.open('fixture', {
      origins: ['https://audio.example'],
      devices: ['microphone'],
      build: { 'index.html': { hash: 'page', type: 'text/html' } },
      files,
    });
    expect(client.fileUrl('fixture', 'assets/private.wav')).toBeNull();
    expect(readContent.mock.calls).toEqual([['page']]);
    expect(send).toHaveBeenCalledOnce();
    const [endpoint, init] = send.mock.calls[0]!;
    expect(endpoint.href).toBe(address.pageOrigin + CONTROL_PATH);
    expect(init.mode).toBe('same-origin');
    expect(init.redirect).toBe('error');
    expect(JSON.parse(String(init.body))).toEqual(JSON.parse(update));
    client.close('fixture');
    await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(2));
    vi.stubGlobal('location', new URL('https://editor.example/'));
    expect(() => browserSandbox(address.workOrigin, { readContent })).toThrow(/local/);
    expect(send).toHaveBeenCalledTimes(2);
  } finally {
    vi.unstubAllGlobals();
  }
});

const closers: Array<() => void | Promise<void>> = [];
afterEach(() => Promise.all(closers.splice(0).map(close => close())));
describe('Fetch sandbox', () =>
  sandboxContract(async () => {
    let now = 0;
    const address = local(5180);
    const send = sandboxService(address, () => now);
    closers.push(send.dispose);
    return {
      address,
      send,
      expire: () => {
        now += LEASE_MS;
      },
    };
  }));
describe('Node sandbox', () => {
  sandboxContract(async () => {
    let now = 0;
    const server = createServer((req, res) => nodeSandbox(handle, req, res));
    await new Promise<void>(done => server.listen(0, '127.0.0.1', done));
    const port = (server.address() as { port: number }).port;
    const address = local(port);
    const handle = sandboxService(address, () => now);
    closers.push(async () => {
      await new Promise<void>(resolve => server.close(() => resolve()));
      handle.dispose();
    });
    return {
      address,
      expire: () => {
        now += LEASE_MS;
      },
      send: async r => {
        const url = new URL(r.url);
        const headers = new Headers(r.headers);
        headers.set('host', url.host);
        const body = r.method === 'POST' ? Buffer.from(await r.arrayBuffer()) : undefined;
        return new Promise<Response>((resolve, reject) => {
          const q = request(
            address.pageOrigin + url.pathname,
            { method: r.method, headers: Object.fromEntries(headers) },
            response => {
              const chunks: Buffer[] = [];
              response.on('data', chunk => chunks.push(chunk));
              response.on('end', () =>
                resolve(
                  new Response(response.statusCode === 204 ? null : Buffer.concat(chunks), {
                    status: response.statusCode,
                    headers: response.headers as HeadersInit,
                  }),
                ),
              );
            },
          );
          q.on('error', reject);
          q.end(body);
        });
      },
    };
  });
});
