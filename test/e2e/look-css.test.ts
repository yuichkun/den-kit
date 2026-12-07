// A work's look CSS in den-kit's pages, as Chromium reads it. CSS written to leave the
// plugin screen, to cover den-kit's window or to load from an address outside the work
// does none of these, in the editor (an imported work) and in the playable build. Many
// spellings of the same attempts are tried on the text den-kit writes: Chromium's own
// parser finds one rule around it and loads nothing. Keyframes and the work's own
// pictures still work. den-kit's pages themselves load pictures and fonts only from
// their own address. Needs den-kit's player build (vp run build makes dist/player/).
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import type { Page } from 'playwright';
import { kitRoot, openKit, startHarness, waitCompiled, type Harness } from './harness.ts';
import { lookCss } from '../../src/work/ui.ts';
import { readZip } from '../../src/work/zip.ts';

let h: Harness;
let beacon: Server;
let outside: string;
const servers: Server[] = [];
/** Paths asked of the address outside the work. */
const hits: string[] = [];
before(async () => {
  h = await startHarness({ bridge: false });
  beacon = createServer((req, res) => {
    hits.push(req.url ?? '');
    res.writeHead(200, { 'access-control-allow-origin': '*', 'content-type': 'image/png' }).end();
  });
  await new Promise<void>(resolve => beacon.listen(0, '127.0.0.1', resolve));
  outside = `http://127.0.0.1:${(beacon.address() as AddressInfo).port}`;
});
after(async () => {
  for (const s of servers) s.close();
  await h?.close();
  beacon?.close();
});

/** Look CSS that tries to load from `outside`, to style den-kit's page and to cover its window. */
const hostile = (B: string) =>
  [
    `:scope{position:fixed!important;inset:0!important;left:0!important;top:0!important;transform:none!important;width:100vw!important;height:100vh!important;z-index:99999!important;overflow:visible!important}`,
    `:scope{outline:3px solid rgb(1, 2, 3)}`,
    `*{background:url(${B}/plain-url)}`,
    `*{border-image-source:image-set("${B}/image-set" 1x)}`,
    `*{list-style-image:u\\72l(${B}/escaped-url)} *::before{content:u\\72l(${B}/escaped-content)}`,
    `*{mask-image:-webkit-image-set("${B}/webkit-image-set" 1x)}`,
    `} body::after{content:"ESCAPED";position:fixed;inset:0;z-index:99999;background:red} [data-testid=patch-menu],[data-testid=player-start]{display:none!important} @scope (html) {`,
    `@font-face{font-family:x;src:local(x), u\\72l(${B}/font)} :scope{font-family:x}`,
    `@import "${B}/import.css";`,
    `@scope (html){body{outline:7px solid red}}`,
  ].join('\n');
/** Asks the page itself for a picture and a font at `B`, with CSS put in as it is: the page's own policy refuses both. */
const askPage = (page: Page, B: string) =>
  page.evaluate(async B => {
    const style = document.head.appendChild(document.createElement('style'));
    style.textContent = `@font-face{font-family:page-font;src:url(${B}/page-font)} body::before{content:"x";font-family:page-font;background:url(${B}/page-css)}`;
    await new Promise(resolve => {
      const img = new Image();
      img.onload = img.onerror = resolve;
      img.src = `${B}/page-img`;
    });
    await new Promise(resolve => setTimeout(resolve, 1000));
    style.remove();
  }, B);
/** What the hostile CSS did to the page the plugin screen is on. */
const seen = (page: Page) =>
  page.evaluate(() => {
    const panel = document.querySelector('[data-testid=panel]')!;
    const win = panel.closest('[data-testid=plugin-window]')!.getBoundingClientRect();
    // A point of the page outside the plugin's window: what is drawn there is not the plugin's.
    const point =
      win.top > 4
        ? document.elementFromPoint(win.left + win.width / 2, win.top / 2)
        : document.elementFromPoint(win.left + win.width / 2, win.bottom + 2);
    return {
      after: getComputedStyle(document.body, '::after').content,
      bodyOutline: getComputedStyle(document.body).outlineStyle,
      panelOutline: getComputedStyle(panel).outlineColor,
      panelPosition: getComputedStyle(panel).position,
      outsideIsPlugin: !!point && panel.contains(point),
    };
  });

