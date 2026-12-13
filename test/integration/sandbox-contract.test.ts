// The server contract holds on Fetch and through the loopback adapter.
import { expect, it } from 'vite-plus/test';
import { createServer, request } from 'node:http';
import { nodeSandbox } from '../../sandbox/node.ts';
import { answerWork } from '../../sandbox/work.ts';
import { workContract, workFixture } from '../work-contract.ts';

const label = '0123456789abcdef0123456789abcdef';
const page = 'https://editor.example';
const work = `https://${label}.works.example`;

it('serves only the fixed files and cleanup on Fetch', async () => {
  await workContract(req => answerWork(req, { page }, workFixture), page, work);
});

it('rejects other labels and missing files', async () => {
  const headers = { 'sec-fetch-dest': 'iframe', referer: page };
  const boot = (origin: string) => new Request(origin + '/boot.html', { headers });
  for (const other of [
    '123456789abc-s',
    '123456789abc-p',
    'x'.repeat(32),
    label.slice(1),
    label + '0',
  ]) {
    expect(
      (await answerWork(boot(`https://${other}.works.example`), { page }, workFixture)).status,
    ).toBe(404);
  }
  expect((await answerWork(boot(work), { page: work }, workFixture)).status).toBe(404);
  expect((await answerWork(boot(work), { page }, { file: async () => null })).status).toBe(404);
});

it('serves the same files and restrictions on loopback', async () => {
  const server = createServer((req, res) => nodeSandbox(workFixture, req, res));
  await new Promise<void>(done => server.listen(0, '127.0.0.1', done));
  const port = (server.address() as { port: number }).port;
  const editor = 'http://127.0.0.1:' + port;
  function send(r: Request) {
    const url = new URL(r.url);
    const headers = { ...Object.fromEntries(r.headers), host: url.host };
    return new Promise<Response>((resolve, reject) => {
      const q = request(
        editor + url.pathname + url.search,
        { method: r.method, headers },
        response => {
          const chunks: Buffer[] = [];
          response.on('data', chunk => chunks.push(chunk));
          response.on('end', () =>
            resolve(
              new Response(
                response.statusCode === 204 || r.method === 'HEAD' ? null : Buffer.concat(chunks),
                {
                  status: response.statusCode,
                  headers: response.headers as HeadersInit,
                },
              ),
            ),
          );
        },
      );
      q.on('error', reject);
      q.end();
    });
  }
  try {
    await workContract(send, editor, `http://${label}.localhost:${port}`);
    for (const host of [
      `${label}.extra.localhost:${port}`,
      `${label}.localhost:1`,
      `${label}.other.example:${port}`,
    ]) {
      const request = new Request(`http://${host}/boot.html`, {
        headers: { 'sec-fetch-dest': 'iframe', referer: editor },
      });
      expect((await send(request)).status, host).toBe(404);
    }
  } finally {
    await new Promise<void>(done => server.close(() => done()));
  }
});
