import { afterEach, expect, it } from 'vite-plus/test';
import { createServer, request, type Server } from 'node:http';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { webServer } from '../../web/server.ts';

const resources: Array<{ server: Server; dir: string }> = [];
afterEach(async () => {
  for (const { server, dir } of resources.splice(0)) {
    await new Promise<void>(resolve => server.close(() => resolve()));
    rmSync(dir, { recursive: true, force: true });
  }
});

it('serves the web host to its own address only, with the compile and canvas workers under their policies', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'den-kit-web-'));
  const root = join(dir, 'dist');
  mkdirSync(join(root, 'assets'), { recursive: true });
  writeFileSync(join(root, 'web.html'), '<h1>den-kit</h1>');
  writeFileSync(join(dir, 'secret.txt'), 'must not be served');
  for (const name of ['compiler.worker-Ab_1-c.js', 'canvas.worker-Xy2.js', 'web-Q9z.js'])
    writeFileSync(join(root, 'assets', name), 'export {};');
  // People open https://kit.example; a proxy that ends TLS passes the requests on with that host.
  const server = createServer(webServer(root, 'https://kit.example'));
  resources.push({ server, dir });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as { port: number }).port;
  const get = (path: string, host = 'kit.example', method = 'GET') =>
    new Promise<{ status: number; headers: Record<string, unknown>; body: string }>(
      (resolve, reject) => {
        const req = request(
          { hostname: '127.0.0.1', port, path, method, headers: { Host: host } },
          res => {
            let body = '';
            res.on('data', d => {
              body += d;
            });
            res.on('end', () => resolve({ status: res.statusCode!, headers: res.headers, body }));
          },
        );
        req.on('error', reject);
        req.end();
      },
    );
  const page = await get('/');
  expect(page.status).toBe(200);
  expect(page.body).toContain('den-kit');
  expect(page.headers['cache-control']).toBe('no-cache');
  expect(page.headers['x-content-type-options']).toBe('nosniff');
  expect((await get('/web.html')).body).toBe(page.body);
  expect((await get('/%2e%2e%2fsecret.txt')).status).toBe(403);
  expect((await get('/', 'attacker.test')).status).toBe(403);
  expect((await get('/', 'kit.example', 'POST')).status).toBe(403);
  expect((await get('/missing')).status).toBe(404);
  expect((await get('/assets')).status).toBe(404);
  expect((await get('/%')).status).toBe(400);
  expect((await get('/', 'kit.example', 'HEAD')).body).toBe('');
  // Only the scripts of the workers that run code in a work carry policies, which name the address
  // people open: each loads only the build's scripts (the canvas also its drawing code, from a blob).
  const worker = await get('/assets/compiler.worker-Ab_1-c.js');
  expect(worker.headers['content-security-policy']).toBe(
    "default-src 'none'; script-src https://kit.example/assets/ 'unsafe-eval' 'wasm-unsafe-eval'",
  );
  expect(worker.headers['cache-control']).toBe('public, max-age=31536000, immutable');
  expect((await get('/assets/canvas.worker-Xy2.js')).headers['content-security-policy']).toBe(
    "default-src 'none'; script-src https://kit.example/assets/ blob:",
  );
  for (const path of ['/', '/assets/web-Q9z.js'])
    expect((await get(path)).headers['content-security-policy']).toBeUndefined();
});
