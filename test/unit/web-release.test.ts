// Read the release as a consumer would, including the handlers extracted from the archive.
import { expect, it } from 'vite-plus/test';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { packageWeb } from '../../scripts/package-web.ts';
import { PLAYABLE_VERSION } from '../../src/work/playable.ts';
import { readZip } from '../../src/work/zip.ts';
import { answerShare } from '../../sandbox/share.ts';
import { pageContract, pageFiles, pageOrigins } from '../page-contract.ts';
import { shareContract, shareFiles } from '../share-contract.ts';
import { workContract, workFixture } from '../work-contract.ts';

const origins = {
  page: 'https://link.example',
  player: 'https://one-s.works.example',
  parts: 'https://one-p.works.example',
};

it('ships the web build, player, work origins and standalone handlers with matching hashes', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'web-release-'));
  try {
    const web = join(dir, 'dist-web');
    const build: Record<string, string> = {
      'index.html': 'editor',
      'assets/app.js': 'editor code',
      'player/manifest.json': JSON.stringify({
        'player.html': {
          file: 'player/main.js',
          css: ['player/main.css'],
          dynamicImports: ['part'],
        },
        part: { file: 'player/part.js', assets: ['player/font.woff2'] },
      }),
      'player/player.html': 'player',
      'player/player/main.js': 'main',
      'player/player/part.js': 'part',
      'player/player/main.css': 'style',
      'player/player/font.woff2': 'font',
      'player/player/unused': 'unreferenced',
    };
    for (const [name, body] of Object.entries(build)) {
      mkdirSync(dirname(join(web, name)), { recursive: true });
      writeFileSync(join(web, name), body);
    }
    // A source map the build wrote beside a bundle (scripts/debug-ids.ts): the ZIP leaves it out.
    writeFileSync(join(web, 'assets/app.js.map'), '{}');
    const file = await packageWeb(web, dir, '1.2.3');
    expect(file).toBe(join(dir, 'den-kit-1.2.3-web.zip'));
    const zip = readFileSync(file);
    const hash = (data: Uint8Array) => createHash('sha256').update(data).digest('hex');
    expect(readFileSync(file + '.sha256', 'utf8')).toBe(hash(zip) + '  den-kit-1.2.3-web.zip\n');
    const entries = readZip(zip, {
      maxEntries: 30,
      maxEntryBytes: zip.length,
      maxTotalBytes: zip.length,
    });
    const contents = Object.fromEntries(
      entries.map(e => [e.path, new TextDecoder().decode(e.data)]),
    );
    expect(contents).toEqual({
      ...Object.fromEntries(Object.entries(build).map(([name, body]) => ['web/' + name, body])),
      'share-player/index.html': 'player',
      'share-player/player/main.js': 'main',
      'share-player/player/main.css': 'style',
      'share-player/player/part.js': 'part',
      'share-player/player/font.woff2': 'font',
      'server/page.d.ts': expect.stringContaining(
        'function answerPage(request: Request, origins: PageOrigins, files: PageFiles): Promise<Response>',
      ),
      'server/page.js': expect.any(String),
      'sandbox/share.d.ts': expect.stringContaining('function answerShare('),
      'sandbox/share.js': expect.any(String),
      'sandbox/work.d.ts': expect.stringContaining(
        'function answerWork(request: Request, origins: WorkOrigins, files: WorkFiles): Promise<Response>',
      ),
      'sandbox/work.js': expect.any(String),
      'work-origin/boot.html': expect.stringContaining('src="/boot.js"'),
      'work-origin/boot.js': expect.stringContaining('/worker.js'),
      'work-origin/worker.js': expect.stringContaining('respondWith'),
      'manifest.json': expect.any(String),
    });
    expect(JSON.parse(contents['manifest.json'])).toEqual({
      format: 'den-kit/web',
      version: 1,
      denKit: '1.2.3',
      playable: [PLAYABLE_VERSION],
      files: Object.fromEntries(
        entries.filter(e => e.path !== 'manifest.json').map(e => [e.path, hash(e.data)]),
      ),
    });
    const handler = async (path: string) => {
      expect(contents[path + '.d.ts']).not.toMatch(/\bimport\b/);
      const code = contents[path + '.js'];
      expect(code).not.toMatch(/node:|\brequire\(|\bprocess\.|\bBuffer\b/);
      return import(
        /* @vite-ignore */ 'data:text/javascript;base64,' + Buffer.from(code).toString('base64')
      );
    };
    const { answerPage } = await handler('server/page');
    await pageContract(request => answerPage(request, pageOrigins, pageFiles));
    const { answerShare } = await handler('sandbox/share');
    await shareContract(
      request =>
        answerShare(
          request,
          new URL(request.url).origin === origins.player ? 'player' : 'parts',
          origins,
          shareFiles,
        ),
      origins,
    );
    const { answerWork } = await handler('sandbox/work');
    await workContract(
      request => answerWork(request, { page: origins.page }, workFixture),
      origins.page,
      'https://0123456789abcdef0123456789abcdef.works.example',
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

it('serves a decoded player file without its encoded length or upstream policy', async () => {
  const response = await answerShare(
    new Request(origins.player + '/player/code.js'),
    'player',
    origins,
    {
      ...shareFiles,
      player: async () =>
        new Response('decoded', {
          headers: {
            'content-type': 'text/javascript',
            'content-encoding': 'gzip',
            'content-length': '3',
            'content-security-policy': 'frame-src *',
          },
        }),
    },
  );
  expect(response.headers.has('content-length')).toBe(false);
  expect(response.headers.has('content-encoding')).toBe(false);
  expect(response.headers.get('content-type')).toBe('text/javascript');
  expect(response.headers.get('content-security-policy')).not.toContain('frame-src *');
  expect(await response.text()).toBe('decoded');
});

it('keeps the player, uploaded files and nested frames on their own origins', async () => {
  const { player, parts, page } = origins;
  const get = (at: 'player' | 'parts', path: string, dest: string, referer: string) =>
    answerShare(
      new Request(origins[at] + path, { headers: { 'sec-fetch-dest': dest, referer } }),
      at,
      origins,
      shareFiles,
    );
  const csp = (r: Response) => r.headers.get('content-security-policy')!.split('; ');
  const outer = await get('player', '/', 'iframe', page);
  const inner = await get('parts', '/parts/', 'iframe', player);
  for (const r of [outer, inner]) {
    expect(r.status).toBe(200);
    expect(r.headers.get('x-content-type-options')).toBe('nosniff');
    expect(r.headers.get('x-dns-prefetch-control')).toBe('off');
    expect(r.headers.get('cross-origin-embedder-policy')).toBe('require-corp');
    expect(csp(r)).toContain("connect-src 'self' blob:");
  }
  expect(csp(outer)).toContain('frame-ancestors ' + page);
  expect(csp(outer)).toContain('frame-src ' + parts);
  expect(csp(outer)).toContain(`script-src ${player}/player/ blob: 'wasm-unsafe-eval'`);
  expect(csp(inner)).toContain(`frame-ancestors ${player} ${page}`);
  expect(csp(inner)).toContain("frame-src 'none'");
  expect(csp(await get('player', '/player/canvas.worker-X2.js', 'worker', player))).toEqual([
    "default-src 'none'",
    'script-src ' + player + '/player/ blob:',
  ]);
  expect((await get('player', '/assets/page.html', 'iframe', page)).status).toBe(403);
  expect((await get('player', '/build.json', 'empty', parts)).status).toBe(403);
  expect((await get('player', '/cover.png', 'image', 'https://cards.example')).status).toBe(200);
  expect(
    (await answerShare(new Request(page + '/cover.png'), 'player', origins, shareFiles)).status,
  ).toBe(404);
});
