// The playable build without den-kit: the work file den-kit exports carries it; one
// static server serves it, another one on a second origin serves the built code
// parts (built with a picture of the work that a part imports). The player plays
// when clicked, the computer keys play notes in the octave den-kit plays them in
// and ⌘. stops all sound and shows how to resume it, a code part shows from its own
// origin and reads a text file of the work's assets/ with kit.asset, the work's own
// font and a control's pictures are loaded, and moving a control changes only the
// player's own state; the page says when the code parts' address is wrong or
// missing. The record and the build are of the work as it was when the export
// started: the build's document is the record's without the text files outside
// assets/, which only the record keeps. The build plays
// the whole sound, whatever the editor has soloed, and names the work's assets the
// server does not send while it plays the rest. The sound comes back after the
// browser or device suspends it, and after the audio device closes; a build missing
// one of its files, and a page on an origin the browser does not let play, say so
// instead of offering to play, and a page opened as a file says how to open it. A
// Sampler whose gate was left on plays its sound as the page starts. A shared
// build plays inside the link page and its code part reads the sound, and the player
// reports its first sound once to the address the link page names; a build on a static
// server, opened without one, reports nowhere. Needs den-kit's player build (vp run build
// makes dist/player/).
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { createServer, type Server } from 'node:http';
import { dirname, extname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { Page, Worker } from 'playwright';
import { nodeFetch } from '../../sandbox/node.ts';
import { answerShare, type ShareFiles } from '../../sandbox/share.ts';
import { toneWav } from '../../src/editor/story-tone.ts';
import {
  kitRoot,
  openKit,
  outputPeak,
  startHarness,
  waitCompiled,
  type Harness,
} from './harness.ts';
import { catalog } from '../../src/sound/blocks/index.ts';
import { generate } from '../../src/sound/codegen.ts';
import { assetName } from '../../src/work/asset-store.ts';
import { parseDocument } from '../../src/work/persistence.ts';
import { PLAYER_FOLDER, PLAYER_PAGE } from '../../src/work/playable.ts';
import { assetFontFamilies } from '../../src/work/ui.ts';
import { readZip } from '../../src/work/zip.ts';

const ISOLATED = {
  'cross-origin-opener-policy': 'same-origin',
  'cross-origin-embedder-policy': 'require-corp',
};

const TYPES: Record<string, string> = {
  '.html': 'text/html',
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.json': 'application/json',
  '.wasm': 'application/wasm',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
};
// A code part that shows the sound's level.
const METER = `import { part } from '../kit';
export default part({ mount(root, kit) {
  const bar = root.appendChild(document.createElement('div'));
  bar.id = 'level';
  return kit.frame(() => { bar.dataset.level = String(kit.audio.level); });
} });
`;
const LOGO =
  '<svg xmlns="http://www.w3.org/2000/svg" width="8" height="8"><rect width="8" height="8" fill="teal"/></svg>';
// A code part that imports a picture of the work.
const LOGO_PART = `import logo from '../../assets/logo.svg';
import { part } from '../kit';
export default part({ mount(root) {
  const img = root.appendChild(document.createElement('img'));
  img.src = logo;
} });
`;
const NOTES = '{"title":"Dawn"}\n';
// A code part that shows a text file of the work, read with kit.asset.
const NOTES_PART = `import { part } from '../kit';
export default part({ mount(root, kit) {
  void kit.asset('assets/notes.json').then(async url => {
    root.dataset.notes = url ? await (await fetch(url)).text() : 'none';
  });
} });
`;
// Playwright carries a typed array directly. A number[] serializes every byte of the build separately.
const exportBytes = (page: Page) =>
  page.evaluate(() => (window as any).__kit.exportWork() as Promise<Uint8Array>);
/** A work file's entries by path. */
const entriesOf = (bytes: Uint8Array | number[]) =>
  new Map(
    readZip(new Uint8Array(bytes), {
      maxEntryBytes: 100 * 1024 * 1024,
      maxTotalBytes: 1024 * 1024 * 1024,
      maxEntries: 10000,
    }).map(e => [e.path, e.data] as const),
  );
const json = (data: Uint8Array | undefined) => JSON.parse(new TextDecoder().decode(data));
/** A record's document without its text files outside assets/, as the build's build.json has it. */
const withoutText = (doc: { files: Record<string, object> }) => ({
  ...doc,
  files: Object.fromEntries(
    Object.entries(doc.files).filter(
      ([path, file]) => !('text' in file) || path.startsWith('assets/'),
    ),
  ),
});
const servers: Server[] = [];
/** The requests other than GET and HEAD that the static servers got. */
const sent: string[] = [];
/** Serves the files; a path in `stalled` is never answered. */
async function serve(
  files: Map<string, Uint8Array>,
  headers: Record<string, string>,
  stalled: string[] = [],
) {
  const server = createServer((req, res) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') sent.push(`${req.method} ${req.url}`);
    const path =
      decodeURIComponent(new URL(req.url ?? '/', 'http://x').pathname.slice(1)) || 'index.html';
    if (stalled.includes(path)) return;
    const data = files.get(path);
    if (!data) {
      res.writeHead(404).end();
      return;
    }
    res
      .writeHead(200, {
        'content-type': TYPES[extname(path)] ?? 'application/octet-stream',
        ...headers,
      })
      .end(Buffer.from(data));
  });
  return listen(server);
}

async function listen(server: Server) {
  servers.push(server);
  await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
  return `http://127.0.0.1:${(server.address() as { port: number }).port}`;
}

/** Let Chromium send the frame and referrer headers and enforce the policy on both nested frames. */
async function playShare(page: Page, build: Map<string, Uint8Array>) {
  const isPlayer = (path: string) => path === PLAYER_PAGE || path.startsWith(PLAYER_FOLDER);
  const files: ShareFiles = {
    async player(path) {
      if (!isPlayer(path)) return null;
      const data = build.get(path);
      return data
        ? new Response(new Uint8Array(data), { headers: { 'content-type': TYPES[extname(path)] } })
        : null;
    },
    async work(path) {
      if (isPlayer(path)) return null;
      const data = build.get(path);
      if (!data) return null;
      return {
        status: 200,
        body: new Blob([new Uint8Array(data)]).stream(),
        contentType: TYPES[extname(path)],
        size: data.length,
        etag: '"work"',
      };
    },
  };
  const link = await listen(createServer((req, res) => nodeFetch(handle, req, res)));
  const port = new URL(link).port;
  const origins = {
    page: link,
    player: `http://player.localhost:${port}`,
    parts: `http://parts.localhost:${port}`,
  };
  /** The player's reports of its first sound, as the share's server gets them. */
  const played: { origin: string | null; body: string }[] = [];
  async function handle(request: Request) {
    const { origin, pathname } = new URL(request.url);
    if (origin === link)
      return new Response(
        `<iframe width="900" height="650" allow="midi" src="${origins.player}/?parts=${origins.parts}/parts/&played=/played"></iframe>`,
        { headers: { 'content-type': 'text/html' } },
      );
    if (origin === origins.player && pathname === '/played' && request.method === 'POST') {
      played.push({ origin: request.headers.get('origin'), body: await request.text() });
      return new Response(null, { status: 204 });
    }
    return answerShare(request, origin === origins.player ? 'player' : 'parts', origins, files);
  }
  await page.goto(link);
  const player = page.frameLocator('iframe');
  await player.getByTestId('player-start').click();
  await player.locator('[data-testid=player][data-state=playing]').waitFor();
  // The first sound is reported from the player's own page, with nothing in it.
  for (let waited = 0; !played.length && waited < 10_000; waited += 50)
    await new Promise(r => setTimeout(r, 50));
  assert.deepEqual(played, [{ origin: origins.player, body: '' }]);
  await player.locator('[data-element=meter1] [data-code-state=ready]').waitFor();
  const meter = page
    .frames()
    .find(
      f =>
        f.url().startsWith(`${origins.parts}/parts/`) &&
        new URL(f.url()).searchParams.get('part') === 'meter',
    );
  assert.ok(meter);
  await page.keyboard.down('a');
  await meter.waitForFunction(
    () => Number(document.getElementById('level')?.dataset.level) > 0.001,
    null,
    { timeout: 10_000 },
  );
  await page.keyboard.up('a');
  assert.equal(played.length, 1, 'the first sound is reported once');
}

let h: Harness;
before(async () => {
  h = await startHarness({ pod: true });
});
after(async () => {
  for (const s of servers) {
    s.closeAllConnections();
    s.close();
  }
  await h?.close();
});

