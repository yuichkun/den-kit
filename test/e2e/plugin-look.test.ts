// Looking the plugin over in the browser, the way the AI does (and the
// person, with ✓ Check). The plugin is drawn off-screen for checks and shared
// links. The checks measure where things were drawn: text that does not fit,
// labels squeezed, words on a control, text too faint for what is behind it,
// canvases that fail. Every showcase work passes; a careless screen does not.
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { Page } from 'playwright';
import { openKit, startHarness, waitCompiled, type Harness } from './harness.ts';

const kit = (page: Page, fn: (k: any) => unknown): Promise<any> =>
  page.evaluate(`(${fn.toString()})(window.__kit)`);
interface Seen {
  issues: Array<{ code: string; ids: string[]; message: string; severity: string }>;
  png: number[];
  width: number;
  height: number;
  ms: number;
}
const look = (page: Page, picture = false): Promise<Seen> =>
  page.evaluate(async p => {
    const r = await (window as any).__kit.look({ picture: p });
    return { ...r, png: r.png ? Array.from(r.png.slice(0, 24)) : [] };
  }, picture);

let h: Harness;
before(async () => {
  h = await startHarness({ bridge: false });
});
after(async () => {
  await h?.close();
});

describe('looking the plugin over', () => {
  for (const stage of ['fonts', 'capture', 'PNG']) {
    it(`cancelling a link picture during ${stage} closes the plugin before the browser answers`, async () => {
      const { page, errors } = await openKit(h);
      await waitCompiled(page);
      const result = await page.evaluate(async stage => {
        const { sharePicture } = await import('/src/editor/share-picture.ts' as string);
        const k = (window as any).__kit;
        const controller = new AbortController();
        const frames = () => document.querySelectorAll('body > iframe').length;
        const before = frames();
        let closed = false;
        let encoded = false;
        const cancel = async () => {
          await Promise.resolve();
          const host = document.querySelector('[data-look-host]')!;
          controller.abort();
          closed = !host.isConnected && !host.childElementCount && frames() === before;
        };
        if (stage === 'fonts') Object.defineProperty(document.fonts, 'ready', { get: cancel });
        if (stage === 'capture') HTMLImageElement.prototype.decode = cancel;
        HTMLCanvasElement.prototype.toBlob = callback => {
          encoded = true;
          if (stage === 'PNG') void cancel().then(() => callback(new Blob()));
          else callback(new Blob());
        };
        const picture = sharePicture(k, k.doc.value, false, controller.signal);
        const stopped = await picture.then(
          () => false,
          (error: unknown) => error === controller.signal.reason,
        );
        return { closed, encoded, stopped };
      }, stage);
      assert.deepEqual(result, { closed: true, encoded: stage === 'PNG', stopped: true });
      assert.deepEqual(errors, []);
      await page.close();
    });
  }

  it('centres the plugin on a link card without the missing code part diagnostic', async () => {
    const { page, errors } = await openKit(h);
    await waitCompiled(page);
    const card = await page.evaluate(async () => {
      const { sharePicture } = await import('/src/editor/share-picture.ts' as string);
      const k = (window as any).__kit;
      const edit = k.commit([
        { op: 'setPanelSize', width: 420, height: 420 },
        {
          op: 'setLook',
          look: { tokens: { bg: '#123456' }, background: [{ kind: 'color', color: '#abcdef' }] },
        },
        {
          op: 'addElement',
          element: {
            kind: 'code',
            id: 'missing',
            part: 'missing',
            rect: { x: 20, y: 20, w: 380, h: 380 },
          },
        },
      ]);
      if (!edit.ok) throw new Error(edit.error.message);
      const png = await sharePicture(k, k.doc.value, false);
      const image = await createImageBitmap(new Blob([png], { type: 'image/png' }));
      const ctx = new OffscreenCanvas(image.width, image.height).getContext('2d')!;
      ctx.drawImage(image, 0, 0);
      const inset = (image.width - image.height) / 2;
      const inner = ctx.getImageData(inset + 2, 2, image.height - 4, image.height - 4);
      return {
        colours: new Set(new Uint32Array(inner.data.buffer)).size,
        panel: Array.from(inner.data.subarray(0, 4)),
        margin: [...ctx.getImageData(inset - 2, 2, 1, 1).data],
      };
    });
    assert.deepEqual(card, { colours: 1, panel: [171, 205, 239, 255], margin: [18, 52, 86, 255] });
    assert.equal(await page.locator('[data-look-host]').count(), 0);
    assert.deepEqual(errors, []);
    await page.close();
  });

  it('every showcase work: nothing that needs fixing, and a picture of the plugin at its size', async () => {
    const { page, errors } = await openKit(h);
    await waitCompiled(page);
    for (const id of [
      'acid',
      'supersaw',
      'tonic',
      'toy',
      'tapeecho',
      'duck',
      'lofi',
      'tide',
      'rain',
      'breath',
    ]) {
      await page.keyboard.press('Control+Alt+KeyN');
      await page.waitForSelector('[data-testid=start-screen]');
      await page.click(`[data-work=${id}]`);
      await page.waitForSelector('[data-testid=start-screen]', { state: 'detached' });
      const seen = await look(page, id === 'breath' || id === 'tide');
      assert.deepEqual(
        seen.issues.filter(i => i.severity === 'error').map(i => i.message),
        [],
        id,
      );
      if (id === 'breath' || id === 'tide') {
        const size = await kit(page, k => [k.doc.value.panel.width, k.doc.value.panel.height]);
        assert.deepEqual([seen.width, seen.height], size, `${id} picture size`);
        assert.deepEqual(seen.png.slice(0, 8), [137, 80, 78, 71, 13, 10, 26, 10], 'a PNG');
        // The PNG header says the same size.
        const w =
          (seen.png[16]! << 24) | (seen.png[17]! << 16) | (seen.png[18]! << 8) | seen.png[19]!;
        assert.equal(w, size[0]);
      }
    }
    assert.deepEqual(errors, []);
    await page.close();
  });

  it('a careless screen: what does not fit, what is squeezed, words on a control, faint text, a failing canvas — and ✓ Check shows it', async () => {
    const { page, errors } = await openKit(h);
    await waitCompiled(page);
    await kit(page, k =>
      k.commit([
        {
          op: 'addNode',
          node: {
            id: 'kl',
            type: 'ui.knob',
            label: 'An extremely long label',
            pos: { x: -300, y: 0 },
            panel: { x: 20, y: 20, w: 60, h: 90 },
            config: { min: 0.5, max: 8, scale: 'linear', unit: '' },
          },
        },
        {
          op: 'connect',
          from: { node: 'kl', port: 'out' },
          to: { node: 'filter1', port: 'resonance' },
        },
        {
          op: 'addElement',
          element: {
            id: 'over',
            kind: 'text',
            text: 'OVER THE KNOB',
            rect: { x: 4, y: 44, w: 120, h: 20 },
            textStyle: { size: 14, color: 'fg' },
          },
        },
        {
          op: 'addElement',
          element: {
            id: 'long',
            kind: 'text',
            text: 'This sentence is much too long for its little box',
            rect: { x: 200, y: 20, w: 90, h: 20 },
            textStyle: { size: 14 },
          },
        },
        {
          op: 'addElement',
          element: {
            id: 'faint',
            kind: 'text',
            text: 'Faint words',
            rect: { x: 340, y: 200, w: 200, h: 24 },
            textStyle: { size: 14, color: '#3a3a3a' },
          },
        },
        {
          op: 'addElement',
          element: {
            id: 'bad',
            kind: 'canvas',
            code: 'export default function draw() { throw new Error("no paint"); }',
            rect: { x: 380, y: 20, w: 120, h: 80 },
          },
        },
      ]),
    );
    const seen = await look(page);
    const has = (code: string, id: string) =>
      seen.issues.some(i => i.code === code && i.ids.includes(id));
    assert.ok(has('text-overflow', 'long'), JSON.stringify(seen.issues));
    assert.ok(has('squeezed', 'kl'), JSON.stringify(seen.issues));
    assert.ok(has('overlap', 'over'), JSON.stringify(seen.issues));
    assert.ok(has('contrast', 'faint'), JSON.stringify(seen.issues));
    assert.ok(has('canvas-error', 'bad'), JSON.stringify(seen.issues));
    assert.match(seen.issues.find(i => i.code === 'canvas-error')!.message, /no paint/);
    assert.equal(
      seen.issues.find(i => i.code === 'contrast' && i.ids.includes('faint'))!.severity,
      'error',
    );
    // The same in the editor: ⌥⌘K in edit mode lists it; picking one selects what it is about.
    await page.keyboard.press('Control+Alt+KeyE');
    await page.waitForSelector('[data-testid=ui-view]');
    await page.keyboard.press('Control+KeyE');
    await page.waitForSelector('[data-testid=plugin-edit].active');
    await page.keyboard.press('Control+Alt+KeyK');
    await page.waitForSelector('[data-testid=plugin-checks] .issue[data-code=text-overflow]');
    assert.equal(
      await page.locator('[data-testid=plugin-checks] .issue').count(),
      seen.issues.length,
    );
    await page.click('[data-testid=plugin-checks] .issue[data-code=text-overflow]');
    assert.deepEqual(await kit(page, k => k.selection.value), ['long']);
    // Fixing it and checking again: that problem is gone.
    await kit(page, k =>
      k.commit([{ op: 'setRect', id: 'long', rect: { x: 120, y: 260, w: 460, h: 24 } }]),
    );
    await page.waitForSelector('[data-testid=plugin-checks] header:has-text("the plugin changed")');
    await page.click('[data-testid=plugin-checks] header button:has-text("Again")');
    await page.waitForFunction(
      () =>
        !document.querySelector('[data-testid=plugin-checks] .issue[data-code=text-overflow]') &&
        !document
          .querySelector('[data-testid=plugin-checks] header')
          ?.textContent?.includes('Looking'),
    );
    const header = async () =>
      (await page.locator('[data-testid=plugin-checks] header').textContent()) ?? '';
    const looked = () =>
      page.waitForFunction(
        () =>
          !document.querySelector('[data-look-host]') &&
          !document
            .querySelector('[data-testid=plugin-checks] header')
            ?.textContent?.includes('Looking'),
      );
    // An edit that lands while it looks (by hand, or by an AI request): the list says the plugin changed.
    await page.click('[data-testid=plugin-checks] header button:has-text("Again")');
    await page.waitForSelector('[data-testid=plugin-checks] header:has-text("Looking")');
    const editedWhileLooking = await page.evaluate(() => {
      const looking = document
        .querySelector('[data-testid=plugin-checks] header')
        ?.textContent?.includes('Looking');
      (window as any).__kit.commit([
        { op: 'setRect', id: 'long', rect: { x: 200, y: 20, w: 90, h: 20 } },
      ]);
      return looking;
    });
    assert.equal(editedWhileLooking, true);
    await looked();
    assert.match(await header(), /the plugin changed/);
    // ⌥⌘K again while it looks: the list is the latest look's, even when an earlier look ends after it
    // (the earlier one waits for the canvas, which is gone for the latest).
    await page.click('[data-testid=plugin-checks] header button:has-text("Again")');
    await page.waitForSelector('[data-testid=plugin-checks] header:has-text("Looking")');
    await kit(page, k => k.commit([{ op: 'removeElement', id: 'bad' }]));
    await page.keyboard.press('Control+Alt+KeyK');
    await looked();
    assert.doesNotMatch(await header(), /the plugin changed/);
    assert.equal(
      await page.locator('[data-testid=plugin-checks] .issue[data-code=canvas-error]').count(),
      0,
    );
    assert.equal(
      await page.locator('[data-testid=plugin-checks] .issue[data-code=text-overflow]').count(),
      1,
    );
    await page.keyboard.press('Escape');
    await page.waitForSelector('[data-testid=plugin-checks]', { state: 'detached' });
    assert.deepEqual(errors, []);
    await page.close();
  });

  it('another base theme: the controls fit their readouts to its fonts at once', async () => {
    const { page, errors } = await openKit(h);
    await waitCompiled(page);
    await kit(page, k =>
      k.commit([
        { op: 'setTheme', theme: 'graphite' },
        {
          op: 'addNode',
          node: {
            id: 'sHz',
            type: 'ui.slider',
            label: 'Cutoff',
            pos: { x: -300, y: 0 },
            panel: { x: 20, y: 20, w: 44, h: 160 },
            config: { min: 20, max: 20000, scale: 'log', unit: 'Hz', initial: 20 },
            values: { value: 20000 },
          },
        },
      ]),
    );
    await page.keyboard.press('Control+Alt+KeyE');
    await page.waitForSelector('[data-testid=ui-view] [data-widget=sHz] dk-slider');
    // Each readout against the room it has (a centred row is as wide as its text), after the page has drawn.
    const overflowing = () =>
      page.evaluate(async () => {
        await document.fonts.ready;
        await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
        return [...document.querySelectorAll('dk-slider')].flatMap(el =>
          [...el.shadowRoot!.querySelectorAll<HTMLElement>('.value')]
            .filter(
              row =>
                row.scrollWidth >
                Math.min(
                  row.clientWidth,
                  row.parentElement?.clientWidth ?? Infinity,
                  el.clientWidth,
                ) +
                  1,
            )
            .map(row => `"${row.textContent}" ${row.scrollWidth}px in ${el.clientWidth}px`),
        );
      });
    assert.deepEqual(await overflowing(), [], 'graphite');
    // The control's own text style, as the inspector's Label text sets it: bigger, in another font.
    await kit(page, k =>
      k.commit([{ op: 'setStyle', node: 'sHz', style: { textStyle: { size: 16, font: 'mono' } } }]),
    );
    assert.deepEqual(await overflowing(), [], 'its own text style');
    await kit(page, k => k.commit([{ op: 'setStyle', node: 'sHz', style: null }]));
    await page.selectOption('[data-testid=plugin-theme]', 'neon');
    assert.equal(await kit(page, k => k.doc.value.panel.theme), 'neon');
    assert.deepEqual(await overflowing(), [], 'neon');
    assert.deepEqual(errors, []);
    await page.close();
  });

  it('a stuck frame fails the check and a canvas that takes time to load passes', async () => {
    const { page, errors } = await openKit(h);
    await waitCompiled(page);
    await kit(page, k =>
      k.commit(
        [
          ['stuck', 'export default function draw() { while (true) {} }', 20],
          ['quick', 'export default function draw(ctx, f) { ctx.fillRect(0, 0, f.w, f.h); }', 200],
          ['slow', 'await new Promise(r => setTimeout(r, 4200)); export default () => {};', 380],
        ].map(([id, code, x]) => ({
          op: 'addElement',
          element: { id, kind: 'canvas', code, rect: { x, y: 20, w: 120, h: 80 } },
        })),
      ),
    );
    const seen = await look(page);
    const failing = seen.issues.filter(i => i.code === 'canvas-error');
    assert.deepEqual(
      failing.map(i => i.ids),
      [['stuck']],
      JSON.stringify(seen.issues),
    );
    assert.match(failing[0]!.message, /longer than 1\.5 s/);
    assert.deepEqual(errors, []);
    await page.close();
  });
});
