// Building a plugin screen by hand, in the browser. Adding things from the
// keyboard, editing text in place, aligning, grouping, stacking, copying, undo; pictures
// dropped onto the plugin become assets and travel inside an export, and a
// dropped sound becomes an asset for a Sampler; canvases
// draw, and a broken or endless one is stopped without taking the page down; a
// canvas that handles the mouse moves controls in one undo step per
// press; decorations never block the controls under them; the look and skins
// change from the inspector; the start screen starts a work in another work's look.
import { after, before, describe, it, type TestContext } from 'node:test';
import { instrumentSession } from '../fakes/instrument-session.ts';
import assert from 'node:assert/strict';
import type { Page } from 'playwright';
import { openKit, outputPeak, startHarness, waitCompiled, type Harness } from './harness.ts';

const kit = (page: Page, fn: (k: any) => unknown): Promise<any> =>
  page.evaluate(`(${fn.toString()})(window.__kit)`);
/** Lets the browser draw a few frames, so it updates what is under a resting mouse. */
const frames = (page: Page) =>
  page.evaluate(
    () =>
      new Promise<void>(r => {
        let n = 3;
        const tick = () => (--n ? requestAnimationFrame(tick) : r());
        requestAnimationFrame(tick);
      }),
  );
interface ElementInfo {
  id: string;
  kind: string;
  rect: { x: number; y: number; w: number; h: number };
  text?: string;
}
const els = (page: Page): Promise<ElementInfo[]> =>
  kit(page, k =>
    Object.values<any>(k.doc.value.ui.elements).map((e: any) => ({
      id: e.id,
      kind: e.kind,
      rect: e.rect,
      text: e.text,
    })),
  );
/** A 2×2 red PNG as bytes. */
const PNG =
  'iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAEUlEQVR42mP4z8DwH4QZYAwAR8oH+Rq28akAAAAASUVORK5CYII=';