describe('the playable build', () => {
  it('starts a work compiled while audio was suspended and an old sound file is still loading', async () => {
    const { page, errors } = await openKit(h);
    await page.waitForFunction(() => window.__kit.engine.hasNode);
    // Hold the Sampler's file read across the switch.
    const placed = await page.evaluate(async wav => {
      const k = (window as any).__kit;
      await k.addAssetFile(new File([new Uint8Array(wav)], 'tone.wav', { type: 'audio/wav' }));
      const read = k.learnFrames.bind(k);
      k.learnFrames = async (sounds: unknown) => {
        await new Promise(resolve => ((window as any).finishRead = resolve));
        return read(sounds);
      };
      return k.commit([
        {
          op: 'addNode',
          node: { id: 'smp', type: 'den.samplePlayer', config: { sound: 'assets/tone.wav' } },
        },
        {
          op: 'connect',
          from: { node: 'smp', port: 'out' },
          to: { node: 'out1', port: 'left' },
          replace: true,
        },
      ]).ok;
    }, toneWav(0.5));
    assert.equal(placed, true);
    await page.waitForFunction(() => !!(window as any).finishRead);
    await page.evaluate(async () => {
      // Let the old context stop during the switch and the new one run only after the compile.
      const engine = (window as any).__kit.engine;
      const old = engine.ctx;
      const make = engine.makeContext.bind(engine);
      const ready = new Promise<void>(resolve => ((window as any).startNewContext = resolve));
      engine.makeContext = async () => {
        await ready;
        return make();
      };
      window.__kit.loadStarter('pad');
      await old.suspend();
    });
    assert.equal((await waitCompiled(page)).status, 'ok');
    assert.equal(await page.evaluate(() => window.__kit.engine.hasNode), false);
    await page.evaluate(() => (window as any).startNewContext());
    await page.waitForFunction(
      () => window.__kit.engine.currentHash === window.__kit.generated.value.hash,
    );
    await page.keyboard.down('KeyA');
    assert.ok((await outputPeak(page, 800)) > 0.001, 'Pad plays before the old read finishes');
    await page.keyboard.up('KeyA');
    await page.evaluate(() => (window as any).finishRead());
    assert.deepEqual(errors, []);
    await page.close();
  });

  it('releases the stopped patch when the same work opens again but cannot compile', async () => {
    const { page, errors } = await openKit(h, { startScreen: true, start: false });
    await page.getByTestId('start-screen').locator('[data-card=pad]').click();
    await page.waitForFunction(() => window.__kit.engine.hasNode);
    const old = await page.evaluateHandle(() => window.__kit.engine.ctx!);
    await page.keyboard.press('Control+Period');
    await page.evaluate(() => {
      window.Worker = class extends Worker {
        constructor(url: URL | string, options?: WorkerOptions) {
          if (String(url).includes('/compiler.worker.ts')) throw new Error('Worker unavailable');
          super(url, options);
        }
      };
      window.__kit.loadStarter('pad');
    });
    assert.equal((await waitCompiled(page)).status, 'error');
    await page.evaluate(() => window.__kit.engine.settled());
    assert.equal(await old.evaluate(ctx => ctx.state), 'closed');
    assert.equal(await page.evaluate(() => window.__kit.engine.hasNode), false);
    assert.equal(await page.evaluate(() => window.__kit.soundStopped.value), true);
    assert.deepEqual(errors, []);
    await page.close();
  });

  it('gives each work a fresh compiler on Import, New, Undo and Redo', async () => {
    const { page, errors } = await openKit(h, { startScreen: true, start: false });
    // Low Res runs its Crusher codebox in the compiler.
    await page.getByTestId('start-screen').locator('[data-work=lofi]').click();
    const isCompiler = (w: Worker) => w.url().includes('/compiler.worker.ts');
    const seen = new Set<Worker>();
    async function compiled() {
      const { status, message } = await waitCompiled(page);
      assert.equal(status, 'ok', message);
      await page.waitForFunction(
        () => window.__kit.engine.currentHash === window.__kit.generated.value.hash,
      );
      const workers = page.workers().filter(isCompiler);
      assert.equal(workers.length, 1);
      assert.ok(!seen.has(workers[0]!), 'the compiler belongs to this work alone');
      seen.add(workers[0]!);
      return page.evaluate(() => {
        const { doc, generated, compiler } = window.__kit;
        const hash = generated.value.hash;
        return { id: doc.value.id, hash, wasm: new Uint8Array(compiler.cached(hash)!.wasm) };
      });
    }
    const original = await compiled();
    const originalContext = await page.evaluateHandle(() => window.__kit.engine.ctx);
    await page.getByTestId('import-file').setInputFiles({
      name: 'Low_Res.denkit',
      mimeType: 'application/zip',
      buffer: Buffer.from(await exportBytes(page)),
    });
    await page.waitForFunction(id => window.__kit.doc.value.id !== id, original.id);
    const imported = await compiled();
    assert.equal(imported.hash, original.hash);
    assert.equal(await originalContext.evaluate(ctx => ctx?.state), 'closed');
    await originalContext.dispose();
    await page.getByTestId('patch-menu').click();
    await page.getByTestId('menu-new').click();
    await page.getByTestId('start-screen').locator('[data-card=pad]').click();
    const pad = await compiled();
    assert.notEqual(pad.hash, imported.hash);
    await page.keyboard.press('ControlOrMeta+z');
    assert.deepEqual(await compiled(), imported);
    await page.keyboard.press('ControlOrMeta+Shift+z');
    assert.deepEqual(await compiled(), pad);

    // Hold the export before compilation. Turning a knob changes the document but keeps the sound's program.
    const resonance = await page.evaluate(() => {
      const kit = window.__kit;
      kit.soundFramesOf = () =>
        new Promise(resolve => {
          (window as any).finishRead = () => resolve({});
        });
      return kit.doc.value.nodes.filter1!.values.resonance;
    });
    const started: Worker[] = [];
    page.on('worker', worker => started.push(worker));
    await page.getByTestId('patch-menu').click();
    const pending = page.waitForEvent('download');
    await page.getByRole('button', { name: 'Export', exact: true }).click();
    await page.waitForFunction(() => !!(window as any).finishRead);
    await page.locator('.vue-flow__node[data-id="filter1"] .grid-knob.big svg').first().hover();
    await page.mouse.wheel(0, -100);
    await page.waitForFunction(
      before => window.__kit.doc.value.nodes.filter1!.values.resonance !== before,
      resonance,
    );
    await page.evaluate(() => (window as any).finishRead());
    const download = await pending;
    const file = entriesOf(readFileSync((await download.path())!));
    const build = json(file.get('build/build.json'));
    assert.equal(started.filter(isCompiler).length, 0);
    assert.equal(build.document.nodes.filter1.values.resonance, resonance);
    assert.equal(build.processor.hash, pad.hash);
    assert.deepEqual(file.get('build/processor.wasm'), pad.wasm);
    assert.deepEqual(errors, []);
    await page.close();
  });

  it('names the download and its contents alike when the work is renamed during export', async () => {
    const { page, errors } = await openKit(h);
    await waitCompiled(page);
    const name = page.getByTestId('patch-name');
    await page.route('**/player/manifest.json', async route => {
      await name.fill('New title');
      await name.press('Tab');
      await route.continue();
    });
    await page.getByTestId('patch-menu').click();
    const [download] = await Promise.all([
      page.waitForEvent('download'),
      page.getByRole('button', { name: 'Export', exact: true }).click(),
    ]);
    assert.equal(await name.inputValue(), 'New title');
    const file = entriesOf(Array.from(readFileSync((await download.path())!)));
    assert.equal(json(file.get('work.json')).document.name, 'Bass');
    assert.equal(download.suggestedFilename(), 'Bass.denkit');
    assert.deepEqual(errors, []);
    await page.close();
  });

  it(
    'plays without den-kit from a static server, its code part from another origin; a moved control changes only the player',
    { timeout: 300000 },
    async () => {
      assert.ok(
        existsSync(join(kitRoot, 'dist/player/manifest.json')),
        'den-kit has no player build: run vp run build first',
      );
      const { page, errors } = await openKit(h);
      await waitCompiled(page);
      // The work's own font and picture.
      const font = Array.from(
        readFileSync(
          join(kitRoot, 'node_modules/@fontsource/caveat/files/caveat-latin-400-normal.woff2'),
        ),
      );
      const added = await page.evaluate(
        async ([font, logo]) => {
          const k = (window as any).__kit;
          const add = async (data: BlobPart, name: string, type: string) =>
            (await k.addAssetFile(new File([data], name, { type })))?.id;
          return [
            await add(new Uint8Array(font as number[]), 'title.woff2', 'font/woff2'),
            await add(logo as string, 'logo.svg', 'image/svg+xml'),
          ];
        },
        [font, LOGO] as const,
      );
      assert.deepEqual(added, ['assets/title.woff2', 'assets/logo.svg']);
      const placed = await page.evaluate(
        async ([part, logoPart, notesPart, notes]) => {
          const k = (window as any).__kit;
          // den-kit's own files (the controls list, the kit's behaviors) are not kept in the work.
          const files = Object.fromEntries(
            [...k.pod.wanted()].filter(
              ([p]: [string]) => !p.startsWith('src/kit/behaviors/') && p !== 'src/kit/controls.ts',
            ),
          );
          const result = k.commit([
            {
              op: 'setProjectFiles',
              files: {
                ...files,
                'src/parts/meter.ts': part,
                'src/parts/logo.ts': logoPart,
                'src/parts/notes.ts': notesPart,
                'assets/notes.json': notes,
              },
            },
            // A knob on the plugin that sets the filter's cutoff.
            {
              op: 'addNode',
              node: {
                id: 'cutknob',
                type: 'ui.knob',
                label: 'Cutoff',
                pos: { x: 400, y: 480 },
                panel: { x: 160, y: 20, w: 120, h: 140 },
                config: { min: 100, max: 2000, scale: 'linear', unit: 'Hz' },
                values: { value: 300 },
              },
            },
            {
              op: 'connect',
              from: { node: 'cutknob', port: 'out' },
              to: { node: 'cut1', port: 'hz' },
            },
            // A switch drawn with the work's picture.
            {
              op: 'addNode',
              node: {
                id: 'picswitch',
                type: 'ui.toggle',
                label: 'Pic',
                pos: { x: 400, y: 640 },
                panel: { x: 300, y: 20, w: 60, h: 60 },
                style: {
                  skin: {
                    name: 'image',
                    params: { off: 'assets/logo.svg', on: 'assets/logo.svg' },
                  },
                },
              },
            },
            {
              op: 'addElement',
              element: {
                id: 'meter1',
                kind: 'code',
                part: 'meter',
                rect: { x: 20, y: 20, w: 120, h: 80 },
                props: {},
              },
            },
            {
              op: 'addElement',
              element: {
                id: 'notes1',
                kind: 'code',
                part: 'notes',
                rect: { x: 20, y: 120, w: 120, h: 40 },
                props: {},
              },
            },
          ]);
          return { ok: result.ok, error: result.error?.message };
        },
        [METER, LOGO_PART, NOTES_PART, NOTES] as const,
      );
      assert.equal(placed.ok, true, placed.error);
      // The work file carries the playable build: the player, the compiled sound and the built code parts.
      const bytes = await exportBytes(page);
      const build = new Map(
        [...entriesOf(bytes)]
          .filter(([p]) => p.startsWith('build/'))
          .map(([p, d]) => [p.slice('build/'.length), d] as const),
      );
      for (const file of ['index.html', 'build.json', 'processor.js', 'processor.wasm'])
        assert.ok(build.has(file), `${file} in the build`);
      const parts = new Map(
        [...build]
          .filter(([p]) => p.startsWith('parts/'))
          .map(([p, d]) => [p.slice('parts/'.length), d] as const),
      );
      assert.ok(parts.has('index.html'), 'the code parts were built');
      const site = await serve(new Map([...build].filter(([p]) => !p.startsWith('parts/'))), {
        'cross-origin-opener-policy': 'same-origin',
        'cross-origin-embedder-policy': 'require-corp',
      });
      const partsSite = await serve(parts, {
        'cross-origin-resource-policy': 'cross-origin',
        'cross-origin-embedder-policy': 'require-corp',
      });
      const player = await h.browser.newPage();
      const playerErrors: string[] = [];
      player.on('pageerror', e => playerErrors.push(e.message));
      await player.goto(`${site}/index.html?parts=${encodeURIComponent(`${partsSite}/`)}`);
      await player.click('[data-testid=player-start]');
      await player.waitForFunction(
        () =>
          document.querySelector('[data-testid=player]')?.getAttribute('data-state') === 'playing',
        null,
        { timeout: 30000 },
      );
      // The work's font, under the families its screen and its CSS name it by.
      assert.ok(
        await player.evaluate(
          families =>
            families.every(family =>
              [...document.fonts].some(
                f => f.family.replace(/"/g, '') === family && f.status === 'loaded',
              ),
            ),
          assetFontFamilies('assets/title.woff2'),
        ),
        "the work's font is loaded",
      );
      // The switch's picture, from the build's files.
      await player.waitForFunction(
        () => {
          const toggle = document.querySelector('[data-widget=picswitch] dk-toggle');
          const img = toggle?.shadowRoot?.querySelector<HTMLImageElement>('img.off');
          return !!img && img.complete && img.naturalWidth > 0;
        },
        null,
        { timeout: 10000 },
      );
      // The code part runs, from its own origin.
      await player.waitForSelector('[data-element=meter1] [data-code-state=ready]', {
        timeout: 30000,
      });
      await player.waitForFunction(
        origin => [...document.querySelectorAll('iframe')].some(f => f.src.startsWith(origin)),
        partsSite,
      );
      // A code part reads a text file of the work's assets/ from the build.
      await player.waitForSelector('[data-element=notes1] [data-code-state=ready]', {
        timeout: 30000,
      });
      const notesFrame = player.frames().find(f => f.url().includes('part=notes'))!;
      await notesFrame.waitForFunction(() => !!document.getElementById('root')?.dataset.notes);
      assert.equal(
        await notesFrame.evaluate(() => document.getElementById('root')!.dataset.notes),
        NOTES,
      );
      // The computer keys play a note: the output moves.
      const peak = () =>
        player.evaluate(async () => {
          const a = (window as any).__player.engine.outAnalyser as AnalyserNode;
          const data = new Float32Array(a.fftSize);
          let max = 0;
          for (let i = 0; i < 10; i++) {
            a.getFloatTimeDomainData(data);
            for (const s of data) max = Math.max(max, Math.abs(s));
            await new Promise(r => setTimeout(r, 20));
          }
          return max;
        });
      await player.keyboard.down('a');
      await player.waitForTimeout(200);
      assert.ok((await peak()) > 0.001, 'a note sounds');
      await player.keyboard.up('a');
      // A note starts and stops with the keys while the person is using a code part.
      await notesFrame.click('#root');
      assert.ok(
        await player
          .locator('[data-element=notes1] iframe')
          .evaluate(el => el === document.activeElement),
      );
      await player.keyboard.down('s');
      await player.waitForFunction(() => (window as any).__player.engine.heldNotes.includes(50));
      await player.keyboard.up('s');
      await player.waitForFunction(() => (window as any).__player.engine.heldNotes.length === 0);
      // A control moved: the sound's value follows, the player's own state changes, the build does not.
      const before = await player.evaluate(() => (window as any).__player.values());
      const knob = player.locator('[data-widget=cutknob] dk-knob');
      await knob.focus();
      await player.keyboard.press('ArrowUp');
      await player.waitForFunction(
        b => JSON.stringify((window as any).__player.values()) !== b,
        JSON.stringify(before),
      );
      const manifest = await (await fetch(`${site}/build.json`)).text();
      assert.equal(manifest, new TextDecoder().decode(build.get('build.json')));
      // Opened without ?played=, the page reports its sound nowhere.
      assert.deepEqual(sent, []);
      await playShare(player, build);
      assert.deepEqual(playerErrors, []);
      assert.deepEqual(errors, []);
      await player.close();
      // Never from the player's own origin, where a part could reach the player.
      const same = await h.browser.newPage();
      await same.goto(`${site}/index.html?parts=${encodeURIComponent(`${site}/parts/`)}`);
      const status = await same.waitForSelector('[data-element=meter1] [data-testid=code-status]');
      assert.match((await status.textContent()) ?? '', /from another origin/);
      assert.equal(
        await same.evaluate(
          () => [...document.querySelectorAll('iframe')].filter(f => f.src).length,
        ),
        0,
      );
      await same.close();
      // An address nothing serves the parts from: the page says so, in its box and over the whole page.
      const wrong = await h.browser.newPage();
      await wrong.goto(`${site}/index.html?parts=${encodeURIComponent('http://127.0.0.1:1/')}`);
      await wrong.waitForSelector('[data-testid=player-parts-message]', { timeout: 20000 });
      assert.equal(
        await wrong.textContent('[data-testid=player-parts-message]'),
        "The code parts did not load from http://127.0.0.1:1/. Check that the build's parts/ folder is served there, then reload this page.",
      );
      assert.match(
        (await wrong.textContent('[data-element=meter1] [data-testid=code-status]')) ?? '',
        /did not load from http:\/\/127\.0\.0\.1:1\//,
      );
      await wrong.close();
      // No address: the whole page says what to do, not only the part's box, over the plugin window.
      const none = await h.browser.newPage();
      await none.goto(`${site}/index.html`);
      assert.equal(
        await none.textContent('[data-testid=player-parts-message]'),
        "To show the code parts, serve the build's parts/ folder from another origin and open this page with ?parts= and its address.",
      );
      await none.waitForSelector('[data-testid=player] .window');
      assert.equal(
        await none.evaluate(() => {
          const notice = document.querySelector('[data-testid=player-parts-message]')!;
          const box = notice.getBoundingClientRect();
          const top = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
          return !!top && notice.contains(top);
        }),
        true,
        'the notice shows above the plugin window',
      );
      await none.close();
      await page.close();
    },
  );

  it(
    'carries a live sound list from a batch import to the reopened work and its player',
    { timeout: 300000 },
    async () => {
      const { page, errors } = await openKit(h, { startScreen: true, start: false });
      await page.locator('[data-card=empty]').click();
      await waitCompiled(page);
      await page.getByTestId('assets-tab').click();
      const list = page.getByTestId('asset-panel');
      const file = (n: number) => ({
        name: `tone-${n}.wav`,
        mimeType: 'audio/wav',
        buffer: Buffer.from(toneWav(0.02, n * 4800)),
      });
      const eight = Array.from({ length: 8 }, (_, i) => file(i + 1));
      const picker = page.waitForEvent('filechooser');
      await list.getByTestId('asset-add').click();
      const chooser = await picker;
      assert.equal(chooser.isMultiple(), true);
      const accept = (await chooser.element().getAttribute('accept'))!.split(',');
      for (const ext of ['.wav', '.mp3', '.ogg', '.flac', '.m4a', '.ttf', 'image/png'])
        assert.ok(accept.includes(ext), ext);
      await chooser.setFiles(eight);
      const row = (n: number) => list.locator(`[data-asset="assets/tone-${n}.wav"]`);
      const sounds = () =>
        page.evaluate(() =>
          Object.values(window.__kit.doc.value.nodes)
            .filter(n => n.type === 'den.samplePlayer')
            .map(n => n.config.sound)
            .sort(),
        );
      await row(8).waitFor();
      assert.deepEqual(await sounds(), []);
      assert.equal(await list.locator('[data-asset]').count(), 8);
      await page.keyboard.press('Control+z');
      await row(8).waitFor({ state: 'detached' });
      assert.equal(await list.locator('[data-asset]').count(), 0);
      await page.keyboard.press('Control+Shift+z');
      await row(8).waitFor();
      for (const n of [1, 2])
        await list.getByRole('button', { name: 'Preview tone-' + n + '.wav' }).click();
      await row(1).click();
      await row(2).click({ modifiers: ['ControlOrMeta'] });
      const sound = page.getByTestId('sound-view');
      await row(1).dragTo(sound, { targetPosition: { x: 100, y: 110 } });
      const target = page.locator('.vue-flow__node:has(.title:text-is("tone-1"))');
      await target.waitFor();
      assert.deepEqual(await sounds(), ['assets/tone-1.wav', 'assets/tone-2.wav']);
      await page.keyboard.press('Control+z');
      assert.deepEqual(await sounds(), []);
      assert.equal(await list.locator('[data-asset]').count(), 8);
      await page.keyboard.press('Control+Shift+z');
      await row(3).dragTo(target);
      assert.deepEqual(await sounds(), ['assets/tone-2.wav', 'assets/tone-3.wav']);
      assert.equal(await list.locator('[data-asset]').count(), 8);

      // A part written without any file names can use the same code in the exported player.
      const part = `import { part } from '../kit';
export default part({ mount(root, kit) {
  let version = 0;
  const refresh = async () => {
    const pass = ++version;
    const sounds = await kit.assets.list({ type: 'audio' });
    if (sounds.some(s => !s.available || s.duration === null)) return;
    const rows = await Promise.all(sounds.map(async s => {
      const url = await kit.asset(s.path);
      const data = url && await (await fetch(url)).arrayBuffer();
      return [s.name, s.duration, data ? data.byteLength : 0];
    }));
    if (version === pass) root.textContent = JSON.stringify(rows);
  };
  void refresh();
  return kit.assets.onChange(refresh);
} });`;
      const placed = await page.evaluate(source => {
        const kit = window.__kit;
        const files = Object.fromEntries(
          [...kit.pod!.wanted()].filter(
            ([path]) => !path.startsWith('src/kit/behaviors/') && path !== 'src/kit/controls.ts',
          ),
        );
        const result = kit.commit([
          { op: 'setProjectFiles', files: { ...files, 'src/parts/sounds.ts': source } },
          {
            op: 'addElement',
            element: {
              id: 'sounds',
              kind: 'code',
              part: 'sounds',
              rect: { x: 0, y: 0, w: 320, h: 120 },
              props: {},
            },
          },
        ]);
        return result.ok ? null : result.error.message;
      }, part);
      assert.equal(placed, null);
      const check = async (p: Page, count: number) => {
        const root = p.frameLocator('[data-element=sounds] iframe').locator('#root');
        // Opening an imported work can swap its bundled frame for the local build.
        // Read one complete snapshot from whichever frame is current.
        const current = root.filter({
          hasText: 'tone-' + count + '.wav',
          hasNotText: 'tone-' + (count + 1) + '.wav',
        });
        const rows = JSON.parse((await current.textContent({ timeout: 90000 }))!);
        assert.equal(rows.length, count);
        for (let i = 1; i <= count; i++) {
          const [name, seconds, bytes] = rows[i - 1];
          assert.equal(name, file(i).name);
          assert.ok(Math.abs(seconds - i / 10) < 0.001);
          assert.equal(bytes, file(i).buffer.byteLength);
        }
      };
      await page.getByTestId('view-ui').click();
      await check(page, 8);
      await list.getByTestId('asset-input').setInputFiles(file(9));
      await check(page, 9);
      await page.keyboard.press('Control+z');
      await check(page, 8);

      const bytes = await exportBytes(page);
      const build = new Map<string, Uint8Array>();
      const parts = new Map<string, Uint8Array>();
      for (const [path, data] of entriesOf(bytes)) {
        if (path.startsWith('build/parts/')) parts.set(path.slice('build/parts/'.length), data);
        else if (path.startsWith('build/')) build.set(path.slice('build/'.length), data);
      }
      const site = await serve(build, ISOLATED);
      const partsSite = await serve(parts, {
        'cross-origin-resource-policy': 'cross-origin',
        'cross-origin-embedder-policy': 'require-corp',
      });
      const player = await h.browser.newPage();
      await player.goto(`${site}/index.html?parts=${encodeURIComponent(partsSite + '/')}`);
      await player.getByTestId('player-start').click();
      await check(player, 8);
      await player.close();
      const { page: other, errors: importErrors } = await openKit(h);
      await other.getByTestId('patch-menu').click();
      const choice = other.waitForEvent('filechooser');
      await other.getByTestId('menu-import').click();
      await (
        await choice
      ).setFiles({ name: 'tones.denkit', mimeType: 'application/zip', buffer: Buffer.from(bytes) });
      await other.waitForFunction(
        () => !window.__kit.importing.value && !!window.__kit.doc.value.ui.elements.sounds,
      );
      await other.getByTestId('view-ui').click();
      await check(other, 8);
      assert.deepEqual(importErrors, []);
      assert.deepEqual(errors, []);
      await other.close();
      await page.close();
    },
  );

  it('keeps the CSS font in the exported player and the reopened work when its asset is renamed', async () => {
    const { page } = await openKit(h, { startScreen: true, start: false });
    await page.getByTestId('start-screen').locator('[data-card=bass]').click();
    await page.getByTestId('view-ui').click();
    await page.getByTestId('plugin-edit').click();
    await page.getByTestId('assets-tab').click();
    await page.getByTestId('asset-input').setInputFiles({
      name: 'caveat.woff2',
      mimeType: 'font/woff2',
      buffer: readFileSync(
        join(kitRoot, 'node_modules/@fontsource/caveat/files/caveat-latin-400-normal.woff2'),
      ),
    });
    const name = page.locator('[data-testid=asset-detail] [data-field=name]');
    await name.waitFor();
    assert.ok(
      await page.evaluate(
        () =>
          (window as any).__kit.commit([
            { op: 'setPanelSize', width: 420, height: 120 },
            {
              op: 'addElement',
              element: {
                id: 'title',
                kind: 'text',
                text: 'Evening Session',
                rect: { x: 24, y: 20, w: 380, h: 80 },
                textStyle: { size: 40 },
              },
            },
          ]).ok,
      ),
    );
    await page.getByTestId('inspector-tab').click();
    const css = page.getByTestId('look-css');
    const rule =
      '[data-element=title] .text { font-family: "dk-asset-assets_caveat_woff2", monospace !important; }';
    await css.fill(rule);
    await page.getByTestId('assets-tab').click();
    await name.fill('hand');
    await name.press('Enter');
    await page.locator('[data-asset="assets/hand.woff2"]').waitFor();
    await name.blur();
    await page.keyboard.press('Control+z');
    await page.locator('[data-asset="assets/caveat.woff2"]').waitFor();
    assert.equal(await css.inputValue(), rule);
    await page.keyboard.press('Control+Shift+z');
    await page.locator('[data-asset="assets/hand.woff2"]').waitFor();

    await page.getByTestId('patch-menu').click();
    const [download] = await Promise.all([
      page.waitForEvent('download'),
      page.getByRole('button', { name: 'Export', exact: true }).click(),
    ]);
    const file = readFileSync((await download.path())!);
    const build = new Map(
      [...entriesOf(file)]
        .filter(([p]) => p.startsWith('build/'))
        .map(([p, d]) => [p.slice('build/'.length), d] as const),
    );
    const player = await h.browser.newPage();
    await player.goto(await serve(build, ISOLATED));
    await player.getByTestId('player-start').click();
    const widths = (p: Page) =>
      p.locator('[data-element=title] .text').evaluate(async el => {
        await document.fonts.load('40px Caveat', el.textContent!);
        await document.fonts.ready;
        const range = document.createRange();
        range.selectNodeContents(el);
        const width = () => range.getBoundingClientRect().width;
        const shown = width();
        const style = (el as HTMLElement).style;
        const original = style.cssText;
        style.setProperty('font-family', 'Caveat', 'important');
        const caveat = width();
        style.setProperty('font-family', 'monospace', 'important');
        const fallback = width();
        style.cssText = original;
        return { shown, caveat, fallback };
      });
    const inPlayer = await widths(player);
    assert.notEqual(inPlayer.caveat, inPlayer.fallback);
    assert.equal(inPlayer.shown, inPlayer.caveat);
    await player.close();

    const { page: reopened } = await openKit(h);
    await reopened.getByTestId('patch-menu').click();
    const [chooser] = await Promise.all([
      reopened.waitForEvent('filechooser'),
      reopened.getByTestId('menu-import').click(),
    ]);
    await chooser.setFiles({
      name: download.suggestedFilename(),
      mimeType: 'application/zip',
      buffer: file,
    });
    await reopened.getByTestId('view-ui').click();
    const inEditor = await widths(reopened);
    assert.notEqual(inEditor.caveat, inEditor.fallback);
    assert.equal(inEditor.shown, inEditor.caveat);
    await reopened.close();
    await page.close();
  });

  it(
    "keeps the player's own files: a work's assets named like them stay the work's, and the build plays",
    { timeout: 300000 },
    async () => {
      const manifest = JSON.parse(
        readFileSync(join(kitRoot, 'dist/player/manifest.json'), 'utf8'),
      ) as Record<string, { file: string; css?: string[] }>;
      const entry = manifest['player.html']!;
      const own = [entry.file, ...(entry.css ?? [])];
      const { page, errors } = await openKit(h);
      await waitCompiled(page);
      // An asset under each name of the player's script and style. A work keeps a file under a plain name
      // (assetName), which a name the build made is unless its hash ends in a character a name may not end in.
      const names = own.map(path => path.slice(path.lastIndexOf('/') + 1));
      const exported = await page.evaluate(async names => {
        const k = (window as any).__kit;
        const ids = [];
        for (const name of names)
          ids.push(
            (
              await k.addAssetFile(
                new File(['document.documentElement.dataset.fromAsset = "1";'], name, {
                  type: 'text/javascript',
                }),
              )
            )?.id,
          );
        const bytes = (await k.exportWork()) as Uint8Array;
        return { ids, bytes, toasts: k.toasts.value.map((t: { text: string }) => t.text) };
      }, names);
      assert.deepEqual(
        exported.ids,
        names.map(name => `assets/${assetName(name)}`),
      );
      assert.deepEqual(exported.toasts, []);
      const file = entriesOf(exported.bytes);
      const build = new Map(
        [...file]
          .filter(([p]) => p.startsWith('build/'))
          .map(([p, d]) => [p.slice('build/'.length), d] as const),
      );
      // The player's files are den-kit's, apart from every file of the work.
      for (const path of own) {
        const bytes = build.get(path);
        assert.ok(
          bytes && Buffer.from(bytes).equals(readFileSync(join(kitRoot, 'dist/player', path))),
          `${path} is the player's own (${bytes?.length} bytes)`,
        );
        assert.ok(path.startsWith(PLAYER_FOLDER), `${path} is in the player's folder`);
      }
      for (const id of exported.ids) assert.ok(build.has(id), `${id} is in the build`);
      const site = await serve(build, {});
      const player = await h.browser.newPage();
      await player.goto(`${site}/index.html`);
      await player.waitForSelector('[data-testid=player]', { timeout: 30000 });
      assert.equal(
        await player.evaluate(() => document.documentElement.dataset.fromAsset),
        undefined,
      );
      await player.close();
      assert.deepEqual(errors, []);
      await page.close();
    },
  );

  it(
    "is of the work as it was when the export started, edits made meanwhile in neither the record nor the build, has the record's document without its text files outside assets/, and plays the whole sound while the editor solos a part",
    { timeout: 300000 },
    async () => {
      const { page, errors } = await openKit(h);
      await waitCompiled(page);
      // A code part, a part of the sound soloed in the editor, then a change to what the solo leaves out.
      const soloed: string = await page.evaluate(async part => {
        const k = (window as any).__kit;
        const files = Object.fromEntries(
          [...k.pod.wanted()].filter(
            ([p]: [string]) => !p.startsWith('src/kit/behaviors/') && p !== 'src/kit/controls.ts',
          ),
        );
        if (
          !k.commit([{ op: 'setProjectFiles', files: { ...files, 'src/parts/meter.ts': part } }]).ok
        )
          throw new Error('the code part was not added');
        const made = k.commit([{ op: 'makePart', ids: ['cut1', 'filter1'], name: 'Tone' }]);
        k.setSolo([made.created[0]]);
        k.commit([{ op: 'setConfig', node: 'osc1', key: 'waveform', value: 'square' }]);
        return k.generated.value.hash;
      }, METER);
      await waitCompiled(page);
      const exported = await page.evaluate(async () => {
        const k = (window as any).__kit;
        const name = k.doc.value.name;
        const making = k.exportWork();
        k.commit([{ op: 'setName', name: 'Renamed while exporting' }]);
        const meter = k.doc.value.files['src/parts/meter.ts'].text;
        k.commit([
          { op: 'setProjectFiles', files: { 'src/parts/meter.ts': `// changed\n${meter}` } },
        ]);
        const bytes = (await making) as Uint8Array;
        return { name, bytes, toasts: k.toasts.value.map((t: { text: string }) => t.text) };
      });
      const file = entriesOf(exported.bytes);
      const record = json(file.get('work.json')).document;
      const manifest = json(file.get('build/build.json'));
      assert.equal(record.name, exported.name);
      assert.doesNotMatch(JSON.stringify(record), /\/\/ changed/);
      // The record keeps the work's text files; the build leaves out those outside assets/.
      for (const path of ['src/parts/meter.ts', 'package.json'])
        assert.equal(typeof record.files[path]?.text, 'string', `${path} in the record`);
      assert.deepEqual(
        Object.keys(manifest.document.files).filter(
          path => 'text' in manifest.document.files[path] && !path.startsWith('assets/'),
        ),
        [],
        'no text file outside assets/ in the build',
      );
      assert.deepEqual(manifest.document, withoutText(record));
      const read = parseDocument(record, catalog);
      assert.ok(read.ok);
      const whole = generate(read.doc, catalog).hash;
      assert.notEqual(whole, soloed);
      assert.equal(manifest.processor.hash, whole, "the build plays the record's whole sound");
      assert.equal(manifest.parts, false);
      assert.ok(![...file.keys()].some(p => p.startsWith('build/parts/')));
      assert.ok(
        exported.toasts.some((t: string) => /the project changed while it was made/.test(t)),
        JSON.stringify(exported.toasts),
      );
      // Exported again, with nothing changing meanwhile: the edits are in it, the code parts built from them.
      const again = entriesOf(await exportBytes(page));
      const record2 = json(again.get('work.json')).document;
      assert.equal(record2.name, 'Renamed while exporting');
      assert.match(JSON.stringify(record2), /\/\/ changed/);
      assert.deepEqual(json(again.get('build/build.json')).document, withoutText(record2));
      assert.ok(again.has('build/parts/index.html'), 'the code parts were built');
      assert.deepEqual(errors, []);
      await page.close();
    },
  );
  it('plays a Sampler whose gate was left on as the page starts', { timeout: 300000 }, async () => {
    const { page, errors } = await openKit(h);
    await waitCompiled(page);
    await page.click('[data-testid=desktop-settings-open]');
    await page.getByTestId('settings-sound').click();
    await page.getByRole('checkbox', { name: 'Clip output at ±0.98' }).uncheck();
    await page.getByRole('checkbox', { name: 'Mute runaway sound' }).uncheck();
    await page.keyboard.press('Escape');
    const placed = await page.evaluate(async wav => {
      const k = (window as any).__kit;
      await k.addAssetFile(new File([new Uint8Array(wav)], 'tone.wav', { type: 'audio/wav' }));
      const result = k.commit([
        {
          op: 'addNode',
          node: {
            id: 'smp',
            type: 'den.samplePlayer',
            config: { sound: 'assets/tone.wav', loop: true },
            values: { gate: true },
          },
        },
        { op: 'addNode', node: { type: 'kit.gain', id: 'louder', values: { gain: 4 } } },
        { op: 'connect', from: { node: 'smp', port: 'out' }, to: { node: 'louder', port: 'in' } },
        {
          op: 'connect',
          from: { node: 'louder', port: 'out' },
          to: { node: 'out1', port: 'right' },
          replace: true,
        },
        {
          op: 'connect',
          from: { node: 'louder', port: 'out' },
          to: { node: 'out1', port: 'left' },
          replace: true,
        },
      ]);
      return { ok: result.ok, error: result.error?.message };
    }, toneWav(0.5));
    assert.equal(placed.ok, true, placed.error);
    await waitCompiled(page);
    const build = new Map(
      [...entriesOf(await exportBytes(page))]
        .filter(([p]) => p.startsWith('build/') && !p.startsWith('build/parts/'))
        .map(([p, d]) => [p.slice('build/'.length), d] as const),
    );
    const manifest = json(build.get('build.json'));
    assert.deepEqual(manifest.output, { clip: false, mute: false });
    for (const legacy of [false, true]) {
      if (legacy) {
        delete manifest.output;
        build.set('build.json', new TextEncoder().encode(JSON.stringify(manifest)));
      }
      const site = await serve(build, {
        'cross-origin-opener-policy': 'same-origin',
        'cross-origin-embedder-policy': 'require-corp',
      });
      const player = await h.browser.newPage();
      await player.goto(`${site}/index.html`);
      await player.click('[data-testid=player-start]');
      await player.waitForFunction(
        () =>
          document.querySelector('[data-testid=player]')?.getAttribute('data-state') === 'playing',
        null,
        { timeout: 30000 },
      );
      assert.equal(await player.evaluate(() => (window as any).__player.values().smp_gate), 1);
      await player.evaluate(() => (window as any).__player.engine.settled());
      const peak = await player.evaluate(async () => {
        const analyser: AnalyserNode = (window as any).__player.engine.outAnalyser;
        const data = new Float32Array(analyser.fftSize);
        let peak = 0;
        const end = performance.now() + 1000;
        while (performance.now() < end) {
          analyser.getFloatTimeDomainData(data);
          for (const s of data) peak = Math.max(peak, Math.abs(s));
          await new Promise(r => setTimeout(r, 20));
        }
        return peak;
      });
      assert.ok(
        Math.abs(peak - (legacy ? 0.98 : 2)) < 0.02,
        `sample peak ${peak}, legacy: ${legacy}`,
      );
      assert.deepEqual(errors, []);
      await player.close();
    }
    await page.close();
  });

  it('exports the work without a truncated build when sizing a sound times out, then retries', async () => {
    const { page, errors } = await openKit(h);
    try {
      await waitCompiled(page);
      await page.clock.install();
      const wav = toneWav(0.5, 96000);
      await page.evaluate(async wav => {
        const k = (window as any).__kit;
        await k.addAssetFile(new File([new Uint8Array(wav)], 'slow.wav', { type: 'audio/wav' }));
        // The live sound starts this decode. Export needs the same length.
        const decode = OfflineAudioContext.prototype.decodeAudioData;
        OfflineAudioContext.prototype.decodeAudioData = () => {
          OfflineAudioContext.prototype.decodeAudioData = decode;
          (window as any).decoding = true;
          return new Promise<AudioBuffer>(() => {});
        };
        const result = k.commit([
          {
            op: 'addNode',
            node: { id: 'smp', type: 'den.samplePlayer', config: { sound: 'assets/slow.wav' } },
          },
          {
            op: 'connect',
            from: { node: 'smp', port: 'out' },
            to: { node: 'out1', port: 'left' },
            replace: true,
          },
        ]);
        if (!result.ok) throw new Error(result.error.message);
      }, wav);
      await page.waitForFunction(() => (window as any).decoding);
      const download = async (stall: boolean) => {
        await page.getByTestId('patch-menu').click();
        const file = page.waitForEvent('download');
        await page.getByRole('button', { name: 'Export', exact: true }).click();
        if (stall) await page.clock.fastForward(90_001);
        return entriesOf(readFileSync(await (await file).path()));
      };
      const first = await download(true);
      await page
        .getByTestId('toast')
        .filter({ hasText: /no playable build.*slow\.wav.*timed out/i })
        .waitFor();
      assert.ok(!first.has('build/build.json'));
      const hash = json(first.get('work.json')).document.files['assets/slow.wav'].hash;
      assert.deepEqual(first.get(`contents/${hash}`), new Uint8Array(wav));
      const retry = await download(false);
      assert.equal(
        json(retry.get('build/build.json')).processor.assetFrames['assets/slow.wav'],
        96000,
      );
      assert.deepEqual(errors, []);
    } finally {
      await page.close();
    }
  });

  it(
    'plays a sound longer than 1.4 s to its end, its Sampler sized as in the editor',
    { timeout: 300000 },
    async () => {
      const { page, errors } = await openKit(h);
      await waitCompiled(page);
      // Three seconds: silent for two, then a tone, so that only frames past 1.4 s are heard.
      const placed = await page.evaluate(
        async wav => {
          const k = (window as any).__kit;
          await k.addAssetFile(new File([new Uint8Array(wav)], 'long.wav', { type: 'audio/wav' }));
          const result = k.commit([
            {
              op: 'addNode',
              node: {
                id: 'smp',
                type: 'den.samplePlayer',
                config: { sound: 'assets/long.wav', loop: false },
                values: { gate: true },
              },
            },
            {
              op: 'connect',
              from: { node: 'smp', port: 'out' },
              to: { node: 'out1', port: 'left' },
              replace: true,
            },
          ]);
          return { ok: result.ok, error: result.error?.message };
        },
        toneWav(0.5, 144000, 96000),
      );
      assert.equal(placed.ok, true, placed.error);
      await waitCompiled(page);
      const build = new Map(
        [...entriesOf(await exportBytes(page))]
          .filter(([p]) => p.startsWith('build/') && !p.startsWith('build/parts/'))
          .map(([p, d]) => [p.slice('build/'.length), d] as const),
      );
      assert.deepEqual(json(build.get('build.json')).processor.assetFrames, {
        'assets/long.wav': 144000,
      });
      const site = await serve(build, {
        'cross-origin-opener-policy': 'same-origin',
        'cross-origin-embedder-policy': 'require-corp',
      });
      const player = await h.browser.newPage();
      await player.goto(`${site}/index.html`);
      // A device can suspend while the player is still decoding, then run again before the next click.
      await player.evaluate(() => {
        const decode = OfflineAudioContext.prototype.decodeAudioData;
        OfflineAudioContext.prototype.decodeAudioData = async function (data) {
          await new Promise<void>(resolve => ((window as any).continueDecode = resolve));
          return decode.call(this, data);
        };
      });
      await player.click('[data-testid=player-start]');
      await player.waitForFunction(() => !!(window as any).continueDecode);
      await player.evaluate(() => (window as any).__player.engine.ctx.suspend());
      await player.waitForSelector('[data-testid=player][data-state=ready]');
      await player.evaluate(async () => {
        await (window as any).__player.engine.ctx.resume();
        (window as any).continueDecode();
      });
      await player.waitForSelector('[data-testid=player][data-state=playing]');
      assert.equal(await player.evaluate(() => (window as any).__player.engine.hasNode), true);
      const peakAfter = (from: number, ms: number) =>
        player.evaluate(
          async ({ from, ms }) => {
            await new Promise(r => setTimeout(r, from));
            const analyser: AnalyserNode = (window as any).__player.engine.outAnalyser;
            const data = new Float32Array(analyser.fftSize);
            let peak = 0;
            const end = performance.now() + ms;
            while (performance.now() < end) {
              analyser.getFloatTimeDomainData(data);
              for (const s of data) peak = Math.max(peak, Math.abs(s));
              await new Promise(r => setTimeout(r, 20));
            }
            return peak;
          },
          { from, ms },
        );
      const tail = await peakAfter(2200, 400);
      assert.ok(tail > 0.1, `the tone past 1.4 s plays (peak ${tail})`);

      // The server sent the file, but the browser never finishes decoding it.
      await player.clock.install();
      await player.addInitScript(() => {
        OfflineAudioContext.prototype.decodeAudioData = () => {
          (window as any).decoding = true;
          return new Promise<AudioBuffer>(() => {});
        };
      });
      await player.reload();
      await player.getByTestId('player-start').click();
      await player.waitForFunction(() => (window as any).decoding);
      await player.clock.fastForward(90_001);
      await player
        .getByRole('alert')
        .filter({ hasText: /assets\/long.wav.*reload/i })
        .waitFor();
      assert.deepEqual(errors, []);
      await player.close();
      await page.close();
    },
  );
});

describe('the player page', () => {
  /** The starter's playable build (it has no code parts). */
  let build: Map<string, Uint8Array>;
  before(async () => {
    const { page } = await openKit(h);
    await waitCompiled(page);
    const file = entriesOf(await exportBytes(page));
    build = new Map(
      [...file]
        .filter(([p]) => p.startsWith('build/'))
        .map(([p, d]) => [p.slice('build/'.length), d] as const),
    );
    await page.close();
  });
  const waitPlaying = (player: Page) =>
    player.waitForFunction(
      () =>
        document.querySelector('[data-testid=player]')?.getAttribute('data-state') === 'playing',
      null,
      { timeout: 30000 },
    );
  /** The player page, its sound started. */
  async function playing(): Promise<Page> {
    const site = await serve(build, ISOLATED);
    const player = await h.browser.newPage();
    await player.goto(`${site}/index.html`);
    await player.click('[data-testid=player-start]');
    await waitPlaying(player);
    return player;
  }
  /** The loudest output sample over 200 ms. */
  const peak = (player: Page) =>
    player.evaluate(async () => {
      const a = (window as any).__player.engine.outAnalyser as AnalyserNode;
      const data = new Float32Array(a.fftSize);
      let max = 0;
      for (let i = 0; i < 10; i++) {
        a.getFloatTimeDomainData(data);
        for (const s of data) max = Math.max(max, Math.abs(s));
        await new Promise(r => setTimeout(r, 20));
      }
      return max;
    });
  /** The browser or device suspends the sound, as when another app takes the device. */
  async function suspend(player: Page) {
    await player.evaluate(() => (window as any).__player.engine.ctx.suspend());
    await player.waitForSelector('[data-testid=player-message]');
    assert.match(
      (await player.textContent('[data-testid=player-message]')) ?? '',
      /Click anywhere or press a key to resume\./,
    );
  }
  const resumed = (player: Page) =>
    player.waitForFunction(() => (window as any).__player.engine.ctx.state === 'running', null, {
      timeout: 10000,
    });

  it("starts the sound on a click anywhere on the page or a key press, showing the work's name and keys until then", async () => {
    const site = await serve(build, ISOLATED);
    const name: string = json(build.get('build.json')).document.name;
    const clicked = await h.browser.newPage();
    await clicked.goto(`${site}/index.html`);
    const start = await clicked.waitForSelector('[data-testid=player-start]', { timeout: 30000 });
    const text = (await start.textContent()) ?? '';
    assert.ok(text.includes(name), text);
    assert.match(text, /Click anywhere to play/);
    assert.match(text, /Then play with the keys A–K; Z and X change the octave\./);
    // A corner of the page, far from where a button would sit.
    await clicked.mouse.click(10, 10);
    await waitPlaying(clicked);
    await clicked.close();
    const pressed = await h.browser.newPage();
    await pressed.goto(`${site}/index.html`);
    await pressed.waitForSelector('[data-testid=player-start]', { timeout: 30000 });
    await pressed.keyboard.press('a');
    await waitPlaying(pressed);
    await pressed.close();
  });

  it('brings the sound back on a click anywhere or a key press after the browser or device suspends it', async () => {
    const player = await playing();
    await suspend(player);
    await player.mouse.click(10, 10);
    await resumed(player);
    await player.waitForSelector('[data-testid=player-message]', { state: 'detached' });
    // A note key brings the sound back and plays its note.
    await suspend(player);
    await player.keyboard.down('a');
    await resumed(player);
    assert.ok((await peak(player)) > 0.001, 'the note sounds');
    await player.keyboard.up('a');
    await player.close();
  });

  it("plays the computer keys in den-kit's octave and, after ⌘., shows how to resume until a note sounds", async () => {
    const player = await playing();
    const held = () => player.evaluate(() => (window as any).__player.engine.heldNotes);
    const stopped = player.getByText('Sound is stopped. Play a note, and it plays again.', {
      exact: true,
    });
    assert.equal(await stopped.isVisible(), false);
    // A is C3, as in den-kit; Z and X move an octave.
    await player.keyboard.down('a');
    assert.deepEqual(await held(), [48]);
    await player.keyboard.up('a');
    await player.keyboard.press('z');
    await player.keyboard.down('a');
    assert.deepEqual(await held(), [36]);
    await player.keyboard.up('a');
    await player.keyboard.press('x');
    // A held note stops on ⌘. (Ctrl+. here).
    await player.keyboard.down('s');
    assert.deepEqual(await held(), [50]);
    await player.keyboard.press('ControlOrMeta+Period');
    assert.deepEqual(await held(), []);
    await player.keyboard.up('s');
    assert.ok(await stopped.isVisible(), 'the page says how to bring the sound back');
    await player.mouse.click(10, 10);
    assert.ok(await stopped.isVisible(), 'a click leaves the sound stopped');
    await player.keyboard.down('a');
    assert.ok((await peak(player)) > 0.001, 'the next note sounds');
    assert.equal(await stopped.isVisible(), false);
    await player.keyboard.up('a');
    await player.close();
  });

  it('offers Click to play again after the audio device closes', async () => {
    const player = await playing();
    // The device goes away under the sound: the player did not close it.
    await player.evaluate(() => (window as any).__player.engine.ctx.close());
    await player.waitForSelector('[data-testid=player-start]');
    assert.equal(await player.textContent('[data-testid=player-message]'), 'Audio device closed.');
    await player.click('[data-testid=player-start]');
    await waitPlaying(player);
    await player.keyboard.down('a');
    assert.ok((await peak(player)) > 0.001, 'a note sounds');
    await player.keyboard.up('a');
    await player.close();
  });

  it("names the work's assets the server did not send, and plays the rest", async () => {
    const { page } = await openKit(h);
    await waitCompiled(page);
    // A short sound and a picture, in the work's files.
    const wav = new Uint8Array(44 + 800);
    const view = new DataView(wav.buffer);
    const text = (at: number, s: string) =>
      [...s].forEach((c, i) => view.setUint8(at + i, c.charCodeAt(0)));
    text(0, 'RIFF');
    view.setUint32(4, 36 + 800, true);
    text(8, 'WAVEfmt ');
    view.setUint32(16, 16, true);
    view.setUint16(20, 1, true);
    view.setUint16(22, 1, true);
    view.setUint32(24, 8000, true);
    view.setUint32(28, 16000, true);
    view.setUint16(32, 2, true);
    view.setUint16(34, 16, true);
    text(36, 'data');
    view.setUint32(40, 800, true);
    const exported = await page.evaluate(
      async ([wav, logo]) => {
        const k = (window as any).__kit;
        const add = async (data: BlobPart, name: string, type: string) =>
          (await k.addAssetFile(new File([data], name, { type })))?.id;
        const ids = [
          await add(new Uint8Array(wav as number[]), 'tone.wav', 'audio/wav'),
          await add(logo as string, 'logo.svg', 'image/svg+xml'),
        ];
        return { ids, bytes: (await k.exportWork()) as Uint8Array };
      },
      [Array.from(wav), LOGO] as const,
    );
    await page.close();
    assert.deepEqual(exported.ids, ['assets/tone.wav', 'assets/logo.svg']);
    const whole = new Map(
      [...entriesOf(exported.bytes)]
        .filter(([p]) => p.startsWith('build/'))
        .map(([p, d]) => [p.slice('build/'.length), d] as const),
    );
    const ready = (player: Page) =>
      player.waitForFunction(
        () =>
          document.querySelector('[data-testid=player]')?.getAttribute('data-state') === 'ready',
        null,
        { timeout: 30000 },
      );
    // Served whole: nothing to say, once the page has asked for both.
    const all = await h.browser.newPage();
    const fetched = new Set<string>();
    all.on('response', r => fetched.add(new URL(r.url()).pathname));
    await all.goto(`${await serve(whole, ISOLATED)}/index.html`);
    await ready(all);
    for (
      let i = 0;
      i < 200 && !(fetched.has('/assets/tone.wav') && fetched.has('/assets/logo.svg'));
      i++
    )
      await all.waitForTimeout(50);
    assert.ok(fetched.has('/assets/tone.wav') && fetched.has('/assets/logo.svg'), 'both asked for');
    await all.waitForTimeout(100);
    assert.equal(await all.locator('[data-testid=player-message]').count(), 0);
    await all.close();
    // A server that never answers for an asset holds back neither the rest nor the naming of one it did not send.
    const stalled = await h.browser.newPage();
    await stalled.goto(
      `${await serve(new Map([...whole].filter(([p]) => p !== 'assets/tone.wav')), ISOLATED, [
        'assets/logo.svg',
      ])}/index.html`,
    );
    await ready(stalled);
    await stalled.waitForSelector('[data-testid=player-message]');
    assert.equal(
      await stalled.textContent('[data-testid=player-message]'),
      'The server did not send assets/tone.wav, so the work plays without it. Put the whole build folder on the server, then reload this page.',
    );
    await stalled.click('[data-testid=player-start]');
    await waitPlaying(stalled);
    await stalled.close();
    // Served without them: the page names them, and the rest plays.
    const site = await serve(
      new Map([...whole].filter(([p]) => p !== 'assets/tone.wav' && p !== 'assets/logo.svg')),
      ISOLATED,
    );
    const player = await h.browser.newPage();
    await player.goto(`${site}/index.html`);
    await ready(player);
    const said =
      'The server did not send assets/logo.svg and assets/tone.wav, so the work plays without them. Put the whole build folder on the server, then reload this page.';
    // Each asset is checked on its own, and the message names each as its answer comes: wait for both.
    const message = player.locator('[data-testid=player-message]');
    for (let i = 0; i < 100 && (await message.textContent()) !== said; i++)
      await player.waitForTimeout(50);
    assert.equal(await message.textContent(), said);
    await player.click('[data-testid=player-start]');
    await waitPlaying(player);
    assert.equal(await player.textContent('[data-testid=player-message]'), said);
    await player.keyboard.down('a');
    await player.waitForTimeout(200);
    assert.ok((await peak(player)) > 0.001, 'a note sounds');
    await player.keyboard.up('a');
    await player.close();
  });

  it("plays with many of the work's assets left unanswered: their checks leave the connections to the sound", async () => {
    const { page } = await openKit(h);
    await waitCompiled(page);
    // More pictures than the browser opens connections to one server for.
    const exported = await page.evaluate(async logo => {
      const k = (window as any).__kit;
      const ids: string[] = [];
      for (let i = 0; i < 8; i++)
        ids.push(
          (await k.addAssetFile(new File([logo], `pic${i}.svg`, { type: 'image/svg+xml' })))?.id,
        );
      return { ids, bytes: (await k.exportWork()) as Uint8Array };
    }, LOGO);
    await page.close();
    assert.equal(exported.ids.length, 8);
    const whole = new Map(
      [...entriesOf(exported.bytes)]
        .filter(([p]) => p.startsWith('build/'))
        .map(([p, d]) => [p.slice('build/'.length), d] as const),
    );
    const player = await h.browser.newPage();
    await player.goto(`${await serve(whole, ISOLATED, exported.ids)}/index.html`);
    await player.waitForFunction(
      () => document.querySelector('[data-testid=player]')?.getAttribute('data-state') === 'ready',
      null,
      { timeout: 30000 },
    );
    await player.click('[data-testid=player-start]');
    await waitPlaying(player);
    await player.close();
  });

  it('shows a stopped download and a way back when the build never arrives', async () => {
    const site = await serve(build, ISOLATED);
    const player = await h.browser.newPage();
    await player.clock.install();
    await player.route('**/build.json', () => {});
    await player.goto(`${site}/index.html`);
    await player.getByTestId('player').waitFor();
    assert.ok(await player.getByRole('status').filter({ hasText: 'Loading work' }).isVisible());
    await player.clock.fastForward(60_001);
    await player
      .getByTestId('player-message')
      .filter({ hasText: /timed out.*reload/i })
      .waitFor();
    assert.equal(await player.getByTestId('player-start').count(), 0);
    await player.unrouteAll();
    await player.reload();
    await player.getByTestId('player-start').waitFor();
    await player.close();
  });

  it('says a build missing one of its files cannot be played, and what to do, instead of offering to play', async () => {
    const site = await serve(new Map([...build].filter(([p]) => p !== 'processor.wasm')), ISOLATED);
    const player = await h.browser.newPage();
    await player.goto(`${site}/index.html`);
    await player.waitForFunction(
      () =>
        document.querySelector('[data-testid=player]')?.getAttribute('data-state') !== 'loading',
      null,
      { timeout: 30000 },
    );
    assert.equal(await player.getAttribute('[data-testid=player]', 'data-state'), 'failed');
    assert.equal(
      await player.textContent('[data-testid=player-message]'),
      'This build cannot be played: the server did not send processor.wasm. Put the whole build folder on the server, then reload this page.',
    );
    assert.equal(await player.locator('[data-testid=player-start]').count(), 0);
    await player.close();
  });

  it('says the page needs https or localhost to play, instead of offering to play, on an origin the browser does not let play', async () => {
    const site = await serve(build, ISOLATED);
    const player = await h.browser.newPage();
    // As on a plain http address other than localhost, where the browser has no AudioWorklet.
    await player.addInitScript(() =>
      Object.defineProperty(window, 'isSecureContext', { value: false }),
    );
    await player.goto(`${site}/index.html`);
    await player.waitForFunction(
      () =>
        document.querySelector('[data-testid=player]')?.getAttribute('data-state') !== 'loading',
      null,
      { timeout: 30000 },
    );
    assert.equal(await player.getAttribute('[data-testid=player]', 'data-state'), 'failed');
    assert.equal(
      await player.textContent('[data-testid=player-message]'),
      'This page plays sound only over https or from localhost. Put the build folder on an https server, or open it from localhost, then reload this page.',
    );
    assert.equal(await player.locator('[data-testid=player-start]').count(), 0);
    // The work's screen still shows.
    await player.waitForSelector('[data-testid=player] .window');
    await player.close();
  });

  it('says how to open the page when its index.html is opened as a file', async () => {
    const folder = mkdtempSync(join(tmpdir(), 'den-kit-build-'));
    try {
      for (const [path, data] of build) {
        mkdirSync(dirname(join(folder, path)), { recursive: true });
        writeFileSync(join(folder, path), data);
      }
      const player = await h.browser.newPage();
      await player.goto(pathToFileURL(join(folder, 'index.html')).href);
      assert.equal(
        (await player.textContent('[data-testid=player-file]'))?.trim(),
        'This page plays only from a web server. Put the build folder on an https server, or serve it from localhost, then open its index.html there.',
      );
      await player.close();
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  });
});
