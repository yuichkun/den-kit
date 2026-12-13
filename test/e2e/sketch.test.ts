// In the page: the person picks up the pen (P), circles a knob and leaves a
// sticky note on the plugin, sends a request: the AI gets the marks in words
// (what each goes around) and the plugin re-drawn with the numbered marks; the
// marks wait, dimmed, while it works and go when it is done. ⌘Z while drawing
// takes back a mark, not an edit; Esc puts the pen down; a stylus draws where
// it touches nothing. On the patch, a box around a module attaches that module
// to an LLM request; an arrow goes with the patch drawn plainly.
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { instrumentSession } from '../fakes/instrument-session.ts';
import type { Page } from 'playwright';
import { openKit, savedRecord, startHarness, waitCompiled, type Harness } from './harness.ts';

const kit = (page: Page, fn: (k: any, arg: any) => unknown, arg?: unknown): Promise<any> =>
  page.evaluate(`(${fn.toString()})(window.__kit, ${JSON.stringify(arg ?? null)})`);
/** Send what is in the prompt and wait for the LLM request to end. */
async function send(page: Page, text: string, llm = false) {
  const before = await kit(page, k => k.requests.history.value.length);
  await page.keyboard.press('Control+k');
  if (text) await page.keyboard.type(text);
  await page.keyboard.press(llm ? 'Shift+Enter' : 'Enter');
  await page.waitForFunction(
    n => {
      const h = (window as any).__kit.requests.history.value;
      const o = h.at(-1);
      return h.length > n && o && !o.live && o.status !== 'thinking' && o.status !== 'working';
    },
    before,
    { timeout: 60000 },
  );
  return kit(page, k => k.requests.history.value.at(-1));
}
async function drag(page: Page, points: Array<[number, number]>) {
  await page.mouse.move(...points[0]!);
  await page.mouse.down();
  for (const p of points.slice(1)) await page.mouse.move(...p);
  await page.mouse.up();
}
const loop = (cx: number, cy: number, rx: number, ry: number) =>
  Array.from(
    { length: 33 },
    (_, i) =>
      [cx + rx * Math.cos((i / 32) * 2 * Math.PI), cy + ry * Math.sin((i / 32) * 2 * Math.PI)] as [
        number,
        number,
      ],
  );
const marks = (page: Page, view: string) => page.locator(`[data-ink=${view}] [data-mark]`);

let h: Harness;
let fixture: Awaited<ReturnType<typeof instrumentSession>>;
before(async () => {
  fixture = await instrumentSession();
  h = await startHarness({ runtime: fixture.host, localBrowser: true });
});
after(async () => {
  await h?.close();
  await fixture?.close();
});

