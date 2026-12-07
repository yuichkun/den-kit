// The web host as people open it: the build (`vp run build`) on web/server.ts, in
// Chromium. No AI bridge, pod or sandbox runs here, as none does where it is served.
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { chromium, type Page } from 'playwright';
import { webServer } from '../../web/server.ts';
import {
  chromiumPath,
  kitRoot,
  openKit,
  outputPeak,
  reloadKit,
  startAudio,
  waitCompiled,
  type Harness,
} from './harness.ts';

let h: Pick<Harness, 'browser' | 'url'>;
let server: Server;
/** A server at another address, and the paths the pages asked it for. */
let outside: Server;
let away = '';
const hits: string[] = [];
/** Every request the pages made, with its response status. */
const requests: Array<{ url: string; status: number }> = [];
before(async () => {
  const dist = join(kitRoot, 'dist');
  assert.ok(existsSync(join(dist, 'web.html')), 'den-kit has no build: run vp run build first');
  let handle: ReturnType<typeof webServer>;
  server = createServer((req, res) => handle(req, res));
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${(server.address() as { port: number }).port}/`;
  handle = webServer(dist, new URL(url).origin);
  const browser = await chromium.launch({
    executablePath: chromiumPath(),
    args: ['--no-sandbox', '--autoplay-policy=no-user-gesture-required'],
  });
  h = { browser, url };
  outside = createServer((req, res) => {
    hits.push(req.url ?? '');
    res.writeHead(200, {
      'content-type': 'text/javascript',
      'access-control-allow-origin': '*',
      'cross-origin-resource-policy': 'cross-origin',
    });
    res.end('export default 1;');
  });
  await new Promise<void>(resolve => outside.listen(0, '127.0.0.1', resolve));
  away = `http://127.0.0.1:${(outside.address() as { port: number }).port}`;
});
after(async () => {
  await h?.browser.close();
  await new Promise<void>(resolve => server.close(() => resolve()));
  await new Promise<void>(resolve => outside.close(() => resolve()));
});

// Run fn(window.__kit) in the page (fn is serialized; it must not close over test variables).
const kit = (page: Page, fn: (k: any) => unknown): Promise<any> =>
  page.evaluate(`(${fn.toString()})(window.__kit)`);
async function open() {
  const opened = await openKit(h as Harness, { start: false });
  opened.page.on('response', r => requests.push({ url: r.url(), status: r.status() }));
  await startAudio(opened.page);
  assert.equal((await waitCompiled(opened.page)).status, 'ok');
  return opened;
}