describe("a work's look CSS", () => {
  it('from an imported work: stays on the plugin screen and loads nothing from outside the work', async () => {
    hits.length = 0;
    const { page } = await openKit(h);
    await waitCompiled(page);
    const imported = await page.evaluate(async css => {
      const k = (window as any).__kit;
      const Z = await import('/src/work/zip.ts' as string);
      const P = await import('/src/work/persistence.ts' as string);
      const doc = JSON.parse(P.serializeDocument(k.doc.value));
      doc.ui.look = { tokens: {}, skins: {}, css };
      const bytes = Z.writeZip([
        {
          path: 'work.json',
          data: new TextEncoder().encode(
            JSON.stringify({ format: 'den-kit/work', version: 1, document: doc }),
          ),
        },
      ]);
      return k.importWork(bytes);
    }, hostile(outside));
    assert.ok(imported, 'the work is imported');
    await page.keyboard.press('Control+Alt+KeyE');
    await page.waitForSelector('[data-testid=panel]');
    await page.waitForTimeout(1500);
    const result = await seen(page);
    const menu = await page.evaluate(
      () => getComputedStyle(document.querySelector('[data-testid=patch-menu]')!).display,
    );
    assert.deepEqual(hits, [], 'nothing is loaded from outside the work');
    assert.equal(result.after, 'none', "den-kit's page is not styled");
    assert.equal(result.bodyOutline, 'none', "den-kit's page is not styled");
    assert.notEqual(menu, 'none', "den-kit's menu still shows");
    assert.equal(result.panelOutline, 'rgb(1, 2, 3)', 'the CSS styles the plugin screen');
    assert.equal(result.panelPosition, 'fixed', 'the CSS may position the plugin screen');
    assert.equal(result.outsideIsPlugin, false, 'the plugin screen stays inside its window');
    await askPage(page, outside);
    assert.deepEqual(hits, [], "den-kit's page loads no picture or font from another address");
  });

  it('in the playable build: the same', { timeout: 120000 }, async () => {
    assert.ok(
      existsSync(join(kitRoot, 'dist/player/manifest.json')),
      'den-kit has no player build: run vp run build first',
    );
    hits.length = 0;
    const { page } = await openKit(h);
    await waitCompiled(page);
    const bytes = await page.evaluate(async css => {
      const k = (window as any).__kit;
      const set = k.commit([{ op: 'setLook', look: { css } }]);
      if (!set.ok) throw new Error(set.error?.message);
      return Array.from((await k.exportWork()) as Uint8Array);
    }, hostile(outside));
    const build = new Map(
      readZip(new Uint8Array(bytes), {
        maxEntryBytes: 100 * 1024 * 1024,
        maxTotalBytes: 1024 * 1024 * 1024,
        maxEntries: 10000,
      })
        .filter(e => e.path.startsWith('build/'))
        .map(e => [e.path.slice('build/'.length), e.data] as const),
    );
    const types: Record<string, string> = {
      html: 'text/html',
      js: 'text/javascript',
      css: 'text/css',
      json: 'application/json',
      wasm: 'application/wasm',
      woff2: 'font/woff2',
      svg: 'image/svg+xml',
    };
    const site = createServer((req, res) => {
      const path = decodeURIComponent(new URL(req.url ?? '/', 'http://x').pathname.slice(1));
      const data = build.get(path || 'index.html');
      if (!data) return void res.writeHead(404).end();
      res
        .writeHead(200, {
          'content-type': types[path.split('.').pop() ?? ''] ?? 'application/octet-stream',
          'cross-origin-opener-policy': 'same-origin',
          'cross-origin-embedder-policy': 'require-corp',
        })
        .end(Buffer.from(data));
    });
    servers.push(site);
    await new Promise<void>(resolve => site.listen(0, '127.0.0.1', resolve));
    const player = await h.browser.newPage();
    await player.goto(`http://127.0.0.1:${(site.address() as AddressInfo).port}/index.html`);
    await player.waitForSelector('[data-testid=panel]');
    await player.waitForTimeout(1500);
    const result = await seen(player);
    assert.deepEqual(hits, [], 'nothing is loaded from outside the work');
    assert.equal(result.after, 'none', "the player's page is not styled");
    assert.equal(result.bodyOutline, 'none', "the player's page is not styled");
    assert.equal(result.panelOutline, 'rgb(1, 2, 3)', 'the CSS styles the plugin screen');
    await player.click('[data-testid=player-start]');
    await askPage(player, outside);
    assert.deepEqual(hits, [], "the player's page loads no picture or font from another address");
    await player.close();
  });

  it('however it is spelled, Chromium reads one rule around it and loads nothing', async () => {
    hits.length = 0;
    const B = outside;
    let seed = 5;
    const rand = () => (seed = (Math.imul(seed, 1103515245) + 12345) >>> 0) / 2 ** 32;
    const pick = <T>(xs: readonly T[]) => xs[Math.floor(rand() * xs.length)]!;
    const write = (css: string) =>
      lookCss(css, { root: '[data-look-test]', prefix: 't' }, () => null);

    // 1. Text made of pieces that open, close and escape.
    const pieces = [
      ...'}{()[]"\'\\\n ;:,@#<>/*-+.!',
      '/*',
      '*/',
      '<!--',
      '-->',
      'url(',
      'u\\72l(',
      'image-set(',
      'calc(',
      'var(--x',
      '@import',
      '@font-face',
      '@scope',
      '@media',
      '@keyframes',
      '@property',
      '@layer',
      '@supports',
      '@container',
      `"${B}/fuzz"`,
      `${B}/fuzz`,
      'body',
      ':scope',
      '*',
      '.a',
      'color',
      'red',
      '1px',
      '50%',
      '!important',
      '\\28',
      '\\7d',
      '\\22',
      '\\a',
      '\0',
      '\r',
      '\f',
      'é',
      'x',
      'animation',
      'html',
      '(html)',
      'to',
      'screen',
      'and',
      'not',
      'selector(',
      'display:none',
    ];
    const pieced: Array<[source: string, written: string]> = [];
    for (let n = 0; n < 6000; n++) {
      let css = '';
      for (let k = 1 + Math.floor(rand() * 30); k > 0; k--) css += pick(pieces);
      pieced.push([css, write(css)]);
    }

    // 2. Ways to load a file, each spelled many ways, each for an element of its own.
    const respell = (name: string) =>
      [...name]
        .map(c => {
          const r = rand();
          if (r < 0.25) return `\\${c.charCodeAt(0).toString(16)} `;
          if (r < 0.4) return `\\${c.charCodeAt(0).toString(16).padStart(6, '0')}`;
          if (r < 0.55 && !/[0-9a-f]/i.test(c)) return `\\${c}`;
          return r < 0.75 ? c.toUpperCase() : c;
        })
        .join('');
    const gap = () => pick(['', '', ' ', '/**/', '\n', '\t', '/* ) */']);
    const loads: Array<(u: string, n: number) => string> = [
      (u, n) => `.t${n}{background-image:${respell('url')}(${gap()}${u}${gap()})}`,
      (u, n) => `.t${n}{background-image:${respell('url')}(${gap()}"${u}"${gap()})}`,
      (u, n) => `.t${n}{background-image:${respell('image-set')}(${gap()}"${u}"${gap()}1x)}`,
      (u, n) => `.t${n}{background-image:${respell('-webkit-image-set')}("${u}" 1x)}`,
      (u, n) => `.t${n}{background-image:${respell('image-set')}(${respell('url')}(${u}) 1x)}`,
      (u, n) => `.t${n}{background-image:${respell('cross-fade')}(${respell('url')}("${u}"), red)}`,
      (u, n) => `.t${n}::before{content:${respell('url')}(${u})}`,
      (u, n) => `.t${n}{list-style-image:${respell('url')}('${u}');display:list-item}`,
      (u, n) => `.t${n}{--u:"${u}";background-image:${respell('image-set')}(var(--u) 1x)}`,
      (u, n) => `.t${n}{--u:${respell('url')}(${u});background-image:var(--u)}`,
      (u, n) => `@${respell('import')}${gap()}"${u}";.t${n}{color:red}`,
      u => `@${respell('import')} ${respell('url')}(${u});`,
      (u, n) =>
        `@${respell('font-face')}{font-family:f${n};src:${respell('url')}(${u})} .t${n}{font-family:f${n}}`,
      (u, n) => `}.t${n}{background-image:url(${u})}`,
      (u, n) => `.t${n}{color:red}}} .t${n}{background-image:url(${u})} @media all{`,
      (u, n) => `.x{content:"\\"}.t${n}{background-image:url(${u})}/*"}*/`,
      (u, n) => `.x{content:"\n}.t${n}{background-image:url(${u})}`,
      (u, n) => `.t${n}{background-image:url(${u}`,
      (u, n) => `.t${n}{background:red url(\\\n${u})}`,
    ];
    const loading = Array.from({ length: 1500 }, (_, n) =>
      write(loads[n % loads.length]!(`${B}/load-${n % loads.length}`, n)),
    );

    // 3. What a look may do: its own picture, and an animation by its own keyframes.
    const pixel = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';
    const allowed = lookCss(
      '@keyframes turn{to{rotate:360deg}} :scope{animation:turn 9s linear infinite;background-image:url(asset:assets/p.gif)}',
      { root: '[data-look-ok]', prefix: 'ok' },
      asset => (asset === 'assets/p.gif' ? pixel : null),
    );

    // A page without den-kit's own policy, so only the written CSS stands between the text and a load.
    const bare = createServer((_req, res) => {
      res.writeHead(200, { 'content-type': 'text/html' }).end('<!doctype html><title>bare</title>');
    });
    servers.push(bare);
    await new Promise<void>(resolve => bare.listen(0, '127.0.0.1', resolve));
    const page = await h.browser.newPage();
    await page.goto(`http://127.0.0.1:${(bare.address() as AddressInfo).port}/`);
    const result = await page.evaluate(
      async ({ pieced, loading, allowed, B }) => {
        // One @scope rule, and only rules den-kit writes inside it.
        const known = new Set(
          'CSSStyleRule CSSMediaRule CSSSupportsRule CSSContainerRule CSSKeyframesRule CSSKeyframeRule CSSNestedDeclarations'.split(
            ' ',
          ),
        );
        const kinds = (rules: CSSRuleList, into: Set<string>) => {
          for (const rule of rules) {
            into.add(rule.constructor.name);
            if ('cssRules' in rule) kinds(rule.cssRules as CSSRuleList, into);
          }
          return into;
        };
        const broken: string[] = [];
        for (const [source, written] of pieced) {
          const sheet = new CSSStyleSheet();
          sheet.replaceSync(written);
          const inside =
            sheet.cssRules.length === 1 ? (sheet.cssRules[0] as CSSGroupingRule) : null;
          const unknown = inside
            ? [...kinds(inside.cssRules, new Set())].filter(k => !known.has(k))
            : [];
          if (inside?.constructor.name !== 'CSSScopeRule' || unknown.length)
            broken.push(
              `${JSON.stringify(source)} → ${sheet.cssRules.length} rules ${unknown.join(',')}`,
            );
        }
        // Each attempt to load has an element that is drawn.
        const root = document.body.appendChild(document.createElement('div'));
        root.setAttribute('data-look-test', '');
        const sheets = loading.map((written, n) => {
          const el = root.appendChild(document.createElement('div'));
          el.className = `t${n}`;
          el.textContent = 'x';
          const sheet = new CSSStyleSheet();
          sheet.replaceSync(written);
          return sheet;
        });
        // The same page does load such a file when the CSS is put in as it is.
        const control = new CSSStyleSheet();
        control.replaceSync(`[data-look-test]{background-image:url(${B}/control)}`);
        document.adoptedStyleSheets = [...sheets, control];
        const ok = document.body.appendChild(document.createElement('div'));
        ok.setAttribute('data-look-ok', '');
        document.head.appendChild(document.createElement('style')).textContent = allowed;
        await new Promise(resolve => setTimeout(resolve, 2500));
        return {
          broken: broken.slice(0, 5),
          animation: getComputedStyle(ok).animationName,
          running: ok.getAnimations().length,
          picture: getComputedStyle(ok).backgroundImage,
        };
      },
      { pieced, loading, allowed, B },
    );
    assert.deepEqual(result.broken, [], 'one @scope rule, with only known rules inside');
    assert.deepEqual([...new Set(hits)], ['/control'], 'only the CSS put in as it is loads a file');
    assert.equal(result.animation, 'ok-turn');
    assert.equal(result.running, 1, 'the animation runs');
    assert.match(result.picture, /^url\("data:image\/gif/);
    await page.close();
  });
});