describe('sketching for the AI', () => {
  it('lets Escape put down the pen after changing tabs without stopping the request', async () => {
    const { page, errors } = await openKit(h);
    await waitCompiled(page);
    await page.keyboard.press('Control+k');
    await page.getByTestId('ai-input').fill('slow please');
    await page.getByTestId('ai-input').press('Enter');
    await page.waitForFunction(() => window.__kit.llm?.busy.value);
    await page.getByTestId('view-plugin').click();
    await page.keyboard.press('p');
    await page.getByTestId('ink-bar').waitFor();
    await page.keyboard.press('Escape');
    await page.getByTestId('ink-bar').waitFor({ state: 'hidden' });
    assert.equal(await kit(page, k => k.llm.busy.value), true);
    await page.waitForFunction(() => !window.__kit.llm?.busy.value);
    assert.equal(await kit(page, k => k.requests.history.value.at(-1).status), 'applied');
    assert.deepEqual(errors, []);
    await page.close();
  });

  it('P picks up the pen without playing the note the key plays', async () => {
    const { page, errors } = await openKit(h);
    await waitCompiled(page);
    await page.keyboard.down('p');
    await page.waitForSelector('[data-testid=ink-bar]');
    assert.deepEqual(await kit(page, k => k.heldNotes.value), []);
    await page.keyboard.up('p');
    assert.deepEqual(errors, []);
    await page.close();
  });

  it(
    'circle a knob and leave a note on the plugin: the AI gets them in words and in a picture; the marks wait, then go',
    { timeout: 180000 },
    async () => {
      const { page, errors } = await openKit(h);
      await waitCompiled(page);
      await page.waitForFunction(
        () => {
          const state = (window as any).__kit.bridge.state.value;
          return state.connection === 'online' && state.runtime.state === 'ok';
        },
        null,
        {
          timeout: 30000,
        },
      );
      // A cutoff knob on the plugin (the inspector's UI column).
      await kit(page, k => k.select(['cut1']));
      await page.click('[data-expose=hz]');
      await page.click('[data-testid=view-plugin]');
      const knob = page.locator('[data-testid=plugin-view] [data-widget]').first();
      await knob.waitFor();
      const knobId = await knob.getAttribute('data-widget');
      const revision = await kit(page, k => k.doc.value.revision);
      // P picks up the pen; a loop around the knob.
      await page.keyboard.press('p');
      await page.waitForSelector('[data-testid=ink-bar]');
      assert.equal(await page.locator('[data-testid=ai-pen]').getAttribute('aria-pressed'), 'true');
      const kb = (await knob.boundingBox())!;
      await drag(
        page,
        loop(kb.x + kb.width / 2, kb.y + kb.height / 2, kb.width * 0.8, kb.height * 0.8),
      );
      // A stray stroke, taken back with ⌘Z (a mark, not an edit).
      await drag(page, [
        [kb.x + kb.width * 2, kb.y],
        [kb.x + kb.width * 2.5, kb.y + 20],
        [kb.x + kb.width * 3, kb.y],
      ]);
      assert.equal(await marks(page, 'plugin').count(), 2);
      await page.keyboard.press('Control+z');
      assert.equal(await marks(page, 'plugin').count(), 1);
      assert.equal(await kit(page, k => k.doc.value.revision), revision);
      // A yellow sticky note in empty space.
      await page.click('[data-testid=ink-bar] [data-color="#ffd166"]');
      await page.click('[data-testid=ink-bar] [data-tool=note]');
      const panel = (await page
        .locator('[data-testid=plugin-view] [data-testid=panel]')
        .boundingBox())!;
      await page.mouse.click(panel.x + panel.width * 0.6, panel.y + panel.height * 0.55);
      await page.waitForSelector('[data-testid=ink-note-input]');
      await page.keyboard.type('put a waveform here');
      await page.keyboard.press('Enter');
      assert.equal(await marks(page, 'plugin').count(), 2);
      assert.match(
        (await page.locator('[data-testid=ai-sketch-chip]').textContent())!,
        /2 marks in UI/,
      );
      // Esc puts the pen down; the marks stay.
      await page.keyboard.press('Escape');
      await page.waitForSelector('[data-testid=ink-bar]', { state: 'detached' });
      assert.equal(await marks(page, 'plugin').count(), 2);
      // Send: the marks wait (dimmed) while the AI works.
      const sending = send(page, 'sketch test');
      await page.waitForFunction(
        () => document.querySelectorAll('[data-ink=plugin] .mark.sent').length === 2,
        null,
        { timeout: 30000 },
      );
      const o = await sending;
      assert.equal(o.route, 'llm');
      assert.match(
        o.reply,
        /^pictures 1 \[image\/(png|jpeg) \d+\]; 2 marks: ① red pen loop around [a-z0-9]+ \(knob “[^”]+”\) \(x -?\d+, y -?\d+, \d+×\d+\) \| ② yellow sticky note “put a waveform here” in empty space \(x \d+, y \d+, \d+×\d+\)$/,
      );
      assert.ok(o.reply.includes(`around ${knobId} (knob`), o.reply);
      // What den-kit sent: the words, and the plugin re-drawn with the marks.
      const said = fixture.requests.at(-1)!;
      assert.match(
        said,
        /\[den-kit\] The person sketched on the plugin \(\d+×\d+ design pixels\); the marks are numbered on the picture \(the plugin re-drawn at its design size\):\n①/,
      );
      // den-kit's notes, the person's words and the picture, each an input of its own.
      const input = fixture.inputs.at(-1)!;
      assert.deepEqual(
        input.map(i => i.type),
        ['text', 'text', 'image'],
      );
      assert.match(input[0]!.text!, /^\[den-kit\]/);
      assert.equal(input[1]!.text, 'sketch test');
      assert.match(input[2]!.mime!, /^image\/(png|jpeg)$/);
      assert.ok(input[2]!.length! > 0);
      // Done: the marks go; the line says a sketch went with it.
      await page.waitForFunction(
        () => document.querySelectorAll('[data-ink=plugin] [data-mark]').length === 0,
      );
      assert.equal(await page.locator('[data-testid=ai-sketch-chip]').count(), 0);
      assert.match(
        (await page.locator('[data-testid=ai-line-sketch]').last().textContent())!,
        /2 marks in UI/,
      );
      assert.deepEqual(errors, []);
      assert.deepEqual(fixture.errors, []);
      await page.close();
    },
  );

  it(
    'a box attaches its module to a short LLM request; an arrow goes with a picture of the patch',
    { timeout: 180000 },
    async () => {
      const { page, errors } = await openKit(h);
      await waitCompiled(page);
      await page.waitForFunction(
        () => {
          const state = (window as any).__kit.bridge.state.value;
          return state.connection === 'online' && state.runtime.state === 'ok';
        },
        null,
        {
          timeout: 30000,
        },
      );
      await page.waitForSelector('[data-testid=patch-view] .vue-flow__node[data-id=filter1]');
      await kit(page, k => k.select([]));
      const revision = await kit(page, k => k.doc.value.revision);
      // The ✎ in the AI panel picks up the pen too; then the box tool.
      await page.click('[data-testid=ai-pen]');
      await page.click('[data-testid=ink-bar] [data-tool=rect]');
      const f = (await page.locator('.vue-flow__node[data-id=filter1]').boundingBox())!;
      await drag(page, [
        [f.x - 12, f.y - 12],
        [f.x + f.width / 2, f.y + f.height / 2],
        [f.x + f.width + 12, f.y + f.height + 12],
      ]);
      assert.equal(await marks(page, 'patch').count(), 1);
      const o = await send(page, 'brighter');
      assert.equal(o.status, 'applied');
      assert.equal(o.route, 'llm');
      assert.deepEqual(
        o.attached.map((a: { id: string }) => a.id),
        ['filter1'],
      );
      assert.ok(o.label, JSON.stringify(o));
      assert.ok((await kit(page, k => k.doc.value.revision)) > revision);
      await page.waitForFunction(
        () => document.querySelectorAll('[data-ink=patch] [data-mark]').length === 0,
      );
      // An arrow from the oscillator to the filter, straight to the LLM: the patch drawn plainly with the arrow.
      await page.keyboard.press('Escape');
      await page.keyboard.press('p');
      await page.click('[data-testid=ink-bar] [data-tool=arrow]');
      const osc = (await page.locator('.vue-flow__node[data-id=osc1]').boundingBox())!;
      const fl = (await page.locator('.vue-flow__node[data-id=filter1]').boundingBox())!;
      await drag(page, [
        [osc.x + osc.width / 2, osc.y + osc.height / 2],
        [(osc.x + fl.x) / 2 + 40, (osc.y + fl.y) / 2],
        [fl.x + fl.width / 2, fl.y + fl.height / 2],
      ]);
      await page.keyboard.press('Escape');
      const o2 = await send(page, 'sketch test: wire it like this', true);
      assert.match(
        o2.reply,
        /^pictures 1 \[image\/png \d+\]; 1 marks: ① red arrow from osc1 \([^)]+\) to filter1 \([^)]+\)$/,
      );
      const said = fixture.requests.at(-1)!;
      assert.match(
        said,
        /\[den-kit\] The person sketched on the patch; the marks are numbered on the picture \(the patch drawn plainly: modules as named boxes, cables as lines\):\n① red arrow/,
      );
      assert.deepEqual(errors, []);
      assert.deepEqual(fixture.errors, []);
      await page.close();
    },
  );

  it(
    'marks drawn on the patch and sent from the plugin are read on the modules as the patch drew them',
    { timeout: 120000 },
    async () => {
      const { page, errors } = await openKit(h);
      await waitCompiled(page);
      await page.waitForFunction(
        () => {
          const state = (window as any).__kit.bridge.state.value;
          return state.connection === 'online' && state.runtime.state === 'ok';
        },
        null,
        {
          timeout: 30000,
        },
      );
      await page.waitForSelector('[data-testid=patch-view] .vue-flow__node[data-id=fenv1]');
      await kit(page, k => k.select([]));
      // From the lower part of the voice input to the lower part of the filter envelope, which the patch draws large.
      const v = (await page.locator('.vue-flow__node[data-id=voice1]').boundingBox())!;
      const e = (await page.locator('.vue-flow__node[data-id=fenv1]').boundingBox())!;
      await page.keyboard.press('p');
      await page.click('[data-testid=ink-bar] [data-tool=arrow]');
      await drag(page, [
        [v.x + v.width / 2, v.y + v.height * 0.9],
        [(v.x + e.x + e.width) / 2, (v.y + e.y + e.height) / 2],
        [e.x + e.width / 2, e.y + e.height * 0.9],
      ]);
      await page.keyboard.press('Escape');
      await page.click('[data-testid=view-plugin]');
      await page.waitForSelector('[data-testid=plugin-view]');
      const o = await send(page, 'sketch test: wire it like this', true);
      assert.match(
        o.reply,
        /^pictures 1 \[image\/png \d+\]; 1 marks: ① red arrow from voice1 \(Voice In\) to fenv1 \(ADSR “Filter Env”\)$/,
      );
      assert.deepEqual(errors, []);
      assert.deepEqual(fixture.errors, []);
      await page.close();
    },
  );

  it(
    'on the patch, the letters of a note and a text zoom with their box, so what fit still fits',
    { timeout: 120000 },
    async () => {
      const { page, errors } = await openKit(h);
      await waitCompiled(page);
      const pane = (await page.locator('.vue-flow__pane').boundingBox())!;
      await page.keyboard.press('p');
      for (const [tool, x, words] of [
        ['note', 40, 'turn the cutoff down a bit and add reverb'],
        ['text', 320, 'louder here'],
      ] as const) {
        await page.click(`[data-testid=ink-bar] [data-tool=${tool}]`);
        await page.mouse.click(pane.x + x, pane.y + pane.height - 200);
        await page.waitForSelector('[data-testid=ink-note-input]');
        await page.keyboard.type(words);
        await page.keyboard.press('Enter');
      }
      await page.keyboard.press('Escape');
      // Each box on screen: its width, the size of its letters, and whether its words fit.
      const boxes = () =>
        page.locator('[data-ink=patch] .note').evaluateAll(els =>
          els.map(el => {
            const r = el.getBoundingClientRect();
            const scale = r.width / (el as HTMLElement).offsetWidth;
            return {
              width: r.width,
              letters: parseFloat(getComputedStyle(el).fontSize) * scale,
              fits: el.scrollHeight <= el.clientHeight + 1,
            };
          }),
        );
      const made = await boxes();
      assert.deepEqual(
        made.map(b => [Math.round(b.letters), b.fits]),
        [
          [15, true],
          [15, true],
        ],
        'made with 15 px letters that fit',
      );
      for (let i = 0; i < 3; i++) {
        await page.keyboard.press('Control+Minus');
        await page.waitForTimeout(400);
      }
      const zoomed = await boxes();
      zoomed.forEach((b, i) => {
        const was = made[i]!;
        assert.ok(b.width < was.width * 0.8, `the patch zoomed out: ${JSON.stringify(b)}`);
        assert.ok(
          Math.abs(b.letters / b.width / (was.letters / was.width) - 1) < 0.02,
          `letters in step with the box: ${JSON.stringify([was, b])}`,
        );
        assert.equal(b.fits, true, 'what fit still fits');
      });
      assert.deepEqual(errors, []);
      await page.close();
    },
  );

  it(
    'a stylus draws where it touches nothing and works as usual on a knob; the first time it says so; it can be turned off',
    { timeout: 120000 },
    async () => {
      const { page, errors } = await openKit(h);
      await waitCompiled(page);
      await kit(page, k => k.select(['cut1']));
      await page.click('[data-expose=hz]');
      await page.click('[data-testid=view-plugin]');
      await page.locator('[data-testid=plugin-view] [data-widget]').first().waitFor();
      // A pen stroke (Playwright's mouse is not a pen): down on the element, moves and up on the window.
      const pen = (selector: string, dx: number, dy: number) =>
        page.evaluate(
          ([sel, x, y]) => {
            const el = document.querySelector(sel as string)!;
            const r = el.getBoundingClientRect();
            const at = (k: number) => ({
              pointerType: 'pen',
              pointerId: 7,
              isPrimary: true,
              bubbles: true,
              cancelable: true,
              composed: true,
              clientX: r.left + 12 + (x as number) * k,
              clientY: r.top + 12 + (y as number) * k,
            });
            el.dispatchEvent(new PointerEvent('pointerdown', at(0)));
            for (let k = 1; k <= 6; k++)
              window.dispatchEvent(new PointerEvent('pointermove', at(k / 6)));
            window.dispatchEvent(new PointerEvent('pointerup', at(1)));
          },
          [selector, dx, dy],
        );
      await pen('[data-testid=plugin-view] [data-widget]', 30, 0);
      assert.equal(await marks(page, 'plugin').count(), 0, 'on a knob the pen is a pointer');
      await pen('[data-testid=plugin-view] [data-testid=panel]', 140, 50);
      assert.equal(await marks(page, 'plugin').count(), 1);
      assert.equal(
        await page.locator('[data-testid=toast]', { hasText: 'Your pen draws for the AI' }).count(),
        1,
      );
      await pen('[data-testid=plugin-view] [data-testid=panel]', 60, 90);
      assert.equal(
        await page.locator('[data-testid=toast]', { hasText: 'Your pen draws for the AI' }).count(),
        1,
        'said once',
      );
      assert.equal(await marks(page, 'plugin').count(), 2);
      // Off (the sketch bar's “stylus draws”): kept in the browser; the pen is only a pointer.
      await kit(page, k => {
        k.stylusDraws.value = false;
      });
      await pen('[data-testid=plugin-view] [data-testid=panel]', 80, 20);
      assert.equal(await marks(page, 'plugin').count(), 2);
      assert.equal(await savedRecord(page, 'den-kit:editor:stylus-draws', 'off'), 'off');
      assert.deepEqual(errors, []);
      await page.close();
    },
  );

  it(
    'from a blank plugin: a box and the corrected note reach the AI with nothing typed in the prompt',
    { timeout: 120000 },
    async () => {
      const { page, errors } = await openKit(h);
      await waitCompiled(page);
      await page.waitForFunction(
        () => {
          const state = (window as any).__kit.bridge.state.value;
          return state.connection === 'online' && state.runtime.state === 'ok';
        },
        null,
        {
          timeout: 30000,
        },
      );
      await page.click('[data-testid=view-plugin]');
      const panel = page.locator('[data-testid=plugin-view] [data-testid=panel]');
      await panel.waitFor();
      assert.equal(
        await page.locator('[data-testid=plugin-view] [data-item]').count(),
        0,
        'nothing on the plugin yet',
      );
      await page.keyboard.press('p');
      await page.click('[data-testid=ink-bar] [data-tool=rect]');
      const b = (await panel.boundingBox())!;
      await drag(page, [
        [b.x + b.width * 0.05, b.y + b.height * 0.1],
        [b.x + b.width * 0.3, b.y + b.height * 0.3],
        [b.x + b.width * 0.6, b.y + b.height * 0.55],
      ]);
      await page.click('[data-testid=ink-bar] [data-tool=note]');
      await page.mouse.click(b.x + b.width * 0.1, b.y + b.height * 0.2);
      await page.waitForSelector('[data-testid=ink-note-input]');
      await page.keyboard.type('small waveform here');
      await page.keyboard.press('Enter');
      await page.locator('[data-ink=plugin] [data-kind=note] .note').click();
      await page.getByTestId('ink-note-input').fill('big waveform here');
      await page.keyboard.press('Enter');
      await page.keyboard.press('Escape');
      const o = await send(page, '');
      assert.equal(o.text, 'Do what my sketch shows.');
      assert.match(
        o.reply,
        /^pictures 1 \[image\/png \d+\]; 2 marks: ① red box in empty space \(x \d+, y \d+, \d+×\d+\) \| ② red sticky note “big waveform here” in empty space \(x \d+, y \d+, \d+×\d+\)$/,
      );
      assert.deepEqual(errors, []);
      await page.close();
    },
  );

  it(
    'with the pen in hand the keys that edit the patch or the plugin do nothing; with it down they edit again',
    { timeout: 120000 },
    async () => {
      const { page, errors } = await openKit(h);
      await waitCompiled(page);
      await page.waitForSelector('[data-testid=patch-view] .vue-flow__node[data-id=filter1]');
      const held = [
        'ArrowRight',
        'Backspace',
        'Delete',
        'Tab',
        'Control+a',
        'Control+d',
        'Control+g',
      ];
      const look = () =>
        kit(page, k => ({ revision: k.doc.value.revision, selection: k.selection.value }));
      // The patch: filter1 stays selected under the pen.
      await kit(page, k => k.select(['filter1']));
      await page.keyboard.press('p');
      await page.waitForSelector('[data-testid=ink-bar]');
      const f = (await page.locator('.vue-flow__node[data-id=filter1]').boundingBox())!;
      await drag(page, [
        [f.x + f.width + 40, f.y + f.height + 40],
        [f.x + f.width + 120, f.y + f.height + 90],
      ]);
      assert.equal(await marks(page, 'patch').count(), 1);
      const patch = await look();
      assert.deepEqual(patch.selection, ['filter1']);
      for (const key of held) await page.keyboard.press(key);
      assert.deepEqual(await look(), patch);
      assert.equal(await page.locator('[data-testid=palette-search]').count(), 0);
      assert.equal(await marks(page, 'patch').count(), 1);
      // ⌘Z still takes back the mark, not an edit.
      await page.keyboard.press('Control+z');
      assert.equal(await marks(page, 'patch').count(), 0);
      assert.deepEqual(await look(), patch);
      await page.keyboard.press('Escape');
      await page.keyboard.press('Backspace');
      assert.equal(await kit(page, k => k.doc.value.nodes.filter1), undefined);
      // The plugin, in Edit mode: the cutoff's knob stays selected under the pen.
      await page.keyboard.press('Control+z');
      await kit(page, k => k.select(['cut1']));
      await page.click('[data-expose=hz]');
      await page.click('[data-testid=view-plugin]');
      await page.keyboard.press('Control+KeyE');
      await page.waitForSelector('[data-testid=plugin-edit].active');
      const knob: string = await kit(
        page,
        k => Object.values<any>(k.doc.value.nodes).find(n => n.panel)!.id,
      );
      await kit(page, (k, id) => k.select([id]), knob);
      await page.keyboard.press('p');
      await page.waitForSelector('[data-testid=ink-bar]');
      const plugin = await look();
      assert.deepEqual(plugin.selection, [knob]);
      for (const key of [...held, 'Alt+ArrowRight', 'Shift+Space', 'Control+]', 'Alt+a'])
        await page.keyboard.press(key);
      assert.deepEqual(await look(), plugin);
      assert.equal(await page.locator('[data-testid=insert-menu]').count(), 0);
      // Settings over the views keeps its keys: Tab moves through it, Esc closes it, the pen stays.
      await page.evaluate(() => window.dispatchEvent(new Event('den-kit:open-settings')));
      await page.waitForFunction(
        () => document.activeElement?.getAttribute('data-testid') === 'desktop-settings',
      );
      await page.keyboard.press('Tab');
      assert.equal(
        await page.evaluate(() => {
          const a = document.activeElement!;
          return (
            a.closest('[data-testid=desktop-settings]') !== null &&
            a.getAttribute('role') !== 'dialog'
          );
        }),
        true,
      );
      await page.keyboard.press('Escape');
      await page.waitForSelector('[data-testid=desktop-settings]', { state: 'detached' });
      assert.equal(await page.locator('[data-testid=ink-bar]').count(), 1);
      await page.keyboard.press('Escape');
      await page.keyboard.press('Backspace');
      assert.equal(await kit(page, (k, id) => k.doc.value.nodes[id].panel ?? null, knob), null);
      // The pen does not draw in Project. Tab still moves the focus there.
      await page.keyboard.press('p');
      await page.waitForSelector('[data-testid=ink-bar]');
      await page.click('[data-testid=view-project]');
      await page.waitForSelector('[data-testid=project-view]');
      assert.equal(await kit(page, k => k.inking.value), 'pen');
      await page.evaluate(() => ((window as any).__focused = document.activeElement));
      await page.keyboard.press('Tab');
      assert.equal(
        await page.evaluate(() => document.activeElement !== (window as any).__focused),
        true,
      );
      assert.deepEqual(errors, []);
      await page.close();
    },
  );

  it('with the pen in hand, a canvas opened with Enter keeps its keys: Tab moves through its buttons, Esc closes it', async () => {
    const { page, errors } = await openKit(h);
    await waitCompiled(page);
    await page.keyboard.press('Control+Alt+KeyE');
    await page.waitForSelector('[data-testid=plugin-view]');
    await page.keyboard.press('Control+KeyE');
    await page.waitForSelector('[data-testid=plugin-edit].active');
    await page.keyboard.press('Shift+Space');
    await page.keyboard.type('canvas');
    await page.waitForSelector('[data-testid=insert-menu] .item.current[data-insert=canvas]');
    await page.keyboard.press('Enter');
    await page.waitForSelector('[data-element=canvas1] canvas');
    await page.keyboard.press('p');
    await page.waitForSelector('[data-testid=ink-bar]');
    await page.keyboard.press('Enter');
    await page.waitForSelector('[data-testid=canvas-editor]');
    // Tab goes from Template to Close (Apply is off: there is nothing to apply).
    await page.focus('[data-testid=canvas-editor] header button:text-is("Template")');
    await page.keyboard.press('Tab');
    assert.deepEqual(
      await page.evaluate(() => {
        const a = document.activeElement!;
        return [a.textContent?.trim(), !!a.closest('[data-testid=canvas-editor]')];
      }),
      ['Close', true],
    );
    await page.keyboard.press('Escape');
    await page.waitForSelector('[data-testid=canvas-editor]', { state: 'detached' });
    assert.equal(await kit(page, k => k.inking.value), 'pen');
    assert.deepEqual(errors, []);
    await page.close();
  });

  it(
    'while drawing, ⌘Z takes back the last change to the sketch (a mark rubbed out comes back) and ⇧⌘Z puts it back',
    { timeout: 120000 },
    async () => {
      const { page, errors } = await openKit(h);
      await waitCompiled(page);
      await page.click('[data-testid=view-plugin]');
      const panel = page.locator('[data-testid=plugin-view] [data-testid=panel]');
      await panel.waitFor();
      const b = (await panel.boundingBox())!;
      const at = (x: number, y: number): [number, number] => [
        b.x + b.width * x,
        b.y + b.height * y,
      ];
      const kinds = () =>
        kit(page, k => k.marksHere('plugin').map((m: any) => `${m.kind}:${m.text ?? ''}`));
      const revision = await kit(page, k => k.doc.value.revision);
      await page.keyboard.press('p');
      await page.click('[data-testid=ink-bar] [data-tool=note]');
      await page.mouse.click(...at(0.1, 0.1));
      await page.waitForSelector('[data-testid=ink-note-input]');
      await page.keyboard.type('bigger knobs');
      await page.keyboard.press('Enter');
      await page.click('[data-testid=ink-bar] [data-tool=rect]');
      await drag(page, [at(0.5, 0.5), at(0.6, 0.6), at(0.7, 0.7)]);
      await page.click('[data-testid=ink-bar] [data-tool=arrow]');
      await drag(page, [at(0.4, 0.8), at(0.5, 0.85), at(0.6, 0.9)]);
      assert.deepEqual(await kinds(), ['note:bigger knobs', 'rect:', 'arrow:']);
      // Rub the note out by mistake: ⌘Z brings it back, and the arrow stays.
      await page.click('[data-testid=ink-bar] [data-tool=eraser]');
      const note = (await page.locator('[data-ink=plugin] [data-mark]').first().boundingBox())!;
      await page.mouse.click(note.x + note.width / 2, note.y + note.height / 2);
      assert.deepEqual(await kinds(), ['rect:', 'arrow:']);
      await page.keyboard.press('Control+z');
      assert.deepEqual(await kinds(), ['note:bigger knobs', 'rect:', 'arrow:']);
      // ⇧⌘Z rubs it out again; ⌘Z brings it back again.
      await page.keyboard.press('Control+Shift+z');
      assert.deepEqual(await kinds(), ['rect:', 'arrow:']);
      await page.keyboard.press('Control+z');
      // ⌘Z after drawing still takes the last mark back, and the ↶ does the same.
      await page.keyboard.press('Control+z');
      assert.deepEqual(await kinds(), ['note:bigger knobs', 'rect:']);
      await page.click('[data-testid=ink-undo]');
      assert.deepEqual(await kinds(), ['note:bigger knobs']);
      await page.keyboard.press('Control+Shift+z');
      assert.deepEqual(await kinds(), ['note:bigger knobs', 'rect:']);
      // 🗑 rubs everything out; ⌘Z brings it all back.
      await page.click('[data-testid=ink-clear]');
      assert.deepEqual(await kinds(), []);
      await page.keyboard.press('Control+z');
      assert.deepEqual(await kinds(), ['note:bigger knobs', 'rect:']);
      // A note put down and left empty is no change: ⌘Y still does the rubbing out again.
      await page.click('[data-testid=ink-bar] [data-tool=note]');
      await page.mouse.click(...at(0.8, 0.2));
      await page.waitForSelector('[data-testid=ink-note-input]');
      await page.keyboard.press('Escape');
      await page.waitForSelector('[data-testid=ink-note-input]', { state: 'detached' });
      assert.deepEqual(await kinds(), ['note:bigger knobs', 'rect:']);
      await page.keyboard.press('Control+y');
      assert.deepEqual(await kinds(), []);
      await page.keyboard.press('Control+z');
      assert.deepEqual(await kinds(), ['note:bigger knobs', 'rect:']);
      // None of it touched the work.
      assert.equal(await kit(page, k => k.doc.value.revision), revision);
      assert.deepEqual(errors, []);
      await page.close();
    },
  );

  it('undoing a starter leaves its sketch behind in the manual editor', async () => {
    const { page, errors } = await openKit(h);
    await waitCompiled(page);
    await kit(page, k => {
      k.loadStarter('percussion');
      k.addMark('plugin', {
        kind: 'note',
        color: '#ffff00',
        text: 'this sound',
        rect: { x: 20, y: 20, w: 100, h: 50 },
      });
    });
    assert.equal(await kit(page, k => k.unsentMarks('plugin').length), 1);
    await page.keyboard.press('Control+z');
    assert.equal(await kit(page, k => k.doc.value.name), 'Bass');
    assert.deepEqual(await kit(page, k => k.unsentMarks('plugin')), []);
    assert.deepEqual(errors, []);
    await page.close();
  });

  it('undoing a starter while preparing a sketch cancels the whole request', async () => {
    const { page, errors } = await openKit(h);
    await waitCompiled(page);
    await page.waitForFunction(() => (window as any).__kit.llm.ready);
    await kit(page, k => {
      k.loadStarter('percussion');
      k.addMark('plugin', {
        kind: 'note',
        color: '#ffff00',
        text: 'this sound',
        rect: { x: 20, y: 20, w: 100, h: 50 },
      });
      k.look = () =>
        new Promise(resolve => {
          k.finishPicture = resolve;
        });
    });
    await page.keyboard.press('Control+k');
    await page.keyboard.type('brighter');
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => !!(window as any).__kit.finishPicture);
    await kit(page, k => {
      k.undo();
      k.finishPicture(null);
    });
    await page.locator('.prompt-foot .ai-spinner').waitFor({ state: 'hidden' });
    assert.equal(await kit(page, k => k.doc.value.name), 'Bass');
    await page
      .getByText('The work changed while preparing the sketch. The request was not sent.')
      .waitFor();
    assert.equal(await page.getByTestId('ai-input').inputValue(), 'brighter');
    assert.deepEqual(await kit(page, k => k.requests.history.value.map((o: any) => o.text)), []);
    assert.deepEqual(errors, []);
    await page.close();
  });

  it(
    'Enter pressed again while the sketch is drawn for the AI sends it once',
    { timeout: 120000 },
    async () => {
      const { page, errors } = await openKit(h);
      await waitCompiled(page);
      await page.waitForFunction(
        () => {
          const state = (window as any).__kit.bridge.state.value;
          return state.connection === 'online' && state.runtime.state === 'ok';
        },
        null,
        {
          timeout: 30000,
        },
      );
      await page.click('[data-testid=view-plugin]');
      const panel = page.locator('[data-testid=plugin-view] [data-testid=panel]');
      await panel.waitFor();
      await page.keyboard.press('p');
      const b = (await panel.boundingBox())!;
      await drag(page, [
        [b.x + 50, b.y + 50],
        [b.x + 120, b.y + 80],
        [b.x + 200, b.y + 60],
      ]);
      await page.keyboard.press('Escape');
      const lines = await kit(page, k => k.requests.history.value.length);
      const steers = fixture.host.steers;
      await page.keyboard.press('Control+k');
      await page.keyboard.type('make it like this');
      await page.keyboard.press('Enter');
      await page.keyboard.press('Enter');
      await page.waitForFunction(
        n => {
          const h = (window as any).__kit.requests.history.value;
          return h.length > n && !h.some((o: any) => o.live);
        },
        lines,
        { timeout: 60000 },
      );
      const sent = await page.evaluate(
        n =>
          (window as any).__kit.requests.history.value
            .slice(n)
            .map((o: any) => [o.text, o.sketch?.parts.length]),
        lines,
      );
      assert.deepEqual(sent, [['make it like this', 1]]);
      assert.equal(fixture.host.steers, steers);
      assert.deepEqual(errors, []);
      await page.close();
    },
  );

  it(
    'drawing, undoing and redoing a plugin sketch leave the work intact and the sketch ready to send',
    { timeout: 120000 },
    async () => {
      const { page, errors } = await openKit(h);
      await waitCompiled(page);
      await page.click('[data-testid=view-plugin]');
      await page.click('[data-testid=plugin-edit]');
      const inspector = page.getByTestId('plugin-inspector');
      await inspector.waitFor();
      assert.equal(await inspector.getByText('Reference picture', { exact: true }).count(), 0);
      const before = await kit(page, k => k.doc.value);
      const panel = page.locator('[data-testid=plugin-view] [data-testid=panel]');
      await panel.waitFor();
      await page.keyboard.press('p');
      const b = (await panel.boundingBox())!;
      await drag(page, [
        [b.x + 40, b.y + 40],
        [b.x + b.width / 2, b.y + b.height / 2],
        [b.x + b.width - 40, b.y + 60],
      ]);
      assert.equal(await page.getByRole('button', { name: 'Lay under' }).count(), 0);
      assert.equal(await marks(page, 'plugin').count(), 1);
      await page.keyboard.press('Control+z');
      assert.equal(await marks(page, 'plugin').count(), 0);
      await page.keyboard.press('Control+Shift+z');
      assert.equal(await marks(page, 'plugin').count(), 1);
      await page.getByTestId('ink-done').click();
      assert.equal(await page.getByTestId('ink-bar').count(), 0);
      assert.equal(await kit(page, k => k.unsentMarks('plugin').length), 1);
      assert.equal(await page.getByTestId('ai-sketch-chip').count(), 1);
      assert.deepEqual(await kit(page, k => k.doc.value), before);
      assert.deepEqual(errors, []);
      await page.close();
    },
  );
});