describe('the web host', () => {
  it('plays a work, and compiles a codebox under the policy its server sends', async () => {
    const { page, errors } = await open();
    const before = await kit(page, k => k.engine.currentHash);
    await kit(page, k =>
      k.commit([
        {
          op: 'addNode',
          node: {
            id: 'box1',
            type: 'kit.codebox',
            code: "import { defineSubgraph, type Node } from '@unworklet/core';\nexport default defineSubgraph(() => ({ tick(i: { in: Node<'f32'> }) { return { out: i.in.mul(0.5) }; } }));",
          },
        },
        { op: 'connect', from: { node: 'gain1', port: 'out' }, to: { node: 'box1', port: 'in' } },
        {
          op: 'connect',
          from: { node: 'box1', port: 'out' },
          to: { node: 'out1', port: 'left' },
          replace: true,
        },
      ]),
    );
    await page.waitForFunction(
      h0 => (window as unknown as { __kit: any }).__kit.engine.currentHash !== h0,
      before,
    );
    const status = await waitCompiled(page);
    assert.deepEqual(status.status, 'ok', status.message);
    await page.keyboard.down('a');
    assert.ok((await outputPeak(page)) > 0.005, 'a held key sounds');
    await page.keyboard.up('a');
    assert.deepEqual(errors, []);
    await page.close();
  });

  it('keeps the work in the browser and goes on from it after a reload', async () => {
    const { page } = await open();
    await kit(page, k =>
      k.commit([{ op: 'setConfig', node: 'osc1', key: 'waveform', value: 'sine' }]),
    );
    await kit(page, k => k.saveNow());
    await page.evaluate(() => sessionStorage.setItem('kit-e2e-keep', '1'));
    await reloadKit(page);
    await page.waitForFunction(() => (window as any).__kit !== undefined);
    assert.equal(await kit(page, k => k.doc.value.nodes.osc1.config.waveform), 'sine');
    await page.close();
  });

  it('exports a work file that carries its playable build', async () => {
    const { page } = await open();
    const size = await kit(page, async k => (await k.exportWork()).length);
    assert.deepEqual(await kit(page, k => k.toasts.value.map((t: any) => t.text)), []);
    assert.ok(size > 100_000, `the work file holds the player (${size} bytes)`);
    assert.ok(requests.some(r => r.url.endsWith('/player/manifest.json') && r.status === 200));
    await page.close();
  });

  it('loads pictures and fonts only from its own address and from memory, whatever CSS asks for', async () => {
    const { page } = await open();
    hits.length = 0;
    await page.evaluate(async away => {
      const style = document.head.appendChild(document.createElement('style'));
      style.textContent = `@font-face{font-family:page-font;src:url(${away}/page-font)} body::before{content:"x";font-family:page-font;background:url(${away}/page-css)}`;
      await new Promise(resolve => {
        const img = new Image();
        img.onload = img.onerror = resolve;
        img.src = `${away}/page-img`;
      });
      await new Promise(resolve => setTimeout(resolve, 1000));
      style.remove();
    }, away);
    assert.deepEqual(hits, []);
    await page.close();
  });

  it('draws a canvas whose code reaches no other server, under the policy its server sends', async () => {
    const { page } = await open();
    await page.keyboard.press('Control+Alt+KeyE');
    await page.waitForSelector('[data-testid=plugin-view]');
    await page.keyboard.press('Control+KeyE');
    await page.waitForSelector('[data-testid=plugin-edit].active');
    await page.keyboard.press('Shift+Space');
    await page.keyboard.type('canvas');
    await page.waitForSelector('[data-testid=insert-menu] .item.current[data-insert=canvas]');
    await page.keyboard.press('Enter');
    await page.waitForSelector('[data-element=canvas1] canvas');
    hits.length = 0;
    // The drawing code asks another server for a module: the worker's policy refuses it, and the canvas draws on.
    await page.evaluate(
      code => (window as any).__kit.commit([{ op: 'updateElement', id: 'canvas1', set: { code } }]),
      `import('${away}/from-canvas').catch(() => undefined);\nexport default function draw(ctx) { ctx.fillRect(0, 0, 4, 4); }`,
    );
    await page.waitForTimeout(1500);
    assert.equal(await page.locator('[data-element=canvas1] [data-canvas-error]').count(), 0);
    assert.deepEqual(hits, []);
    await page.close();
  });

  it('names the keys of its shortcuts as the system the browser runs on does', async () => {
    for (const [platform, name] of [
      ['Windows', 'Ctrl+Alt+E'],
      ['macOS', '⌥⌘E'],
    ]) {
      const { page } = await openKit(h as Harness, {
        start: false,
        initScript: `Object.defineProperty(navigator, 'userAgentData', { get: () => ({ platform: '${platform}' }) });`,
      });
      assert.equal(
        await page.getAttribute('[data-testid=view-patch]', 'title'),
        `Patch (${name} switches)`,
      );
      await page.close();
    }
  });

  it('offers no AI and no project tools, and asks no other server for anything', async () => {
    const { page } = await open();
    assert.equal(await kit(page, k => k.llm === null && k.bridge === null), true);
    await page.click('[data-testid=view-project]');
    assert.equal(
      await page.locator('[data-testid=pod-message]').innerText(),
      'Project tools are not available in the browser.',
    );
    await page.close();
    const origin = new URL(h.url).origin;
    assert.deepEqual(
      requests.filter(r => !r.url.startsWith(origin) && !/^(blob|data):/.test(r.url)),
      [],
    );
    assert.deepEqual(
      requests.filter(r => r.status >= 400),
      [],
    );
  });
});