/** A 10 ms mono WAV of silence (16-bit PCM at 48 kHz), as bytes. */
function silentWav(): number[] {
  const frames = 480;
  const view = new DataView(new ArrayBuffer(44 + frames * 2));
  const text = (at: number, s: string) =>
    [...s].forEach((c, i) => view.setUint8(at + i, c.charCodeAt(0)));
  text(0, 'RIFF');
  view.setUint32(4, 36 + frames * 2, true);
  text(8, 'WAVE');
  text(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, 48000, true);
  view.setUint32(28, 96000, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  text(36, 'data');
  view.setUint32(40, frames * 2, true);
  return Array.from(new Uint8Array(view.buffer));
}

async function openWithAI(t: TestContext) {
  const fixture = await instrumentSession();
  const host = await startHarness({ runtime: fixture.host, localBrowser: true });
  t.after(async () => {
    await host.close();
    await fixture.close();
  });
  return openKit(host);
}

let h: Harness;
before(async () => {
  h = await startHarness({ bridge: false, localBrowser: true });
});
after(async () => {
  await h?.close();
});

async function pluginEdit(page: Page) {
  await page.keyboard.press('Control+Alt+KeyE');
  await page.waitForSelector('[data-testid=plugin-view]');
  await page.keyboard.press('Control+KeyE');
  await page.waitForSelector('[data-testid=plugin-edit].active');
}

describe('building the plugin screen by hand', () => {
  it('picks a rotated rectangle where it is drawn, leaving the old area free', async () => {
    const { page, errors } = await openKit(h);
    await waitCompiled(page);
    await kit(page, k =>
      k.commit([
        {
          op: 'addElement',
          element: {
            id: 'bar1',
            kind: 'shape',
            shape: 'rect',
            rect: { x: 100, y: 150, w: 240, h: 32 },
            style: { rotate: 90 },
          },
        },
      ]),
    );
    await pluginEdit(page);
    const bar = (await page.locator('[data-element=bar1] .el-shape').boundingBox())!;
    assert.ok(bar.height > 7 * bar.width);
    assert.deepEqual(await page.locator('[data-shield=bar1]').boundingBox(), bar);
    const cx = bar.x + bar.width / 2,
      cy = bar.y + bar.height / 2;
    await page.mouse.click(cx, cy - bar.height / 3);
    assert.deepEqual(await kit(page, k => k.selection.value), ['bar1']);
    await page.mouse.click(cx + bar.height / 3, cy);
    assert.deepEqual(await kit(page, k => k.selection.value), []);
    assert.deepEqual(errors, []);
    await page.close();
  });

  it('selects and resizes a turned slider in its visible orientation', async () => {
    // At 1.5× zoom a 24 px drag adds exactly 16 design pixels.
    const zoom = 1.5;
    const width = 310 + 1 + 2 * 24 + 640 * zoom; // Inspector, divider, edit margins and plugin.
    const { page, errors } = await openKit(h, { viewport: { width, height: 1100 } });
    await waitCompiled(page);
    await kit(page, k =>
      k.commit([
        {
          op: 'addNode',
          node: {
            type: 'ui.slider',
            id: 'slider1',
            panel: { x: 100, y: 150, w: 240, h: 32 },
            style: { style: { rotate: 90 } },
          },
        },
        {
          op: 'addNode',
          node: { type: 'ui.knob', id: 'knob1', panel: { x: 320, y: 100, w: 84, h: 96 } },
        },
      ]),
    );
    await pluginEdit(page);
    const slider = page.locator('[data-widget=slider1]');
    const bar = (await slider.boundingBox())!;
    assert.deepEqual([bar.width, bar.height], [32 * zoom, 240 * zoom]);
    assert.deepEqual(await page.locator('[data-shield=slider1]').boundingBox(), bar);

    // The marquee touches only the top of the turned slider.
    await page.mouse.move(bar.x - 20, bar.y + bar.height / 8);
    await page.mouse.down();
    await page.mouse.move(bar.x + bar.width / 2, bar.y + bar.height / 4, { steps: 4 });
    await page.mouse.up();
    assert.deepEqual(await kit(page, k => k.selection.value), ['slider1']);
    await page.click('[data-shield=knob1]', { modifiers: ['Shift'] });
    const outline = (await page.locator('.sel-box').boundingBox())!;
    assert.ok(Math.abs(outline.y - bar.y) < 1 && Math.abs(outline.height - bar.height) < 1);

    // The slider's east handle now points down. Its opposite end stays put.
    await page.click('[data-shield=slider1]', { modifiers: ['Alt'] });
    await page.locator('[data-handle=e]').hover();
    await page.mouse.down();
    await page.mouse.move(bar.x + bar.width / 2, bar.y + bar.height + 24, { steps: 4 });
    await page.mouse.up();
    assert.deepEqual(await kit(page, k => k.doc.value.nodes.slider1.panel), {
      x: 92,
      y: 158,
      w: 256,
      h: 32,
    });
    const grown = (await slider.boundingBox())!;
    assert.deepEqual(grown, { ...bar, height: bar.height + 24 });
    assert.deepEqual(errors, []);
    await page.close();
  });

  it('keeps edit shortcuts working after Enter on a hidden text layer', async () => {
    const { page, errors } = await openKit(h);
    await waitCompiled(page);
    await kit(page, k =>
      k.commit([
        {
          op: 'addElement',
          element: {
            kind: 'text',
            id: 'text1',
            text: 'Hidden',
            hidden: true,
            rect: { x: 10, y: 20, w: 90, h: 30 },
          },
        },
        {
          op: 'addNode',
          node: { type: 'ui.knob', id: 'knob1', panel: { x: 100, y: 100, w: 84, h: 96 } },
        },
      ]),
    );
    await pluginEdit(page);
    await page.click('[data-layer=text1] .name');
    await page.keyboard.press('Enter');
    assert.equal(await page.locator('.text-edit').count(), 0);
    await page.click('[data-shield=knob1]');
    await page.keyboard.press('ArrowRight');
    assert.equal(await kit(page, k => k.doc.value.nodes.knob1.panel.x), 101);
    await page.keyboard.press('Delete');
    assert.equal(await kit(page, k => k.doc.value.nodes.knob1.panel), undefined);
    await page.keyboard.press('Shift+Space');
    await page.getByTestId('insert-menu').waitFor();
    assert.deepEqual(errors, []);
    await page.close();
  });

  it('leaves the Add menu and selection outline behind when switching to Play', async () => {
    const { page, errors } = await openKit(h);
    await waitCompiled(page);
    await kit(page, k =>
      k.commit(
        ['left', 'right'].map((id, i) => ({
          op: 'addNode',
          node: { type: 'ui.knob', id, panel: { x: 50 + 100 * i, y: 60, w: 84, h: 96 } },
        })),
      ),
    );
    await pluginEdit(page);
    await page.keyboard.press('ControlOrMeta+KeyA');
    await page.locator('.sel-box').waitFor();
    await page.getByTestId('plugin-add').click();
    const menu = page.getByTestId('insert-menu');
    await menu.waitFor();
    await page.getByTestId('plugin-play').click();
    assert.equal(await menu.count(), 0);
    assert.equal(await page.locator('.sel-box').count(), 0);
    await page.keyboard.press('Shift+Space');
    assert.equal(await menu.count(), 0);
    await page.getByTestId('plugin-edit').click();
    assert.equal(await menu.count(), 0);
    await page.keyboard.press('Shift+Space');
    await menu.waitFor();
    assert.deepEqual(errors, []);
    await page.close();
  });

  it('cancels an unfinished drag when switching to Play', async () => {
    const { page, errors } = await openKit(h);
    await waitCompiled(page);
    await kit(page, k =>
      k.commit([
        {
          op: 'addNode',
          node: { type: 'ui.knob', id: 'knob1', panel: { x: 100, y: 100, w: 84, h: 96 } },
        },
      ]),
    );
    await pluginEdit(page);
    const knob = page.locator('[data-widget=knob1]');
    // The toolbar can wrap differently in Play. Measure the knob within the panel,
    // and use its current screen position for each mouse action.
    const rect = () =>
      knob.evaluate((el: HTMLElement) => ({
        x: el.offsetLeft,
        y: el.offsetTop,
        w: el.offsetWidth,
        h: el.offsetHeight,
      }));
    const before = { x: 100, y: 100, w: 84, h: 96 };
    await frames(page);
    assert.deepEqual(await rect(), before);
    const box = (await knob.boundingBox())!;
    const x = box.x + box.width / 2,
      y = box.y + box.height / 2;
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + 60, y + 40, { steps: 4 });
    assert.notDeepEqual(await rect(), before);
    await page.keyboard.press('ControlOrMeta+KeyE');
    await page.waitForSelector('[data-testid=plugin-play].active');
    await page.mouse.up();
    await page.keyboard.press('ControlOrMeta+KeyE');
    await page.waitForSelector('[data-testid=plugin-edit].active');
    await frames(page);
    assert.deepEqual(await rect(), before);
    await knob.click();
    assert.deepEqual(await rect(), before);
    assert.deepEqual(await kit(page, k => k.doc.value.nodes.knob1.panel), before);
    assert.deepEqual(errors, []);
    await page.close();
  });

  it('fits a switch back onto a small panel using the size of a switch', async () => {
    const { page, errors } = await openKit(h);
    await waitCompiled(page);
    await kit(page, k =>
      k.commit([
        { op: 'setPanelSize', width: 128, height: 80 },
        { op: 'addNode', node: { id: 'toggle1', label: 'Mute', type: 'ui.toggle' } },
      ]),
    );
    await pluginEdit(page);
    await page.getByRole('button', { name: '+ Mute', exact: true }).click();
    assert.deepEqual(await kit(page, k => k.doc.value.nodes.toggle1.panel), {
      x: 16,
      y: 16,
      w: 90,
      h: 44,
    });
    assert.deepEqual(errors, []);
    await page.close();
  });

  it('returns a removed control to the first free space without covering another control', async () => {
    const { page, errors } = await openKit(h);
    await waitCompiled(page);
    await kit(page, k => k.select(['fenv1']));
    for (const port of ['attack', 'decay', 'sustain', 'release'])
      await page.click(`[data-expose=${port}]`);
    await pluginEdit(page);
    const panels = () =>
      kit(page, k => ['knob1', 'knob2', 'knob3', 'knob4'].map(id => k.doc.value.nodes[id].panel));
    const before = await panels();
    await page.click('[data-shield=knob1]');
    await page.keyboard.press('Delete');
    await page.getByRole('button', { name: '+ Filter Env Attack', exact: true }).click();
    assert.deepEqual(await panels(), before);

    // When all remaining space is taken, leave the control off the plugin.
    await page.click('[data-shield=knob4]');
    await page.keyboard.press('Delete');
    await kit(page, k => k.commit([{ op: 'setPanelSize', width: 308, height: 128 }]));
    const full = await panels();
    await page.getByRole('button', { name: '+ Filter Env Release', exact: true }).click();
    await page.waitForSelector('[data-testid=toast]:has-text("no free space")');
    assert.deepEqual(await panels(), full);
    assert.deepEqual(errors, []);
    await page.close();
  });

  it('adds, edits, aligns, groups, stacks and copies from the keyboard; every step undoes', async () => {
    const { page, errors } = await openKit(h);
    await waitCompiled(page);
    await pluginEdit(page);
    // Shift+Space adds: type to find, Enter to place; a new text opens for typing.
    await page.keyboard.press('Shift+Space');
    await page.waitForSelector('[data-testid=insert-menu]');
    await page.keyboard.type('text');
    await page.keyboard.press('Enter');
    await page.waitForSelector('.text-edit');
    await page.keyboard.press('ControlOrMeta+KeyA');
    await page.keyboard.type('Hello');
    await page.keyboard.press('Control+Enter');
    await page.waitForSelector('.text-edit', { state: 'detached' });
    let list = await els(page);
    assert.deepEqual(
      list.map(e => [e.kind, e.text]),
      [['text', 'Hello']],
    );
    assert.equal(await page.locator('[data-element=text1]').innerText(), 'Hello');
    for (const name of ['rect', 'ellip']) {
      await page.keyboard.press('Shift+Space');
      await page.keyboard.type(name);
      await page.keyboard.press('Enter');
      await page.waitForSelector('[data-testid=insert-menu]', { state: 'detached' });
    }
    list = await els(page);
    assert.deepEqual(
      list.map(e => e.kind),
      ['text', 'shape', 'shape'],
    );
    // Everything starts in the middle; spread them out with arrows (Shift: 10 px) and ⌥+arrows to resize.
    await page.click('[data-shield=shape2]');
    for (let i = 0; i < 12; i++) await page.keyboard.press('Shift+ArrowRight');
    await page.keyboard.press('Alt+ArrowDown');
    const shape2 = (await els(page)).find(e => e.id === 'shape2')!.rect;
    assert.deepEqual([shape2.x - list[2]!.rect.x, shape2.h - list[2]!.rect.h], [120, 1]);
    // ⌘A then ⌥A: all left edges line up; ⌘Z puts them back.
    await page.keyboard.press('Control+KeyA');
    await page.keyboard.press('Alt+KeyA');
    const lefts = new Set((await els(page)).map(e => e.rect.x));
    assert.equal(lefts.size, 1, JSON.stringify([...lefts]));
    await page.keyboard.press('Control+KeyZ');
    assert.ok(new Set((await els(page)).map(e => e.rect.x)).size > 1);
    // ⌘G groups: a click on one member selects them all; ⌥-click reaches inside; ⇧⌘G ungroups.
    await page.keyboard.press('Control+KeyA');
    await page.keyboard.press('Control+KeyG');
    const groups = await kit(page, k => k.doc.value.ui.groups);
    assert.equal(Object.keys(groups).length, 1);
    await page.keyboard.press('Escape');
    await page.click('[data-shield=shape2]'); // the one not covered by the others
    assert.equal(
      await kit(page, k => k.selection.value.length),
      (Object.values(groups)[0] as string[]).length,
    );
    await page.click('[data-shield=shape2]', { modifiers: ['Alt'] });
    assert.deepEqual(await kit(page, k => k.selection.value), ['shape2']);
    // Stacking: ⌥⌘[ to the back, ⌥⌘] to the front (shape2 starts in front).
    await page.keyboard.press('Control+Alt+BracketLeft');
    assert.equal(await kit(page, k => k.doc.value.ui.order[0]), 'shape2');
    await page.keyboard.press('Control+Alt+BracketRight');
    assert.equal(await kit(page, k => k.doc.value.ui.order.at(-1)), 'shape2');
    await page.keyboard.press('Control+Shift+KeyG');
    assert.deepEqual(await kit(page, k => k.doc.value.ui.groups), {});
    // ⌘C then ⌘V, and ⌘D, copy what is selected, each as one undo step; the copy becomes the selection.
    await page.click('[data-shield=shape2]');
    await page.keyboard.press('Control+KeyC');
    await page.keyboard.press('Control+KeyV');
    assert.equal((await els(page)).length, 4);
    await page.keyboard.press('Control+KeyD');
    list = await els(page);
    assert.equal(list.length, 5);
    const [copy, ...more] = await kit(page, k => k.selection.value);
    assert.deepEqual([more, list.find(e => e.id === copy)?.kind], [[], 'shape']);
    assert.ok(!['text1', 'shape1', 'shape2'].includes(copy), copy);
    await page.keyboard.press('Control+KeyZ');
    await page.keyboard.press('Control+KeyZ');
    assert.equal((await els(page)).length, 3);
    // Delete removes decorations; undo brings them back with their text.
    await page.keyboard.press('Control+KeyA');
    await page.keyboard.press('Delete');
    assert.equal((await els(page)).length, 0);
    await page.keyboard.press('Control+KeyZ');
    assert.equal((await els(page)).length, 3);
    assert.equal(await page.locator('[data-element=text1]').innerText(), 'Hello');
    assert.deepEqual(errors, []);
    await page.close();
  });

  it('Shift+Space adds the top match after typing, even with the mouse resting over the list; moving the mouse still picks a row', async () => {
    const { page, errors } = await openKit(h);
    await waitCompiled(page);
    await pluginEdit(page);
    await page.keyboard.press('Shift+Space');
    const menu = (await page.locator('[data-testid=insert-menu]').boundingBox())!;
    // The list opens in the middle of the plugin, where the mouse usually is.
    await page.mouse.move(menu.x + menu.width / 2, menu.y + menu.height * 0.3);
    const current = () => page.locator('.insert-menu .item.current').getAttribute('data-insert');
    let restedOnAnother = false;
    for (const c of 'knob') {
      await page.keyboard.type(c);
      await frames(page);
      assert.equal(
        await page.locator('.insert-menu .item').first().getAttribute('data-insert'),
        await current(),
        `after "${c}" the top row is chosen`,
      );
      // Only the chosen row is lit, also while another row is under the resting mouse.
      const rows = await page.evaluate(() => {
        const all = [...document.querySelectorAll<HTMLElement>('.insert-menu .item')];
        return {
          lit: all
            .filter(row => getComputedStyle(row).backgroundColor !== 'rgba(0, 0, 0, 0)')
            .map(row => row.dataset.insert),
          under: all.find(row => row.matches(':hover'))?.dataset.insert ?? null,
        };
      });
      assert.deepEqual(rows.lit, [await current()], `after "${c}" only the chosen row is lit`);
      restedOnAnother ||= rows.under !== null && rows.under !== (await current());
    }
    assert.ok(restedOnAnother, 'the mouse rested over a row that was not the chosen one');
    // A name that matches comes before a description that mentions it (the lamp's).
    assert.equal(await current(), 'knob');
    // Moving the mouse over a row chooses it.
    const second = (await page.locator('.insert-menu .item').nth(1).boundingBox())!;
    await page.mouse.move(second.x + 10, second.y + second.height / 2);
    assert.equal(
      await current(),
      await page.locator('.insert-menu .item').nth(1).getAttribute('data-insert'),
    );
    // Typing again goes back to the top row, and Enter adds it.
    await page.keyboard.press('Backspace');
    await page.keyboard.type('b');
    await frames(page);
    assert.equal(await current(), 'knob');
    const knobs = () =>
      kit(
        page,
        k => Object.values<any>(k.doc.value.nodes).filter((n: any) => n.type === 'ui.knob').length,
      );
    const n0 = await knobs();
    await page.keyboard.press('Enter');
    await page.waitForSelector('[data-testid=insert-menu]', { state: 'detached' });
    assert.equal(await knobs(), n0 + 1, 'Enter added a knob');
    assert.ok(!(await els(page)).some(e => e.kind === 'led'), 'no lamp was added');
    assert.deepEqual(errors, []);
    await page.close();
  });

  it('a sound file dropped on the plugin becomes an asset, and den-kit says where to use it', async () => {
    const { page, errors } = await openKit(h);
    await waitCompiled(page);
    await pluginEdit(page);
    await page.evaluate(wav => {
      const dt = new DataTransfer();
      dt.items.add(new File([Uint8Array.from(wav)], 'kick.wav', { type: 'audio/wav' }));
      document
        .querySelector('.stage')!
        .dispatchEvent(
          new DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true }),
        );
    }, silentWav());
    await page.waitForSelector('[data-testid=toast]:has-text("Sound")');
    assert.equal(
      await page.locator('[data-testid=toast]').innerText(),
      'Sound "kick.wav" added: pick it in a Sampler\'s Files, in the patch.',
    );
    assert.deepEqual(
      await kit(page, k => [
        Object.keys(k.doc.value.files).filter((p: string) => p.startsWith('assets/')),
        Object.keys(k.doc.value.ui.elements),
        Object.values<any>(k.doc.value.nodes).filter(n => n.type === 'den.samplePlayer').length,
      ]),
      [['assets/kick.wav'], [], 0],
    );
    assert.deepEqual(errors, []);
    await page.close();
  });

  it('a sound file the browser cannot read is refused with the reason, on the plugin and on the patch', async () => {
    const { page, errors } = await openKit(h);
    await waitCompiled(page);
    await pluginEdit(page);
    // A WAV's head with an encoding no browser reads: it would only ever play as silence.
    const broken = silentWav();
    broken[20] = 0x34;
    broken[21] = 0x12;
    await page.evaluate(wav => {
      const dt = new DataTransfer();
      dt.items.add(new File([Uint8Array.from(wav)], 'broken.wav', { type: 'audio/wav' }));
      document
        .querySelector('.stage')!
        .dispatchEvent(
          new DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true }),
        );
    }, broken);
    await page.waitForSelector('[data-testid=toast]:has-text("broken.wav")');
    assert.equal(
      await page.locator('[data-testid=toast]').innerText(),
      '"broken.wav" could not be read as sound (the file may be damaged).',
    );
    const samplers = await page.evaluate(
      async wav =>
        (window as any).__kit.addSamplers(
          [new File([Uint8Array.from(wav)], 'broken.wav', { type: 'audio/wav' })],
          { x: 0, y: 0 },
        ),
      broken,
    );
    assert.deepEqual(samplers, []);
    assert.deepEqual(
      await kit(page, k =>
        Object.keys(k.doc.value.files).filter((p: string) => p.startsWith('assets/')),
      ),
      [],
    );
    assert.deepEqual(errors, []);
    await page.close();
  });

  it('a dropped picture becomes an asset and an image; it travels inside an export and comes back on import', async () => {
    const { page, errors } = await openKit(h);
    await waitCompiled(page);
    await pluginEdit(page);
    const stage = await page.locator('.stage').boundingBox();
    await page.evaluate(
      ({ png, x, y }) => {
        const bytes = Uint8Array.from(atob(png), c => c.charCodeAt(0));
        const file = new File([bytes], 'dot.png', { type: 'image/png' });
        const dt = new DataTransfer();
        dt.items.add(file);
        const target = document.querySelector('.stage')!;
        target.dispatchEvent(
          new DragEvent('dragover', {
            dataTransfer: dt,
            clientX: x,
            clientY: y,
            bubbles: true,
            cancelable: true,
          }),
        );
        target.dispatchEvent(
          new DragEvent('drop', {
            dataTransfer: dt,
            clientX: x,
            clientY: y,
            bubbles: true,
            cancelable: true,
          }),
        );
      },
      { png: PNG, x: stage!.x + stage!.width / 2, y: stage!.y + stage!.height / 2 },
    );
    await page.waitForFunction(() =>
      Object.values((window as any).__kit.doc.value.ui.elements).some(
        (e: any) => e.kind === 'image',
      ),
    );
    const asset = await kit(
      page,
      k =>
        Object.entries<any>(k.doc.value.files)
          .filter(([p]) => p.startsWith('assets/'))
          .map(([id, f]) => ({
            id,
            name: id.split('/').at(-1),
            mime: f.type,
            width: f.width,
            height: f.height,
            source: f.source,
          }))[0],
    );
    assert.equal(asset.id, 'assets/dot.png');
    assert.deepEqual(
      [asset.name, asset.mime, asset.width, asset.height],
      ['dot.png', 'image/png', 2, 2],
    );
    await page.waitForFunction(() =>
      (document.querySelector('[data-kind=image] img') as HTMLImageElement | null)?.src.startsWith(
        'blob:',
      ),
    );
    // A damaged picture is refused with a reason, not kept as an empty gap.
    await page.evaluate(
      ({ x, y }) => {
        const broken = Uint8Array.from(
          atob(
            'iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAFElEQVR4nGP8z8DwnwEJMDGgAQAj8wED/vOZ2gAAAABJRU5ErkJggg==',
          ),
          c => c.charCodeAt(0),
        );
        const dt = new DataTransfer();
        dt.items.add(new File([broken], 'broken.png', { type: 'image/png' }));
        document.querySelector('.stage')!.dispatchEvent(
          new DragEvent('drop', {
            dataTransfer: dt,
            clientX: x,
            clientY: y,
            bubbles: true,
            cancelable: true,
          }),
        );
      },
      { x: stage!.x + 40, y: stage!.y + 40 },
    );
    await page.waitForSelector('[data-testid=toast]:has-text("could not be read as a picture")');
    assert.equal(
      await kit(
        page,
        k =>
          Object.entries<any>(k.doc.value.files)
            .filter(([p]) => p.startsWith('assets/'))
            .map(([id, f]) => ({
              id,
              name: id.split('/').at(-1),
              mime: f.type,
              width: f.width,
              height: f.height,
              source: f.source,
            })).length,
      ),
      1,
    );
    // The asset panel lists it; a licence can be noted.
    await page.getByTestId('assets-tab').click();
    await page.click(`[data-asset="${asset.id}"]`);
    await page.fill('[data-testid=asset-detail] [data-field=license]', 'Own work');
    await page.keyboard.press('Enter');
    assert.equal(
      await kit(
        page,
        k =>
          Object.entries<any>(k.doc.value.files)
            .filter(([p]) => p.startsWith('assets/'))
            .map(([id, f]) => ({
              id,
              name: id.split('/').at(-1),
              mime: f.type,
              width: f.width,
              height: f.height,
              source: f.source,
            }))[0].source?.license,
      ),
      'Own work',
    );
    // The work file carries the bytes; a fresh page (its own storage) imports them back.
    const file: Uint8Array = await kit(page, k => k.exportWork());
    const { page: other } = await openKit(h);
    assert.equal(
      await other.evaluate(bytes => (window as any).__kit.importWork(bytes), file),
      true,
    );
    await other.keyboard.press('Control+Alt+KeyE');
    await other.waitForFunction(
      () =>
        (
          document.querySelector('[data-kind=image] img') as HTMLImageElement | null
        )?.src.startsWith('blob:'),
      null,
      { timeout: 10000 },
    );
    assert.deepEqual(errors, []);
    await page.close();
    await other.close();
  });

  it('canvases draw in a worker; an error shows in the canvas, an endless loop is stopped, the page keeps working', async () => {
    const { page, errors } = await openKit(h);
    await waitCompiled(page);
    await pluginEdit(page);
    await page.keyboard.press('Shift+Space');
    await page.keyboard.type('canvas');
    await page.waitForSelector('[data-testid=insert-menu] .item.current[data-insert=canvas]');
    await page.keyboard.press('Enter');
    await page.waitForSelector('[data-element=canvas1] canvas');
    // Enter opens the code; a throwing draw shows its message in the canvas.
    await page.keyboard.press('Enter');
    await page.waitForSelector('[data-testid=canvas-editor]');
    await page.fill(
      '[data-testid=canvas-source]',
      'export default function draw(ctx, f) { throw new Error("boom " + Math.round(f.w)); }',
    );
    await page.click('[data-testid=canvas-apply]');
    await page.keyboard.press('Escape');
    await page.waitForFunction(
      () =>
        document
          .querySelector('[data-element=canvas1] [data-canvas-error]')
          ?.getAttribute('data-canvas-error')
          ?.includes('boom 220'),
      null,
      { timeout: 10000 },
    );
    // Code that does not load shows why, and still does after a frame's time limit has passed.
    await page.evaluate(
      code => (window as any).__kit.commit([{ op: 'updateElement', id: 'canvas1', set: { code } }]),
      'export default function draw(ctx, f) { ctx.fillRect(0, 0, 10, ; }',
    );
    const loadError = () =>
      page.evaluate(() =>
        document
          .querySelector('[data-element=canvas1] [data-canvas-error]')
          ?.getAttribute('data-canvas-error'),
      );
    await page.waitForFunction(
      () =>
        document
          .querySelector('[data-element=canvas1] [data-canvas-error]')
          ?.getAttribute('data-canvas-error')
          ?.startsWith('Loading: '),
      null,
      { timeout: 10000 },
    );
    const why = await loadError();
    await page.waitForTimeout(2500);
    assert.equal(await loadError(), why);
    // An endless loop: stopped after the time limit, with a message; the editor still answers.
    await kit(page, k =>
      k.commit([
        {
          op: 'updateElement',
          id: 'canvas1',
          set: { code: 'export default function draw() { for (;;) {} }' },
        },
      ]),
    );
    await page.waitForFunction(
      () =>
        document
          .querySelector('[data-element=canvas1] [data-canvas-error]')
          ?.getAttribute('data-canvas-error')
          ?.includes('Stopped'),
      null,
      { timeout: 10000 },
    );
    await page.keyboard.press('Shift+Space');
    await page.waitForSelector('[data-testid=insert-menu]');
    await page.keyboard.press('Escape');
    // A good canvas again: the error goes away.
    await kit(page, k =>
      k.commit([
        {
          op: 'updateElement',
          id: 'canvas1',
          set: {
            code: 'export default (ctx, f) => { ctx.fillStyle = f.color("accent"); ctx.fillRect(0, 0, f.w * f.norm("nope"), f.h); };',
          },
        },
      ]),
    );
    await page.waitForFunction(
      () => !document.querySelector('[data-element=canvas1] [data-canvas-error]'),
      null,
      { timeout: 10000 },
    );
    assert.deepEqual(errors, []);
    await page.close();
  });

  it('each draw starts with the settings from the latest canvas setup', async () => {
    const { page } = await openKit(h);
    await pluginEdit(page);
    const settings = async (width: number, opacity: number) => {
      const prefix = `Canvas ${width} ${opacity}: `;
      const msg = await page.waitForEvent('console', msg => msg.text().startsWith(prefix));
      return JSON.parse(msg.text().slice(prefix.length));
    };

    const first = settings(200, 0.5);
    await kit(page, k =>
      k.commit([
        {
          op: 'addElement',
          element: {
            id: 'ink',
            kind: 'canvas',
            rect: { x: 40, y: 40, w: 200, h: 100 },
            code: `let frames = 0;
export default {
  setup(ctx, f) {
    frames = 0;
    ctx.lineWidth = f.w === 200 ? 7 : 9;
    ctx.font = 'bold 20px serif';
    ctx.globalAlpha *= f.props.opacity ?? 0.5;
  },
  draw(ctx, f) {
    if (++frames === 11) {
      const prefix = 'Canvas ' + f.w + ' ' + (f.props.opacity ?? 0.5) + ': ';
      console.log(prefix + JSON.stringify([ctx.lineWidth, ctx.font, ctx.globalAlpha]));
    }
    ctx.lineWidth = 2;
    ctx.font = '12px monospace';
    ctx.globalAlpha = 1;
  }
};`,
          },
        },
      ]),
    );
    assert.deepEqual(await first, [7, 'bold 20px serif', 0.5]);

    const resized = settings(240, 0.5);
    await kit(page, k =>
      k.commit([{ op: 'setRect', id: 'ink', rect: { x: 40, y: 40, w: 240, h: 100 } }]),
    );
    assert.deepEqual(await resized, [9, 'bold 20px serif', 0.5]);

    const changed = settings(240, 0.25);
    await kit(page, k =>
      k.commit([{ op: 'updateElement', id: 'ink', set: { props: { opacity: 0.25 } } }]),
    );
    assert.deepEqual(await changed, [9, 'bold 20px serif', 0.25]);
    await page.close();
  });

  it('fills the center with the color set in canvas setup on frame eleven', async () => {
    const { page } = await openKit(h);
    await pluginEdit(page);
    const pixel = page.waitForEvent('console', msg => msg.text().startsWith('Center pixel: '));
    await kit(page, k =>
      k.commit([
        {
          op: 'addElement',
          element: {
            kind: 'canvas',
            rect: { x: 40, y: 40, w: 200, h: 100 },
            code: `let frames = 0;
export default {
  setup(ctx) { ctx.fillStyle = 'rgb(255, 0, 0)'; },
  draw(ctx, f) {
    ctx.fillRect(0, 0, f.w, f.h);
    if (++frames === 11) {
      const pixel = ctx.getImageData(ctx.canvas.width / 2, ctx.canvas.height / 2, 1, 1);
      console.log('Center pixel: ' + pixel.data);
    }
  }
};`,
          },
        },
      ]),
    );
    assert.equal((await pixel).text(), 'Center pixel: 255,0,0,255');
    await page.close();
  });

  it('a canvas keeps its picture and its setup when it moves or the work changes elsewhere, also in its code editor', async () => {
    const { page, errors } = await openKit(h);
    await waitCompiled(page);
    // It paints once and never clears, counts its setups and keeps a drag in f.state; it tells
    // the test what it sees through its error line, the one way out of its worker.
    const code = `let setups = 0;
export default {
  setup(ctx, f) { setups++; f.state.drag = false; },
  draw(ctx, f) {
    f.state.n = (f.state.n || 0) + 1;
    if (f.state.n === 1) { ctx.fillStyle = '#f00'; ctx.fillRect(0, 0, 10, 10); }
    postMessage({ type: 'error', message: JSON.stringify({ setups, red: ctx.getImageData(2, 2, 1, 1).data[0] }) });
  },
  pointer(e, f) {
    if (e.type === 'down') { f.state.drag = true; f.setNorm('kq', e.x / f.w); }
    else if (e.type === 'move' && f.state.drag) f.setNorm('kq', e.x / f.w);
    else if (e.type === 'up') f.state.drag = false;
  },
};`;
    await page.evaluate(
      code =>
        (window as any).__kit.commit([
          {
            op: 'addNode',
            node: {
              id: 'kq',
              type: 'ui.knob',
              label: 'Q',
              pos: { x: -300, y: 0 },
              config: { min: 0, max: 10, scale: 'linear', unit: '' },
              values: { value: 0 },
            },
          },
          {
            op: 'addElement',
            element: { kind: 'canvas', code, rect: { x: 40, y: 40, w: 300, h: 60 } },
          },
        ]),
      code,
    );
    await pluginEdit(page);
    const main = '[data-testid=plugin-view] [data-element=canvas1] .canvas-box';
    const seen = async (box: string) => {
      await page.evaluate(
        () =>
          new Promise(r => {
            let n = 0;
            const next = () => (++n >= 10 ? r(null) : requestAnimationFrame(next));
            requestAnimationFrame(next);
          }),
      );
      return page.evaluate(
        box => JSON.parse(document.querySelector(box)?.getAttribute('data-canvas-error') ?? 'null'),
        box,
      );
    };
    await page.waitForSelector(`${main}[data-canvas-error]`);
    assert.deepEqual(await seen(main), { setups: 1, red: 255 });
    // Moved: the same picture, no new setup.
    await kit(page, k =>
      k.commit([
        { op: 'updateElement', id: 'canvas1', set: { rect: { x: 60, y: 40, w: 300, h: 60 } } },
      ]),
    );
    assert.deepEqual(await seen(main), { setups: 1, red: 255 });
    // The same canvas without its report: in the code editor's preview, a drag kept in f.state
    // follows the mouse to its end, while every step changes the work.
    await page.evaluate(
      code => (window as any).__kit.commit([{ op: 'updateElement', id: 'canvas1', set: { code } }]),
      code.replace(/\n\s*postMessage\(.*\);/, ''),
    );
    await page.waitForSelector(`${main}:not([data-canvas-error])`);
    await kit(page, k => k.select(['canvas1']));
    await page.keyboard.press('Enter');
    const preview =
      '[data-testid=canvas-editor] [data-element=canvas1] .canvas-box[data-interactive]';
    await page.waitForSelector(preview);
    const b = (await page.locator(preview).boundingBox())!;
    await page.mouse.move(b.x + b.width * 0.2, b.y + b.height / 2);
    await page.mouse.down();
    for (let i = 1; i <= 12; i++) {
      await page.mouse.move(b.x + b.width * (0.2 + 0.05 * i), b.y + b.height / 2);
      await page.evaluate(
        () => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))),
      );
    }
    await page.mouse.up();
    const kq: number = await kit(page, k => k.doc.value.nodes.kq.values.value);
    assert.ok(Math.abs(kq - 8) < 0.2, `the drag ended at ${kq}, not 8`);
    assert.deepEqual(errors, []);
    await page.close();
  });

  it("a canvas's code editor has the keys while open: after Apply they edit the code, and the plugin behind never takes them", async () => {
    const { page, errors } = await openKit(h);
    await waitCompiled(page);
    await pluginEdit(page);
    await page.keyboard.press('Shift+Space');
    await page.keyboard.type('canvas');
    await page.waitForSelector('[data-testid=insert-menu] .item.current[data-insert=canvas]');
    await page.keyboard.press('Enter');
    await page.waitForSelector('[data-element=canvas1] canvas');
    await page.keyboard.press('Enter');
    await page.waitForSelector('[data-testid=canvas-editor]');
    const rect = await kit(page, k => ({ ...k.doc.value.ui.elements.canvas1.rect }));
    await page.keyboard.press('End');
    await page.keyboard.type(' ');
    await page.click('[data-testid=canvas-apply]');
    const applied = await page.inputValue('[data-testid=canvas-source]');
    assert.equal(await kit(page, k => k.doc.value.ui.elements.canvas1.code), applied);
    await page.keyboard.press('Backspace'); // the space again
    assert.ok(
      await kit(page, k => !!k.doc.value.ui.elements.canvas1),
      'Backspace deleted the canvas',
    );
    assert.equal((await page.inputValue('[data-testid=canvas-source]')).length, applied.length - 1);
    // A click on the editor outside its fields: the arrows and Backspace still leave the canvas alone.
    await page.click('[data-testid=canvas-editor] header b');
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('Backspace');
    await page.waitForTimeout(200);
    assert.deepEqual(await kit(page, k => k.doc.value.ui.elements.canvas1?.rect ?? null), rect);
    assert.deepEqual(errors, []);
    await page.close();
  });

  it("a canvas's code editor shows the draft's error at full size, also for a canvas larger than the preview", async () => {
    const { page, errors } = await openKit(h);
    await waitCompiled(page);
    await pluginEdit(page);
    await kit(page, k =>
      k.commit([
        {
          op: 'addElement',
          element: {
            kind: 'canvas',
            code: 'export default (ctx, f) => ctx.fillRect(0, 0, f.w, f.h);',
            rect: { x: 20, y: 20, w: 640, h: 360 },
          },
        },
      ]),
    );
    await kit(page, k => k.select(['canvas1']));
    await page.keyboard.press('Enter');
    await page.waitForSelector('[data-testid=canvas-editor]');
    await page.fill(
      '[data-testid=canvas-source]',
      'export default function draw(ctx, f) {\n  ctx.fillRect(0, 0, f.w, f.h);\n  ctx.fillRect(0, 0, nope.w, 1);\n}',
    );
    const status = page.locator('[data-testid=canvas-status]');
    await status.waitFor({ timeout: 10000 });
    assert.equal(await status.textContent(), 'Drawing: nope is not defined (line 3)');
    // Its text is not scaled down with the preview.
    assert.ok((await status.boundingBox())!.height >= 14);
    // Fixed: the error goes.
    await page.fill(
      '[data-testid=canvas-source]',
      'export default function draw(ctx, f) {\n  ctx.fillRect(0, 0, f.w, f.h);\n}',
    );
    await status.waitFor({ state: 'detached', timeout: 10000 });
    assert.deepEqual(errors, []);
    await page.close();
  });

  it('a lamp added to Bass lights while a note sounds, and From can keep it dark', async () => {
    const { page, errors } = await openKit(h, { startScreen: true, start: false });
    await page.locator('[data-card=bass]').click();
    assert.equal((await waitCompiled(page)).status, 'ok');
    await pluginEdit(page);
    await page.keyboard.press('Shift+Space');
    await page.locator('[data-insert=led]').click();
    const lights = page.getByLabel('Lights', { exact: true });
    const from = page.getByLabel('From', { exact: true });
    assert.equal(await lights.inputValue(), '@level');
    assert.equal(await from.inputValue(), '0');

    const lit = page.locator('[data-element=led1] .led.lit');
    const dark = page.locator('[data-element=led1] .led:not(.lit)');
    await page.getByTestId('plugin-play').click();
    await dark.waitFor();
    await page.keyboard.down('KeyA');
    await lit.waitFor();
    await page.keyboard.up('KeyA');
    await dark.waitFor();

    await page.getByTestId('plugin-edit').click();
    await page.locator('[data-shield=led1]').click();
    await from.press('End');
    assert.equal(await from.inputValue(), '1');
    await page.getByTestId('plugin-play').click();
    await page.keyboard.down('KeyA');
    assert.ok((await outputPeak(page)) > 0.001, 'the bass note sounds');
    assert.equal(await lit.count(), 0);
    await page.keyboard.up('KeyA');
    assert.deepEqual(errors, []);
    await page.close();
  });

  it('a switch lamp follows its switch and changing to sound selects the sound threshold', async () => {
    const { page, errors } = await openKit(h);
    await waitCompiled(page);
    await pluginEdit(page);
    for (const key of ['toggle', 'led']) {
      await page.keyboard.press('Shift+Space');
      await page.locator(`[data-insert=${key}]`).click();
    }
    const lights = page.getByLabel('Lights', { exact: true });
    const from = page.getByLabel('From', { exact: true });
    assert.equal(await lights.inputValue(), 'toggle1');
    assert.equal(await from.inputValue(), '0.5');
    await lights.selectOption('@level');
    assert.equal(await from.inputValue(), '0');
    await lights.selectOption('toggle1');
    assert.equal(await from.inputValue(), '0.5');
    await page.getByTestId('plugin-play').click();
    const toggle = page.locator('[data-widget=toggle1] dk-toggle');
    const lit = page.locator('[data-element=led1] .led.lit');
    assert.equal(await lit.count(), 0);
    await toggle.click();
    await lit.waitFor();
    await toggle.click();
    await lit.waitFor({ state: 'detached' });
    assert.deepEqual(errors, []);
    await page.close();
  });

  it('decorations never block the controls under them while playing; lamps follow their switch', async () => {
    const { page, errors } = await openKit(h);
    await waitCompiled(page);
    await kit(page, k =>
      k.commit([
        {
          op: 'addNode',
          node: {
            id: 'kres',
            type: 'ui.knob',
            label: 'Res',
            pos: { x: -300, y: 0 },
            panel: { x: 40, y: 40, w: 120, h: 140 },
            config: { min: 0.5, max: 8, scale: 'linear', unit: '' },
            values: { value: 1 },
          },
        },
        {
          op: 'connect',
          from: { node: 'kres', port: 'out' },
          to: { node: 'filter1', port: 'resonance' },
        },
        {
          op: 'addNode',
          node: {
            id: 'sw1',
            type: 'ui.toggle',
            label: 'On',
            pos: { x: -300, y: 200 },
            panel: { x: 200, y: 40, w: 90, h: 50 },
          },
        },
        {
          op: 'addElement',
          element: {
            kind: 'shape',
            shape: 'rect',
            rect: { x: 20, y: 20, w: 300, h: 200 },
            style: { fill: [{ kind: 'color', color: '#ffffff22' }] },
          },
        },
        {
          op: 'addElement',
          element: { kind: 'led', bind: 'sw1', rect: { x: 300, y: 50, w: 14, h: 14 } },
        },
      ]),
    );
    await page.keyboard.press('Control+Alt+KeyE');
    const knob = page.locator('[data-widget=kres] dk-knob');
    await knob.waitFor();
    const b = (await knob.boundingBox())!;
    await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2 - 10);
    await page.mouse.down();
    await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2 - 70, { steps: 5 });
    await page.mouse.up();
    assert.ok(
      (await kit(page, k => k.doc.value.nodes.kres.values.value)) > 1,
      'the knob under the rectangle turned',
    );
    assert.equal(await page.locator('[data-element=led1] .led.lit').count(), 0);
    await page.click('[data-widget=sw1] dk-toggle');
    await page.waitForSelector('[data-element=led1] .led.lit');
    assert.deepEqual(errors, []);
    await page.close();
  });

  it('a canvas that handled the mouse and then broke lets the mouse through, with the usual cursor', async () => {
    const { page, errors } = await openKit(h);
    await waitCompiled(page);
    // It hides the cursor while the mouse is over it, and breaks on a press.
    const code = `export default {
  draw(ctx, f) {
    if (f.pointer.over) f.cursor('none');
    if (f.state.broken) throw new Error('broke');
  },
  pointer(e, f) { if (e.type === 'down') f.state.broken = true; },
};`;
    await page.evaluate(
      code =>
        (window as any).__kit.commit([
          {
            op: 'addElement',
            element: { kind: 'canvas', code, rect: { x: 40, y: 40, w: 300, h: 100 } },
          },
        ]),
      code,
    );
    await page.keyboard.press('Control+Alt+KeyE');
    const box = '[data-testid=plugin-view] [data-element=canvas1] .canvas-box';
    await page.waitForSelector(`${box}[data-interactive]`);
    const b = (await page.locator(box).boundingBox())!;
    await page.mouse.move(b.x + 50, b.y + 50);
    await page.waitForFunction(
      box => (document.querySelector(box) as HTMLElement).style.cursor === 'none',
      box,
    );
    await page.mouse.down();
    await page.mouse.up();
    await page.waitForSelector(`${box}[data-canvas-error]`);
    await page.mouse.move(b.x + 60, b.y + 60);
    assert.deepEqual(
      await page.evaluate(box => {
        const el = document.querySelector(box) as HTMLElement;
        return {
          cursor: el.style.cursor,
          mouse: getComputedStyle(el).pointerEvents,
          interactive: el.hasAttribute('data-interactive'),
        };
      }, box),
      { cursor: '', mouse: 'none', interactive: false },
    );
    assert.deepEqual(errors, []);
    await page.close();
  });

  it('a canvas that handles the mouse moves controls: one press is one undo step; the wheel too; editing still selects it', async () => {
    const { page, errors } = await openKit(h);
    await waitCompiled(page);
    const PART = `export default {
  draw(ctx, f) {
    ctx.clearRect(0, 0, f.w, f.h);
    ctx.fillStyle = f.color('accent');
    ctx.fillRect(0, 0, f.w * f.norm('kq'), 10);
    if (f.pointer.over) f.cursor(f.pointer.down ? 'grabbing' : 'grab');
  },
  pointer(e, f) {
    if (e.type === 'down' || (e.type === 'move' && f.pointer.down)) { f.setNorm('kq', e.x / f.w); f.setNorm('kg', 1 - e.y / f.h); }
    if (e.type === 'wheel') f.set('kq', f.value('kq') - e.dy * 0.002);
  },
};`;
    // Two knobs that are in the patch but not on the plugin: the part is their face.
    await kit(page, (k: any) =>
      k.commit([
        {
          op: 'addNode',
          node: {
            id: 'kq',
            type: 'ui.knob',
            label: 'Q',
            pos: { x: -300, y: 0 },
            config: { min: 0.5, max: 8, scale: 'linear', unit: '' },
            values: { value: 1 },
          },
        },
        {
          op: 'connect',
          from: { node: 'kq', port: 'out' },
          to: { node: 'filter1', port: 'resonance' },
        },
        {
          op: 'addNode',
          node: {
            id: 'kg',
            type: 'ui.knob',
            label: 'G',
            pos: { x: -300, y: 200 },
            config: { min: 0, max: 1, scale: 'linear', unit: '' },
            values: { value: 0.5 },
          },
        },
      ]),
    );
    await page.evaluate(
      code =>
        (window as any).__kit.commit([
          {
            op: 'addElement',
            element: { kind: 'canvas', code, rect: { x: 40, y: 40, w: 300, h: 200 } },
          },
        ]),
      PART,
    );
    await page.keyboard.press('Control+Alt+KeyE');
    await page.waitForSelector('[data-element=canvas1] .canvas-box[data-interactive]');
    const values = () =>
      kit(page, (k: any) => [k.doc.value.nodes.kq.values.value, k.doc.value.nodes.kg.values.value]);
    const b = (await page.locator('[data-element=canvas1] .canvas-box').boundingBox())!;
    // Hovering: the part chose its own cursor.
    await page.mouse.move(b.x + b.width * 0.25, b.y + b.height * 0.5);
    await page.waitForFunction(
      () =>
        (document.querySelector('[data-element=canvas1] .canvas-box') as HTMLElement).style
          .cursor === 'grab',
    );
    await page.mouse.down();
    await page.mouse.move(b.x + b.width * 0.75, b.y + b.height * 0.25, { steps: 8 });
    await page.mouse.up();
    await page.waitForFunction(
      () => Math.abs((window as any).__kit.doc.value.nodes.kg.values.value - 0.75) < 0.03,
    );
    const [q, g] = await values();
    assert.ok(Math.abs(q - (0.5 + 0.75 * 7.5)) < 0.15, `Q follows across (${q})`);
    assert.ok(Math.abs(g - 0.75) < 0.03, `G follows up (${g})`);
    // The press moved two knobs, eight times: one ⌘Z takes it all back, ⇧⌘Z brings it again.
    await page.keyboard.press('Control+KeyZ');
    assert.deepEqual(await values(), [1, 0.5]);
    await page.keyboard.press('Control+Shift+KeyZ');
    assert.deepEqual(await values(), [q, g]);
    // Three wheel notches in a row are one step too.
    for (let i = 0; i < 3; i++) await page.mouse.wheel(0, 100);
    await page.waitForFunction(
      q0 => Math.abs((window as any).__kit.doc.value.nodes.kq.values.value - (q0 - 0.6)) < 1e-6,
      q,
    );
    await page.waitForTimeout(600);
    await page.keyboard.press('Control+KeyZ');
    assert.deepEqual(await values(), [q, g]);
    // Right after an undo or a redo the part may not have had a frame yet: a wheel turn still starts from the value as it is now.
    await page.keyboard.press('Control+KeyZ');
    assert.deepEqual(await values(), [1, 0.5]);
    await page.evaluate(
      () => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))),
    ); // the part has seen the undo
    await page.evaluate(async () => {
      (window as any).__kit.redo();
      await Promise.resolve(); // the page catches up, as between two input events, but no frame goes to the part
      const box = document.querySelector('[data-element=canvas1] .canvas-box') as HTMLElement;
      const r = box.getBoundingClientRect();
      for (let i = 0; i < 3; i++)
        box.dispatchEvent(
          new WheelEvent('wheel', {
            deltaY: 100,
            clientX: r.left + 20,
            clientY: r.top + 20,
            bubbles: true,
            cancelable: true,
          }),
        );
    });
    await page.waitForFunction(
      q0 => Math.abs((window as any).__kit.doc.value.nodes.kq.values.value - (q0 - 0.6)) < 1e-6,
      q,
    );
    await page.waitForTimeout(600);
    await page.keyboard.press('Control+KeyZ');
    assert.deepEqual(await values(), [q, g]);
    // Editing: the part is a box to select and move, not a control.
    await page.keyboard.press('Control+KeyE');
    await page.waitForSelector('[data-testid=plugin-edit].active');
    await page.mouse.click(b.x + b.width * 0.5, b.y + b.height * 0.5);
    assert.deepEqual(await kit(page, (k: any) => k.selection.value), ['canvas1']);
    assert.deepEqual(await values(), [q, g]);
    assert.deepEqual(errors, []);
    await page.close();
  });

  it('a press on a canvas that handles the mouse takes the focus from the AI prompt: the computer keys play after it', async t => {
    const { page, errors } = await openWithAI(t);
    await waitCompiled(page);
    await page.evaluate(() =>
      (window as any).__kit.commit([
        {
          op: 'addElement',
          element: {
            kind: 'canvas',
            code: 'export default { draw(ctx, f) { ctx.clearRect(0, 0, f.w, f.h); }, pointer() {} };',
            rect: { x: 40, y: 40, w: 300, h: 200 },
          },
        },
      ]),
    );
    await page.keyboard.press('Control+Alt+KeyE');
    await page.waitForSelector('[data-element=canvas1] .canvas-box[data-interactive]');
    // A request half typed, then a press on the canvas.
    await page.click('[data-testid=ai-input]');
    await page.keyboard.type('rain');
    const b = (await page.locator('[data-element=canvas1] .canvas-box').boundingBox())!;
    await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
    await page.mouse.down();
    await page.mouse.up();
    assert.equal(
      await page.evaluate(() => document.activeElement?.getAttribute('data-testid')),
      'plugin-view',
    );
    // A plays its note instead of going into the prompt, which keeps what was typed.
    await page.keyboard.down('KeyA');
    await page.waitForFunction(() => (window as any).__kit.heldNotes.value.length === 1);
    await page.keyboard.up('KeyA');
    assert.equal(await page.inputValue('[data-testid=ai-input]'), 'rain');
    assert.deepEqual(errors, []);
    await page.close();
  });

  it('a canvas draws at the pixels it is shown with: turned, in a larger window, on a denser screen', async () => {
    // Keep both display densities below the canvas’s 4× backing-store limit.
    const { page, errors } = await openKit(h, { viewport: { width: 1040, height: 900 } });
    await waitCompiled(page);
    // The code reports its canvas's pixels the way the worker reports an error, so the box shows them.
    const CODE = `export default ctx =>
  postMessage({ type: 'error', message: ctx.canvas.width + 'x' + ctx.canvas.height });`;
    await page.evaluate(
      code =>
        (window as any).__kit.commit([
          {
            op: 'addElement',
            element: { id: 'flat', kind: 'canvas', code, rect: { x: 40, y: 40, w: 300, h: 60 } },
          },
          {
            op: 'addElement',
            element: {
              id: 'turned',
              kind: 'canvas',
              code,
              rect: { x: 40, y: 200, w: 300, h: 60 },
              style: { rotate: 90 },
            },
          },
        ]),
      CODE,
    );
    await page.keyboard.press('Control+Alt+KeyE');
    await page.waitForSelector('[data-element=turned] .canvas-box[data-canvas-error]');
    /** Each canvas's pixels, and the pixels a 300 × 60 canvas is shown with now (the plugin's scale, the screen's density). */
    const pixels = () =>
      page.evaluate(() => {
        const panel = document.querySelector<HTMLElement>(
          '[data-testid=plugin-view] [data-testid=panel]',
        )!;
        const k = (panel.getBoundingClientRect().width / panel.offsetWidth) * devicePixelRatio;
        const of = (id: string) =>
          (
            document
              .querySelector(`[data-element=${id}] .canvas-box`)
              ?.getAttribute('data-canvas-error') ?? '0x0'
          )
            .split('x')
            .map(Number);
        return {
          shown: [Math.round(300 * k), Math.round(60 * k)],
          flat: of('flat'),
          turned: of('turned'),
        };
      });
    /** Waits until a canvas is shown wider than `wider` pixels and both canvases have as many. */
    const sharp = async (when: string, wider = 0) => {
      const ok = (p: { shown: number[]; flat: number[]; turned: number[] }) =>
        p.shown[0]! > wider &&
        [p.flat, p.turned].every(c => c.every((v, i) => Math.abs(v - p.shown[i]!) <= 1));
      let p = await pixels();
      for (let i = 0; i < 60 && !ok(p); i++) {
        await page.waitForTimeout(50);
        p = await pixels();
      }
      assert.ok(ok(p), `${when}: ${JSON.stringify(p)}`);
      return p.shown;
    };
    const start = await sharp('at the start');
    await page.setViewportSize({ width: 1500, height: 1200 });
    const larger = await sharp('in a larger window', start[0]! * 1.2);
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width: 1500,
      height: 1200,
      deviceScaleFactor: 2,
      mobile: false,
    });
    // An emulated screen does not make the page look at its media queries again; a real one does.
    await cdp.send('Emulation.setEmulatedMedia', { media: 'screen' });
    const denser = await sharp('on a denser screen', larger[0]! * 1.5);
    assert.ok(
      Math.abs(denser[0]! - larger[0]! * 2) <= 1,
      `twice the pixels (${larger} → ${denser})`,
    );
    assert.deepEqual(errors, []);
    await page.close();
  });

  it('a work opens with every value showing (text bound to its controls)', async () => {
    const { page, errors } = await openKit(h);
    await waitCompiled(page);
    const open = async (id: string) => {
      await page.keyboard.press('Control+Alt+KeyN');
      await page.waitForSelector('[data-testid=start-screen]');
      await page.click(`[data-work=${id}]`);
      await page.waitForSelector('[data-testid=start-screen]', { state: 'detached' });
      if (!(await page.$('[data-testid=plugin-view]')))
        await page.keyboard.press('Control+Alt+KeyE');
      await page.waitForSelector('[data-testid=plugin-view]');
    };
    const shows = (text: string) =>
      page.locator('[data-testid=plugin-view]').getByText(text, { exact: true }).first().waitFor();
    await open('lofi'); // another work first, so the figures below come with the work, not from the one before
    await open('acid'); // the figures under its keys are text bound to Cutoff, Resonance and Sweep
    await shows('340 Hz');
    await shows('0.720');
    await shows('3.40 oct');
    assert.deepEqual(errors, []);
    await page.close();
  });

  it('a needle meter draws its needle in a narrow box, such as the size a meter is added at', async () => {
    const { page, errors } = await openKit(h);
    await waitCompiled(page);
    await kit(page, k =>
      k.commit([
        {
          op: 'addNode',
          node: { id: 'vu1', type: 'ui.meter', panel: { x: 300, y: 120, w: 24, h: 120 } },
        },
        { op: 'setStyle', node: 'vu1', style: { skin: { name: 'needle' } } },
      ]),
    );
    await page.keyboard.press('Control+Alt+KeyE');
    await page.waitForSelector('[data-testid=plugin-view] dk-scope');
    await page.waitForTimeout(300); // a few frames
    // More than the face's own colour: the scale and the needle are drawn on it.
    const colours = await page.evaluate(() => {
      const canvas = document
        .querySelector('[data-testid=plugin-view] dk-scope')!
        .shadowRoot!.querySelector('canvas')!;
      const { data } = canvas.getContext('2d')!.getImageData(0, 0, canvas.width, canvas.height);
      const seen = new Set<number>();
      for (let i = 0; i < data.length; i += 4)
        seen.add((data[i]! << 16) | (data[i + 1]! << 8) | data[i + 2]!);
      return seen.size;
    });
    assert.ok(colours > 8, `only ${colours} colours on the face`);
    assert.deepEqual(errors, []);
    await page.close();
  });

  it('a canvas stopped by an error draws again once new props fix it', async () => {
    const { page, errors } = await openKit(h);
    await waitCompiled(page);
    await kit(page, k =>
      k.commit([
        {
          op: 'addElement',
          element: {
            kind: 'canvas',
            code: 'export default (ctx, f) => { ctx.fillStyle = f.props.color.trim(); ctx.fillRect(0, 0, f.w, f.h); };',
            props: {},
            rect: { x: 40, y: 40, w: 200, h: 100 },
          },
        },
      ]),
    );
    await page.keyboard.press('Control+Alt+KeyE');
    const box = '[data-testid=plugin-view] [data-element=canvas1] .canvas-box';
    await page.waitForSelector(`${box}[data-canvas-error*="trim"]`, { timeout: 10000 });
    await kit(page, k =>
      k.commit([{ op: 'updateElement', id: 'canvas1', set: { props: { color: 'red' } } }]),
    );
    await page.waitForSelector(`${box}:not([data-canvas-error])`, { timeout: 10000 });
    // And it keeps drawing.
    await page.waitForTimeout(500);
    assert.equal(await page.locator(`${box}[data-canvas-error]`).count(), 0);
    assert.deepEqual(errors, []);
    await page.close();
  });

  it("the look and the skins change from the inspector; the start screen starts a work in another work's look", async () => {
    const { page, errors } = await openKit(h);
    await waitCompiled(page);
    await pluginEdit(page);
    // Nothing selected: the inspector shows the plugin's look.
    const accent = page
      .locator('[data-testid=plugin-inspector] .row', { hasText: 'accent' })
      .locator('input[type=text]');
    await accent.fill('#39ff14');
    await accent.press('Enter');
    assert.equal(await kit(page, k => k.doc.value.ui.look.tokens.accent), '#39ff14');
    assert.equal(
      await page.evaluate(() =>
        getComputedStyle(document.querySelector('[data-testid=plugin-window]')!)
          .getPropertyValue('--dk-accent')
          .trim(),
      ),
      '#39ff14',
    );
    // The field shows what the patch has, so ⌘Z / ⇧⌘Z work on the patch from right there (as in a design tool).
    await page.keyboard.press('Control+KeyZ');
    assert.equal(await kit(page, k => k.doc.value.ui.look.tokens.accent), undefined);
    assert.equal(await accent.inputValue(), '');
    await page.keyboard.press('Control+Shift+KeyZ');
    assert.equal(await kit(page, k => k.doc.value.ui.look.tokens.accent), '#39ff14');
    // Esc leaves the field: the keys go back to the plugin view.
    await page.keyboard.press('Escape');
    assert.equal(
      await page.evaluate(() => (document.activeElement as HTMLElement | null)?.dataset.testid),
      'plugin-view',
    );
    await page.keyboard.press('Control+KeyZ');
    assert.equal(await kit(page, k => k.doc.value.ui.look.tokens.accent), undefined);
    // Start screen: a work, then Tab to the looks and pick another work's look. Keys only: the pointer
    // rests off the works, which it would pick by hovering.
    await page.mouse.move(0, 0);
    await page.keyboard.press('Control+Alt+KeyN');
    await page.waitForSelector('[data-testid=start-screen]');
    assert.equal(await page.locator('.work.current .title').innerText(), 'Contour');
    await page.keyboard.press('Tab'); // to the looks
    await page.keyboard.press('ArrowLeft'); // round to the last work's look: Exhale
    await page.keyboard.press('Enter');
    await page.waitForSelector('[data-testid=start-screen]', { state: 'detached' });
    assert.equal(await kit(page, k => k.doc.value.name), 'Contour (Exhale look)');
    assert.equal(await kit(page, k => k.doc.value.ui.look.tokens.accent), '#b7a6ee');
    assert.ok(
      await kit(page, k => Object.keys(k.doc.value.ui.elements).includes('text1')),
      'the layout stays',
    );
    await page.keyboard.press('Control+KeyZ');
    assert.notEqual(
      await kit(page, k => k.doc.value.name),
      'Contour (Exhale look)',
      'starting is one undo step',
    );
    assert.deepEqual(errors, []);
    await page.close();
  });

  it("ready-made controls behave by den-kit's rules: a knob drags 200 px for its range, takes the wheel and keys, resets on double-click; a slider never jumps; a button held by a key lets go when focus leaves; each gesture is one undo step", async () => {
    const { page, errors } = await openKit(h);
    await waitCompiled(page);
    await kit(page, k =>
      k.commit([
        {
          op: 'addNode',
          node: {
            id: 'bk',
            type: 'ui.knob',
            label: 'BK',
            pos: { x: -300, y: 0 },
            panel: { x: 40, y: 40, w: 120, h: 140 },
            config: { min: 0, max: 100, scale: 'linear', unit: '' },
            values: { value: 50 },
          },
        },
        {
          op: 'addNode',
          node: {
            id: 'bs',
            type: 'ui.slider',
            label: 'BS',
            pos: { x: -300, y: 200 },
            panel: { x: 200, y: 40, w: 50, h: 240 },
            config: { min: 0, max: 100, scale: 'linear', unit: '' },
            values: { value: 50 },
          },
        },
        {
          op: 'addNode',
          node: {
            id: 'bb',
            type: 'ui.button',
            label: 'BB',
            pos: { x: -300, y: 400 },
            panel: { x: 280, y: 40, w: 90, h: 44 },
          },
        },
      ]),
    );
    await page.keyboard.press('Control+Alt+KeyE');
    const knob = page.locator('[data-widget=bk] dk-knob');
    await knob.waitFor();
    const value = (id: string): Promise<number> =>
      page.evaluate(id => (window as any).__kit.doc.value.nodes[id].values.value, id);
    const near = async (id: string, v: number) =>
      page.waitForFunction(
        ([id, v]) => Math.abs((window as any).__kit.doc.value.nodes[id].values.value - v) < 0.6,
        [id, v] as const,
        { timeout: 5000 },
      );
    const steps = () => kit(page, k => k.history.size);
    const b = (await knob.boundingBox())!;
    let size = await steps();
    // Rule 1: 40 px up on screen (however the plugin is scaled) is 20% of the range, wherever it is grabbed.
    for (const grab of [0.3, 0.6]) {
      const start = await value('bk');
      await page.mouse.move(b.x + b.width / 2, b.y + b.height * grab);
      await page.mouse.down();
      for (const dy of [10, 20, 30, 40])
        await page.mouse.move(b.x + b.width / 2, b.y + b.height * grab - dy);
      await page.mouse.up();
      await near('bk', Math.min(100, start + 20));
      assert.equal(await steps(), ++size, 'one drag is one undo step');
    }
    // Rule 4: keys (1%, Shift 10%, Home and End); rule 3: a wheel notch is 1%; rule 2: a double-click is the default.
    await kit(page, k => k.commit([{ op: 'setValue', node: 'bk', port: 'value', value: 50 }]));
    await knob.focus();
    await page.keyboard.press('ArrowUp');
    await near('bk', 51);
    await page.keyboard.press('Shift+ArrowUp');
    await near('bk', 61);
    await page.keyboard.press('Home');
    await near('bk', 0);
    await page.keyboard.press('End');
    await near('bk', 100);
    await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
    await page.mouse.wheel(0, 100);
    await near('bk', 99);
    await knob.dblclick();
    await near('bk', Number(await knob.getAttribute('default')));
    // Rule 5: clicking a slider somewhere else does not move it; dragging moves it from where it was.
    const slider = page.locator('[data-widget=bs] dk-slider .track');
    const s = (await slider.boundingBox())!;
    size = await steps();
    await page.mouse.click(s.x + s.width / 2, s.y + 4);
    await page.waitForTimeout(200);
    assert.equal(await value('bs'), 50, 'a click does not jump');
    await page.mouse.move(s.x + s.width / 2, s.y + s.height - 4);
    await page.mouse.down();
    await page.mouse.move(s.x + s.width / 2, s.y + s.height - 4 - s.height / 4, { steps: 4 });
    await page.mouse.up();
    await near('bs', 75);
    assert.equal(await steps(), size + 1, 'the drag is one undo step');
    await kit(page, k => k.undo());
    assert.equal(await value('bs'), 50);
    // Rule 6: a button is on while Space holds it; focus moves away before the key goes up, and it lets go.
    const button = page.locator('[data-widget=bb] dk-toggle');
    await button.focus();
    await page.keyboard.down(' ');
    await page.waitForFunction(
      () => (window as any).__kit.doc.value.nodes.bb.values.value === true,
    );
    await knob.focus();
    await page.waitForFunction(
      () => (window as any).__kit.doc.value.nodes.bb.values.value === false,
    );
    assert.equal(await button.getAttribute('value'), 'false');
    await page.keyboard.up(' ');
    assert.deepEqual(errors, []);
    await page.close();
  });

  it("a knob's name too long for it ends in an ellipsis inside the knob, as a slider's does", async () => {
    const { page, errors } = await openKit(h);
    await waitCompiled(page);
    await kit(page, k =>
      k.commit([
        {
          op: 'addNode',
          node: {
            id: 'kl',
            type: 'ui.knob',
            label: 'Delay Feedback Amount, Left and Right',
            panel: { x: 40, y: 40, w: 84, h: 96 },
          },
        },
      ]),
    );
    await page.keyboard.press('Control+Alt+KeyE');
    await page.waitForSelector('[data-testid=plugin-view] dk-knob');
    const label = await page.evaluate(() => {
      const knob = document.querySelector('[data-testid=plugin-view] dk-knob')!;
      const el = knob.shadowRoot!.querySelector<HTMLElement>('.label')!;
      const [k, l] = [knob.getBoundingClientRect(), el.getBoundingClientRect()];
      return {
        inside: l.left >= k.left - 0.5 && l.right <= k.right + 0.5,
        ellipsis:
          getComputedStyle(el).textOverflow === 'ellipsis' && el.scrollWidth > el.clientWidth,
      };
    });
    assert.deepEqual(label, { inside: true, ellipsis: true });
    assert.deepEqual(errors, []);
    await page.close();
  });

  it('Enter presses a focused button or switch and leaves the focus on it (rule 6); elsewhere it goes to the AI input', async t => {
    const { page, errors } = await openWithAI(t);
    await waitCompiled(page);
    await kit(page, k =>
      k.commit([
        {
          op: 'addNode',
          node: {
            id: 'eb',
            type: 'ui.button',
            label: 'EB',
            pos: { x: -300, y: 200 },
            panel: { x: 200, y: 20, w: 90, h: 44 },
          },
        },
        {
          op: 'addNode',
          node: {
            id: 'et',
            type: 'ui.toggle',
            label: 'ET',
            pos: { x: -300, y: 300 },
            panel: { x: 200, y: 80, w: 90, h: 44 },
          },
        },
      ]),
    );
    await page.keyboard.press('Control+Alt+KeyE');
    const value = (id: string): Promise<unknown> =>
      page.evaluate(id => (window as any).__kit.doc.value.nodes[id].values.value, id);
    const becomes = (id: string, v: boolean) =>
      page.waitForFunction(
        ([id, v]) => (window as any).__kit.doc.value.nodes[id].values.value === v,
        [id, v] as const,
        { timeout: 5000 },
      );
    const focused = () =>
      page.evaluate(
        () =>
          (document.activeElement as HTMLElement | null)
            ?.closest?.('[data-widget]')
            ?.getAttribute('data-widget') ?? document.activeElement?.getAttribute('data-testid'),
      );
    // The button is on while Enter holds it, and lets go when Enter goes up.
    await page.click('[data-widget=eb] dk-toggle');
    await becomes('eb', false);
    await page.keyboard.down('Enter');
    await becomes('eb', true);
    assert.equal(await focused(), 'eb');
    await page.keyboard.up('Enter');
    await becomes('eb', false);
    // The switch changes with each Enter and keeps the focus, so Space still presses it.
    await page.click('[data-widget=et] dk-toggle');
    await becomes('et', true);
    await page.keyboard.press('Enter');
    await becomes('et', false);
    assert.equal(await focused(), 'et');
    await page.keyboard.press('Space');
    await becomes('et', true);
    assert.equal(await page.inputValue('[data-testid=ai-input]'), '');
    // Enter with no control focused still goes to the AI input.
    await page.locator('[data-widget=et] dk-toggle').blur();
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => document.activeElement?.matches('[data-testid=ai-input]'));
    assert.equal(await value('et'), true);
    assert.deepEqual(errors, []);
    await page.close();
  });

  it('a number typed in the inspector lands on what it was typed for when a press on the plugin moves the selection', async t => {
    const { page, errors } = await openWithAI(t);
    await waitCompiled(page);
    await pluginEdit(page);
    await kit(page, k =>
      k.commit(
        [20, 300].map(x => ({
          op: 'addElement',
          element: {
            kind: 'shape',
            shape: 'rect',
            style: { fill: [{ kind: 'color', color: 'accent' }] },
            rect: { x, y: 20, w: 80, h: 60 },
          },
        })),
      ),
    );
    const x = '[data-testid=plugin-inspector] .number-field:has(.unit:text-is("x")) input';
    const xs = async () => (await els(page)).map(e => e.rect.x);
    await page.click('[data-shield=shape1]');
    await page.fill(x, '123');
    await page.click('[data-shield=shape2]');
    assert.deepEqual(await kit(page, k => k.selection.value), ['shape2']);
    assert.deepEqual(await xs(), [123, 300]);
    // A press on the empty plugin clears the selection: the number still lands first.
    await page.fill(x, '77');
    const panel = (await page.locator('[data-testid=panel]').boundingBox())!;
    await page.mouse.click(panel.x + panel.width - 10, panel.y + panel.height - 10);
    assert.deepEqual(await kit(page, k => k.selection.value), []);
    assert.deepEqual(await xs(), [123, 77]);
    // Writing to the AI, a press picks what the request is about and the prompt keeps the cursor.
    await page.keyboard.press('Control+k');
    await page.waitForFunction(() => document.activeElement?.matches('[data-testid=ai-input]'));
    await page.click('[data-shield=shape1]');
    assert.deepEqual(await kit(page, k => k.selection.value), ['shape1']);
    assert.ok(await page.evaluate(() => document.activeElement?.matches('[data-testid=ai-input]')));
    assert.deepEqual(errors, []);
    await page.close();
  });

  it('Tab steps to everything on the plugin, a group as one stop', async () => {
    const { page, errors } = await openKit(h);
    await waitCompiled(page);
    await pluginEdit(page);
    await kit(page, k => {
      k.commit(
        [20, 120, 220].map(x => ({
          op: 'addElement',
          element: {
            kind: 'shape',
            shape: 'rect',
            style: { fill: [{ kind: 'color', color: 'accent' }] },
            rect: { x, y: 20, w: 60, h: 40 },
          },
        })),
      );
      k.commit([{ op: 'group', ids: ['shape1', 'shape3'] }]);
      k.select([]);
    });
    const press = async (key: string) => {
      await page.keyboard.press(key);
      return kit(page, k => k.selection.value.slice().sort());
    };
    assert.deepEqual(await press('Tab'), ['shape1', 'shape3']);
    assert.deepEqual(await press('Tab'), ['shape2']);
    assert.deepEqual(await press('Tab'), ['shape1', 'shape3']);
    assert.deepEqual(await press('Shift+Tab'), ['shape2']);
    assert.deepEqual(errors, []);
    await page.close();
  });

  it('arrows on one thing are one undo step; moving the next thing right after starts a step of its own', async () => {
    const { page, errors } = await openKit(h);
    await waitCompiled(page);
    await pluginEdit(page);
    await kit(page, k => {
      k.commit(
        [20, 200].map(y => ({
          op: 'addElement',
          element: { kind: 'shape', shape: 'rect', rect: { x: 300, y, w: 60, h: 40 } },
        })),
      );
      k.select([]);
    });
    const at = () =>
      kit(page, k =>
        ['shape1', 'shape2'].map(id => {
          const r = k.doc.value.ui.elements[id].rect;
          return `${r.x},${r.y}`;
        }),
      );
    await page.click('[data-shield=shape1]');
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('ArrowRight');
    await page.click('[data-shield=shape2]');
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('ArrowDown');
    assert.deepEqual(await at(), ['302,20', '300,202']);
    await page.keyboard.press('Control+KeyZ');
    assert.deepEqual(await at(), ['302,20', '300,200']);
    await page.keyboard.press('Control+KeyZ');
    assert.deepEqual(await at(), ['300,20', '300,200']);
    assert.deepEqual(errors, []);
    await page.close();
  });

  it('draws the same stroke on horizontal and vertical lines', async () => {
    const { page, errors } = await openKit(h);
    await waitCompiled(page);
    const result = await kit(
      page,
      k =>
        k.commit(
          ['solid', 'dashed', 'dotted'].flatMap((style, i) =>
            [true, false].map(horizontal => ({
              op: 'addElement',
              element: {
                id: style + (horizontal ? 'H' : 'V'),
                kind: 'shape',
                shape: 'line',
                rect: { x: 32 + i * 140, y: 32, w: horizontal ? 100 : 8, h: horizontal ? 8 : 100 },
                style: { stroke: { color: '#555555', width: 2, style } },
              },
            })),
          ),
        ).ok,
    );
    assert.equal(result, true);
    await page.keyboard.press('Control+Alt+KeyE');
    for (const [style, dash] of [
      ['solid', 'none'],
      ['dashed', '6px, 4px'],
      ['dotted', '1px, 3px'],
    ]) {
      for (const direction of ['H', 'V']) {
        const line = page.locator(`[data-element="${style}${direction}"] line`);
        assert.equal(await line.evaluate(el => getComputedStyle(el).strokeDasharray), dash);
      }
    }
    assert.deepEqual(errors, []);
    await page.close();
  });

  it('an empty plugin says how to start in one sentence, on two lines at most', async () => {
    const { page, errors } = await openKit(h);
    await waitCompiled(page);
    await page.keyboard.press('Control+Alt+KeyE');
    const hint = page.locator('[data-testid=plugin-empty]');
    await hint.waitFor();
    await page.evaluate(() => document.fonts.ready);
    const lines = await hint.evaluate(el => {
      const text = document.createRange();
      text.selectNodeContents(el);
      const scale = el.getBoundingClientRect().height / (el as HTMLElement).offsetHeight;
      const line = parseFloat(getComputedStyle(el).lineHeight);
      return text.getBoundingClientRect().height / scale / line;
    });
    assert.ok(lines <= 2.5, `the hint takes ${lines.toFixed(1)} lines`);
    assert.match(await hint.innerText(), /to edit/);
    assert.match(await hint.innerText(), /in Sound, press \+ in the inspector’s UI column/);
    await page.keyboard.press('Control+KeyE');
    await page.getByTestId('plugin-edit').and(page.locator('.active')).waitFor();
    assert.doesNotMatch(await hint.innerText(), /to edit/);
    assert.match(await hint.innerText(), /to add/);
    assert.deepEqual(errors, []);
    await page.close();
  });

  it('in Edit mode a press anywhere on a control picks it up, a black key of a keyboard too; in Play the key plays', async () => {
    const { page, errors } = await openKit(h);
    await waitCompiled(page);
    await kit(page, k =>
      k.commit([
        {
          op: 'addNode',
          node: { id: 'keys', type: 'ui.keyboard', panel: { x: 20, y: 20, w: 400, h: 120 } },
        },
      ]),
    );
    await pluginEdit(page);
    // The middle of the first black key, as the page draws it.
    const black = await page.evaluate(() => {
      const keyboard = document.querySelector('[data-widget=keys] dk-keyboard')!;
      const key = keyboard.shadowRoot!.querySelector<HTMLElement>('.b')!;
      const r = key.getBoundingClientRect();
      return { x: r.x + r.width / 2, y: r.y + r.height / 2, note: Number(key.dataset.note) };
    });
    assert.equal(
      await page.evaluate(
        ({ x, y }) => (document.elementFromPoint(x, y) as HTMLElement | null)?.dataset.shield,
        black,
      ),
      'keys',
      'the edit layer is on top of the black key',
    );
    const before = await kit(page, k => k.doc.value.nodes.keys.panel.x);
    await page.mouse.move(black.x, black.y);
    await page.mouse.down();
    assert.deepEqual(await kit(page, k => k.heldNotes.value), [], 'no note plays in Edit mode');
    await page.mouse.move(black.x + 40, black.y + 10, { steps: 5 });
    await page.mouse.up();
    assert.deepEqual(await kit(page, k => k.selection.value), ['keys']);
    assert.ok(
      (await kit(page, k => k.doc.value.nodes.keys.panel.x)) > before,
      'the keyboard moved',
    );
    // In Play mode the same black key plays its note.
    await page.keyboard.press('Control+KeyE');
    await page.waitForSelector('[data-testid=plugin-edit]:not(.active)');
    const moved = await page.evaluate(() => {
      const key = document
        .querySelector('[data-widget=keys] dk-keyboard')!
        .shadowRoot!.querySelector<HTMLElement>('.b')!;
      const r = key.getBoundingClientRect();
      return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
    });
    await page.mouse.move(moved.x, moved.y);
    await page.mouse.down();
    await page.waitForFunction(n => (window as any).__kit.heldNotes.value.includes(n), black.note);
    await page.mouse.up();
    assert.deepEqual(errors, []);
    await page.close();
  });
});
