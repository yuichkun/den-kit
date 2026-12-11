// The same public contract can run on a Fetch handler or a Node listener.
import { afterAll, describe, expect, it } from 'vite-plus/test';
import { createServer, request } from 'node:http';
import { sandboxService, type Address, LEASE_MS } from '../../sandbox/service.ts';
import { nodeSandbox } from '../../sandbox/node.ts';
import { CONTROL_PATH } from '../../sandbox/policy.ts';
import { randomBytes } from 'node:crypto';

type Contract = (r: Request) => Promise<Response>;
export function sandboxContract(
  entry: () => Promise<{ send: Contract; address: Address; expire(): void }>,
) {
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
const address = {
  pageOrigin: 'https://editor.example',
  workOrigin: (label: string) => 'https://' + label + '.parts.example',
};
describe('Fetch sandbox', () =>
  sandboxContract(async () => {
    let now = 0;
    return {
      address,
      send: sandboxService(address, () => now),
      expire: () => {
        now += LEASE_MS;
      },
    };
  }));
describe('Node sandbox', () => {
  let close: (() => void) | undefined;
  afterAll(() => close?.());
  sandboxContract(async () => {
    let now = 0;
    const server = createServer((req, res) => nodeSandbox(handle, req, res));
    await new Promise<void>(done => server.listen(0, '127.0.0.1', done));
    close = () => server.close();
    const port = (server.address() as { port: number }).port;
    const address = {
      pageOrigin: 'http://127.0.0.1:' + port,
      workOrigin: (label: string) => 'http://' + label + '.localhost:' + port,
    };
    const handle = sandboxService(address, () => now);
    return {
      address,
      expire: () => {
        now += LEASE_MS;
      },
      send: async r => {
        const url = new URL(r.url);
        const headers = new Headers(r.headers);
        headers.set('host', url.host);
        const body = r.method === 'POST' ? await r.text() : undefined;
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
