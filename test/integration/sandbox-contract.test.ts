import { browserSandbox } from '../../web/sandbox.ts';
import { nodeAssets } from '../../sandbox/node-assets.ts';
import type { AssetStorage } from '../../sandbox/asset-storage.ts';
// The same public contract can run on a Fetch handler or a Node listener.
import { afterAll, describe, expect, it, vi } from 'vite-plus/test';
import { createServer, request } from 'node:http';
import { sandboxService, type Address, LEASE_MS } from '../../sandbox/service.ts';
import { nodeSandbox } from '../../sandbox/node.ts';
import { CONTROL_PATH, FILES_PATH } from '../../sandbox/policy.ts';
import { createHash, randomBytes } from 'node:crypto';

type Contract = (r: Request) => Promise<Response>;
export function sandboxContract(
  entry: () => Promise<{ send: Contract; address: Address; expire(): void }>,
) {
  it('serves a large work asset independently of a small build and reuses its stored bytes', async () => {
    const { address, send } = await entry();
    const label = randomBytes(16).toString('hex'),
      secret = randomBytes(32).toString('hex');
    const data = new Uint8Array(40 * 1024 * 1024);
    data.set([1, 2, 3]);
    const hash = 'sha256-' + createHash('sha256').update(data).digest('hex');
    const file = { hash, type: 'application/octet-stream', bytes: data.length };
    const manifest = JSON.stringify({
      origins: [],
      build: { 'index.html': { type: 'text/html', data: btoa('Ordinary part') } },
      files: { 'assets/recording.bin': file },
    });
    const post = (op: string, body: string | Uint8Array<ArrayBuffer>) =>
      send(
        new Request(address.pageOrigin + CONTROL_PATH, {
          method: 'POST',
          headers: {
            origin: address.pageOrigin,
            'content-type': op === 'asset' ? 'application/octet-stream' : 'application/json',
            'x-work-label': label,
            'x-work-secret': secret,
            'x-work-operation': op,
            'x-work-asset': hash,
          },
          body,
        }),
      );
    const requested = await post('open', manifest);
    expect(requested.status).toBe(202);
    expect(await requested.json()).toEqual({ missing: [hash] });
    expect((await post('asset', data)).status).toBe(204);
    expect((await post('open', manifest)).status).toBe(204);
    expect((await post('open', manifest)).status).toBe(204);
    const url = address.workOrigin(label);
    const page = await send(
      new Request(url + '/index.html', {
        headers: { 'sec-fetch-dest': 'iframe', referer: address.pageOrigin + '/' },
      }),
    );
    expect(await page.text()).toBe('Ordinary part');
    const asset = await send(
      new Request(url + FILES_PATH + 'assets/recording.bin', {
        headers: { referer: url + '/index.html' },
      }),
    );
    expect(asset.status).toBe(200);
    const received = await asset.arrayBuffer();
    expect('sha256-' + createHash('sha256').update(new Uint8Array(received)).digest('hex')).toBe(
      hash,
    );
    expect((await post('close', '')).status).toBe(204);
  });
  it('publishes one ordinary part, reports its policy, and expires its contents', async () => {
    const { send, address, expire } = await entry();
    const label = randomBytes(16).toString('hex');
    const headers = {
      'content-type': 'application/json',
      origin: address.pageOrigin,
      'x-work-label': label,
      'x-work-secret': randomBytes(32).toString('hex'),
      'x-work-operation': 'open',
    };
    const control = (op: string, body?: string) =>
      new Request(address.pageOrigin + CONTROL_PATH, {
        method: 'POST',
        headers: { ...headers, 'x-work-operation': op },
        body,
      });
    const update = JSON.stringify({
      origins: ['https://audio.example'],
      files: {},
      build: { 'index.html': { type: 'text/html', data: btoa('<p>Meter</p>') } },
    });
    expect((await send(control('open', update))).status).toBe(204);
    const read = () =>
      send(
        new Request(address.workOrigin(label) + '/', {
          headers: { 'sec-fetch-dest': 'iframe', referer: address.pageOrigin + '/' },
        }),
      );
    const page = await read();
    expect(await page.text()).toBe('<p>Meter</p>');
    expect(page.headers.get('origin-agent-cluster')).toBe('?1');
    expect(page.headers.get('content-security-policy')).toContain(
      'frame-ancestors ' + address.pageOrigin,
    );
    expect(page.headers.get('content-security-policy')).toContain(
      "connect-src 'self' blob: https://audio.example wss://audio.example",
    );
    expect(
      (
        await send(
          new Request(address.workOrigin(label) + '/index.html', {
            headers: { 'sec-fetch-dest': 'serviceworker' },
          }),
        )
      ).status,
    ).toBe(403);
    expect(await (await send(control('reports'))).json()).toEqual([]);
    expire();
    expect((await read()).status).toBe(404);
    expect((await send(control('open', update))).status).toBe(204);
    expect((await send(control('close'))).status).toBe(204);
    expect((await read()).status).toBe(404);
  });
}
const memoryStorage: AssetStorage = {
  async put(stream) {
    const blob = await new Response(stream).blob();
    return { body: async () => blob.stream(), remove: async () => {} };
  },
};
const address = {
  pageOrigin: 'https://editor.example',
  workOrigin: (label: string) => 'https://' + label + '.parts.example',
};
it('removes idle temporary assets at the renewed lease deadline without a request', async () => {
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
  const disk = nodeAssets();
  let finished!: () => void;
  const removed = new Promise<void>(done => {
    finished = done;
  });
  const remove = vi.fn(async (item: Awaited<ReturnType<AssetStorage['put']>>) => {
    await item.remove();
    finished();
  });
  const service = sandboxService(address, {
    async put(source) {
      const item = await disk.put(source);
      return { body: item.body, remove: () => remove(item) };
    },
  });
  try {
    const label = randomBytes(16).toString('hex'),
      secret = randomBytes(32).toString('hex');
    const hash = 'sha256-' + createHash('sha256').update('demo').digest('hex');
    const post = (op: string, body?: string) =>
      service(
        new Request(address.pageOrigin + CONTROL_PATH, {
          method: 'POST',
          headers: {
            origin: address.pageOrigin,
            'content-type': op === 'asset' ? 'application/octet-stream' : 'application/json',
            'x-work-label': label,
            'x-work-secret': secret,
            'x-work-operation': op,
            'x-work-asset': hash,
          },
          body,
        }),
      );
    const manifest = JSON.stringify({
      origins: [],
      build: {},
      files: { 'assets/sample.bin': { hash, type: 'application/octet-stream', bytes: 4 } },
    });
    expect((await post('open', manifest)).status).toBe(202);
    expect((await post('asset', 'demo')).status).toBe(204);
    expect((await post('open', manifest)).status).toBe(204);
    await vi.advanceTimersByTimeAsync(LEASE_MS / 2);
    expect((await post('reports')).status).toBe(200);
    await vi.advanceTimersByTimeAsync(LEASE_MS - 1);
    expect(remove).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    await removed;
    expect(remove).toHaveBeenCalledOnce();
  } finally {
    await service.dispose();
    await disk.close();
    vi.useRealTimers();
  }
});
it('the browser publishes a build and uploads a large stored asset only once', async () => {
  const data = new Uint8Array(40 * 1024 * 1024);
  const hash = 'sha256-' + createHash('sha256').update(data).digest('hex');
  const readContent = vi.fn(async (key: string) =>
    key === hash ? data : new TextEncoder().encode('Ordinary part'),
  );
  const handler = sandboxService(address, memoryStorage);
  const client = browserSandbox(address.workOrigin, { readContent });
  let binaryPosts = 0;
  let acknowledgeClose!: () => void;
  const closed = new Promise<void>(resolve => {
    acknowledgeClose = resolve;
  });
  vi.stubGlobal('fetch', async (input: string, init: RequestInit) => {
    const headers = new Headers(init.headers);
    headers.set('origin', address.pageOrigin);
    if (headers.get('x-work-operation') === 'asset') binaryPosts++;
    const reply = handler(new Request(new URL(input, address.pageOrigin), { ...init, headers }));
    return headers.get('x-work-operation') === 'close' ? reply.finally(acknowledgeClose) : reply;
  });
  try {
    const settings = {
      origins: [],
      devices: [],
      build: { 'index.html': { hash: 'page', type: 'text/html' } },
      files: {
        'assets/sample.bin': { hash, type: 'application/octet-stream', bytes: data.length },
      },
    };
    await client.open('fixture', settings);
    await client.open('fixture', settings);
    expect(binaryPosts).toBe(1);
    expect(readContent.mock.calls.filter(([key]) => key === hash)).toHaveLength(1);
    const reply = await handler(
      new Request(client.fileUrl('fixture', 'assets/sample.bin'), {
        method: 'HEAD',
        headers: { referer: client.origin('fixture') + '/index.html' },
      }),
    );
    expect(reply.status).toBe(200);
    expect(Number(reply.headers.get('content-length'))).toBe(data.length);
  } finally {
    client.close('fixture');
    // The client sends close after any outstanding open.
    await closed;
    vi.unstubAllGlobals();
  }
});
describe('Fetch sandbox', () =>
  sandboxContract(async () => {
    let now = 0;
    return {
      address,
      send: sandboxService(address, memoryStorage, () => now),
      expire: () => {
        now += LEASE_MS;
      },
    };
  }));
describe('Node sandbox', () => {
  const closers: Array<() => Promise<void>> = [];
  afterAll(() => Promise.all(closers.map(close => close())));
  sandboxContract(async () => {
    let now = 0;
    const server = createServer((req, res) => nodeSandbox(handle, req, res));
    await new Promise<void>(done => server.listen(0, '127.0.0.1', done));
    const port = (server.address() as { port: number }).port;
    const address = {
      pageOrigin: 'http://127.0.0.1:' + port,
      workOrigin: (label: string) => 'http://' + label + '.localhost:' + port,
    };
    const storage = nodeAssets();
    closers.push(async () => {
      await new Promise<void>(resolve => server.close(() => resolve()));
      await storage.close();
    });
    const handle = sandboxService(address, storage, () => now);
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
