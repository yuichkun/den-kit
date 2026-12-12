// Manual sketches on the patch and plugin, including the reference picture.
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { Page } from 'playwright';
import { openKit, savedRecord, startHarness, waitCompiled, type Harness } from './harness.ts';

const kit = (page: Page, fn: (k: any, arg: any) => unknown, arg?: unknown): Promise<any> =>
  page.evaluate(`(${fn.toString()})(window.__kit, ${JSON.stringify(arg ?? null)})`);
async function drag(page: Page, points: Array<[number, number]>) {
  await page.mouse.move(...points[0]!);
  await page.mouse.down();
  for (const p of points.slice(1)) await page.mouse.move(...p);
  await page.mouse.up();
}
const marks = (page: Page, view: string) => page.locator(`[data-ink=${view}] [data-mark]`);

let h: Harness;
before(async () => {
  h = await startHarness();
});
after(async () => {
  await h?.close();
});

describe('sketching', () => {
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
      // On a view the pen does not draw on (the code), the keys are that view's: Tab moves the focus.
      await page.keyboard.press('p');
      await page.waitForSelector('[data-testid=ink-bar]');
      await page.click('[data-testid=view-code]');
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

  it(
    'a sketch laid under the plugin becomes the reference picture to build on',
    { timeout: 120000 },
    async () => {
      const { page, errors } = await openKit(h);
      await waitCompiled(page);
      await page.click('[data-testid=view-plugin]');
      const panel = page.locator('[data-testid=plugin-view] [data-testid=panel]');
      await panel.waitFor();
      await page.keyboard.press('p');
      const b = (await panel.boundingBox())!;
      await drag(page, [
        [b.x + 40, b.y + 40],
        [b.x + b.width / 2, b.y + b.height / 2],
        [b.x + b.width - 40, b.y + 60],
      ]);
      await page.click('[data-testid=ink-underlay]');
      await page.waitForSelector('[data-testid=underlay]');
      assert.equal(await page.locator('[data-testid=plugin-edit]').getAttribute('class'), 'active');
      assert.equal(await marks(page, 'plugin').count(), 0);
      assert.equal(await page.locator('[data-testid=ink-bar]').count(), 0);
      const underlay = await kit(page, k => ({
        u: k.doc.value.ui.underlay,
        name:
          k.doc.value.files[k.doc.value.ui.underlay?.asset] &&
          k.doc.value.ui.underlay?.asset.split('/').at(-1),
      }));
      assert.deepEqual(
        [underlay.u.visible, underlay.u.opacity, underlay.name],
        [true, 0.6, 'sketch.png'],
      );
      // One ⌘Z takes it all back: the picture, its file, and the marks it was drawn from.
      const files = () =>
        kit(page, k =>
          Object.keys(k.doc.value.files).filter((f: string) => f.startsWith('assets/')),
        );
      await page.keyboard.press('Control+z');
      await page.waitForSelector('[data-testid=underlay]', { state: 'detached' });
      assert.equal(await kit(page, k => k.doc.value.ui.underlay ?? null), null);
      assert.deepEqual(await files(), []);
      assert.equal(await marks(page, 'plugin').count(), 1);
      // ⇧⌘Z lays it under again, the marks rubbed out with it.
      await page.keyboard.press('Control+Shift+z');
      await page.waitForSelector('[data-testid=underlay]');
      assert.equal(await marks(page, 'plugin').count(), 0);
      assert.deepEqual(await files(), [underlay.u.asset]);
      assert.deepEqual(errors, []);
      await page.close();
    },
  );
});
