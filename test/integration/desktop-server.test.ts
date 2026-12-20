import { afterEach, expect, it } from 'vite-plus/test';
import { createServer, request, type Server } from 'node:http';
import {
  existsSync,
  mkdtempSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { rendererServer } from '../../desktop/renderer-server.ts';
import { isCompileWorkerScript } from '../../src/sound/compile/worker-policy.ts';
import { isCanvasWorkerScript } from '../../src/screen/canvas-policy.ts';

const resources: Array<{ server: Server; dir: string }> = [];
afterEach(async () => {
  for (const { server, dir } of resources.splice(0)) {
    await new Promise<void>(resolve => server.close(() => resolve()));
    rmSync(dir, { recursive: true, force: true });
  }
});
it('isolates the renderer and refuses foreign hosts, writes and paths outside its bundle', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'den-kit-renderer-'));
  const root = join(dir, 'renderer');
  mkdirSync(root);
  writeFileSync(join(root, 'desktop.html'), '<h1>den-kit</h1>');
  writeFileSync(join(dir, 'auth.json'), 'must not be served');
  const server = createServer(rendererServer(root));
  resources.push({ server, dir });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as { port: number }).port;
  const get = (path: string, host = '127.0.0.1:5247', method = 'GET') =>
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
  expect(page.headers['cross-origin-opener-policy']).toBe('same-origin');
  expect(page.headers['cross-origin-embedder-policy']).toBe('require-corp');
  expect((await get('/%2e%2e%2fauth.json')).status).toBe(403);
  expect((await get('/', 'attacker.test:5247')).status).toBe(403);
  expect((await get('/', '127.0.0.1:5247', 'POST')).status).toBe(403);
  expect((await get('/missing')).status).toBe(404);
  expect((await get('/%')).status).toBe(400);
  expect((await get('/', '127.0.0.1:5247', 'HEAD')).body).toBe('');
  // The scripts of the workers that run code in a work carry their own policies, and only
  // those scripts: each loads only the build's scripts (the canvas also its drawing code,
  // from a blob) and makes no other request.
  mkdirSync(join(root, 'assets'));
  for (const name of ['compiler.worker-Ab_1-c.js', 'canvas.worker-Xy2.js', 'desktop-Q9z.js'])
    writeFileSync(join(root, 'assets', name), 'export {};');
  expect((await get('/assets/compiler.worker-Ab_1-c.js')).headers['content-security-policy']).toBe(
    "default-src 'none'; script-src http://127.0.0.1:5247/assets/ 'unsafe-eval' 'wasm-unsafe-eval'",
  );
  expect((await get('/assets/canvas.worker-Xy2.js')).headers['content-security-policy']).toBe(
    "default-src 'none'; script-src http://127.0.0.1:5247/assets/ blob:",
  );
  for (const path of ['/', '/assets/desktop-Q9z.js'])
    expect((await get(path)).headers['content-security-policy']).toBe(
      'frame-src http://*.localhost:5247',
    );
});

it('finds the compile worker among the files of the build', () => {
  const assets = join(fileURLToPath(new URL('../..', import.meta.url)), 'dist/assets');
  expect(existsSync(assets), 'den-kit has no build: run vp run build first').toBe(true);
  const names = readdirSync(assets);
  // The worker is the script with its message about a patch too large to compile
  // (src/sound/compile/compiler.worker.ts). Its source map holds the same text.
  const worker = names.filter(
    name =>
      name.endsWith('.js') &&
      readFileSync(join(assets, name), 'utf8').includes('Generated source is too large'),
  );
  expect(worker).toHaveLength(1);
  expect(names.filter(name => isCompileWorkerScript(`/assets/${name}`))).toEqual(worker);
});

it('finds the canvas worker among the files of the build', () => {
  const assets = join(fileURLToPath(new URL('../..', import.meta.url)), 'dist/assets');
  expect(existsSync(assets), 'den-kit has no build: run vp run build first').toBe(true);
  const names = readdirSync(assets);
  // The worker is the script with its loading message (src/screen/canvas.worker.ts). Its source
  // map holds the same text.
  const worker = names.filter(
    name =>
      name.endsWith('.js') &&
      readFileSync(join(assets, name), 'utf8').includes('export default must be draw(ctx, f)'),
  );
  expect(worker).toHaveLength(1);
  expect(names.filter(name => isCanvasWorkerScript(`/assets/${name}`))).toEqual(worker);
});
