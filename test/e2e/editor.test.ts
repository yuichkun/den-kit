// Editor flows driven through the real UI (mouse and keyboard).
import { sha256 } from '../../src/work/files.ts';
import { THEMES } from '../../src/editor/theme.ts';
import { emptyDocument } from '../../src/work/schema.ts';
import { writeWorkFile } from '../../src/work/work-file.ts';
import { writeZip } from '../../src/work/zip.ts';
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { Locator, Page } from 'playwright';
import {
  openKit,
  reloadKit,
  startAudio,
  startHarness,
  waitCompiled,
  type Harness,
} from './harness.ts';

let h: Harness;
before(async () => {
  h = await startHarness();
});
after(async () => {
  await h?.close();
});

// Run fn(window.__kit) in the page (serialized; no closures over test variables).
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
// Order-independent document snapshot (undo restores content; record key order may differ).
const snapshot = (page: Page) =>
  kit(page, k => {
    const sort = (v: any): any =>
      Array.isArray(v)
        ? v.map(sort)
        : v && typeof v === 'object'
          ? Object.fromEntries(
              Object.keys(v)
                .sort()
                .map(key => [key, sort(v[key])]),
            )
          : v;
    return JSON.stringify(sort({ n: k.doc.value.nodes, e: k.doc.value.edges }));
  });
const nodeCount = (page: Page) => kit(page, k => Object.keys(k.doc.value.nodes).length);
const edgeCount = (page: Page) => kit(page, k => Object.keys(k.doc.value.edges).length);

async function fresh() {
  const { page, errors } = await openKit(h);
  await waitCompiled(page);
  return { page, errors };
}
/** A work with a dedicated control connected to its input by an inspector cable. */
async function wireKnob(page: Page, id: string, node: string, port: string) {
  await page.evaluate(
    ({ id, node, port }) => {
      const k = (window as any).__kit;
      const value = k.doc.value.nodes[node].values[port];
      const result = k.commit([
        {
          op: 'addNode',
          node: {
            id,
            type: 'ui.knob',
            values: { value },
            config: { min: 0, max: Math.max(value, 1) },
            panel: { x: id === 'knob1' ? 16 : 104, y: 16, w: 72, h: 96 },
            pos: { x: -220, y: 160 },
          },
        },
        {
          op: 'connect',
          from: { node: id, port: 'out' },
          to: { node, port },
          inspectorControl: true,
        },
      ]);
      if (!result.ok) throw new Error(result.error.message);
    },
    { id, node, port },
  );
}
/** Choose a real work file and pause its first asset write until the test releases it. */
async function startSlowImport(page: Page, whileChoosing?: () => Promise<void>) {
  const data = Uint8Array.of(1, 2, 3);
  const doc = emptyDocument('Imported work');
  doc.files['assets/sample.bin'] = {
    bytes: data.length,
    hash: await sha256(data),
    type: 'application/octet-stream',
  };
  const file = await writeWorkFile(doc, async () => data);
  await kit(page, k => {
    const put = k.assets.put.bind(k.assets);
    k.assets.put = async (bytes: Uint8Array) => {
      await new Promise<void>(resolve => (k.releaseAssetWrite = resolve));
      return put(bytes);
    };
  });
  await page.getByTestId('patch-menu').click();
  const choosing = page.waitForEvent('filechooser');
  await page.getByTestId('menu-import').click();
  const chooser = await choosing;
  await whileChoosing?.();
  await chooser.setFiles({
    name: 'example.denkit',
    mimeType: 'application/zip',
    buffer: Buffer.from(file.bytes),
  });
  await page.waitForFunction(() => !!(window as any).__kit.releaseAssetWrite);
}
async function typeValue(page: Page, port: string, text: string) {
  const inspector = page.getByTestId('inspector');
  const field = inspector.locator(`.value-field[title^="${port}:"]`);
  await field.dblclick();
  const input = inspector.locator('.value-input');
  await input.fill(text);
  await input.press('Enter');
  await field.waitFor();
}
async function openModuleSettings(page: Page) {
  const settings = page.getByTestId('module-settings');
  if ((await settings.getAttribute('open')) === null)
    await settings.locator(':scope > summary').click();
}
async function handle(page: Page, node: string, port: string, type: 'source' | 'target') {
  const el = page.locator(
    `.vue-flow__node[data-id="${node}"] .vue-flow__handle[data-handleid="${port}"].${type}`,
  );
  await el.waitFor();
  const box = (await el.boundingBox())!;
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}
async function dragBetween(page: Page, a: { x: number; y: number }, b: { x: number; y: number }) {
  await page.mouse.move(a.x, a.y);
  await page.mouse.down();
  for (let k = 1; k <= 12; k++)
    await page.mouse.move(a.x + ((b.x - a.x) * k) / 12, a.y + ((b.y - a.y) * k) / 12);
  await page.mouse.up();
}

describe('the Sound view', () => {
  it('adds modules from the docked palette (click and drag) and from the search popup', async () => {
    const { page, errors } = await fresh();
    const n0 = await nodeCount(page);
    await page.click('.grid-palette .catgrid button:has-text("Filter")');
    await page.click('.grid-palette .tile[data-type="den.characterFilter"]');
    assert.equal(await nodeCount(page), n0 + 1);
    assert.equal(
      await kit(page, k => k.doc.value.nodes[k.selection.value[0]].type),
      'den.characterFilter',
    );
    await page
      .locator('.grid-palette .tile[data-type="den.characterFilter"]')
      .dragTo(page.locator('[data-testid=sound-view]'), { targetPosition: { x: 200, y: 500 } });
    assert.equal(await nodeCount(page), n0 + 2);
    // Search popup: Tab on the canvas, type, Enter.
    await page.locator('[data-testid=sound-view]').click({ position: { x: 20, y: 20 } });
    await page.keyboard.press('Tab');
    await page.fill('[data-testid=palette-search]', 'reverb');
    await page.keyboard.press('Enter');
    assert.equal(await nodeCount(page), n0 + 3);
    assert.ok(
      await kit(page, k =>
        Object.values<any>(k.doc.value.nodes).some((n: any) => n.type === 'den.algorithmicReverb'),
      ),
    );
    // Singletons are disabled in the palette.
    await page.click('.grid-palette .catgrid button:has-text("I/O")');
    assert.ok(await page.locator('.grid-palette .tile[data-type="kit.out"].disabled').count());
    assert.deepEqual(errors, []);
    await page.close();
  });

  for (const [target, selector] of [
    ['module title', '.vue-flow__node[data-id="gain1"] .title'],
    ['port label', '.vue-flow__node[data-id="voice1"] .plabel:text-is("gate")'],
    ['cable', '.vue-flow__edge[aria-label="Edge from aenv1 to mix1"]'],
  ] as const) {
    it(`keeps the block search closed when a ${target} is double-clicked`, async () => {
      const { page } = await fresh();
      const before = await nodeCount(page);
      await page.locator(selector).dblclick();
      assert.equal(await page.getByTestId('palette-search').count(), 0);
      assert.equal(await nodeCount(page), before);
      await page.close();
    });
  }

  for (const gesture of ['Tab and pan', 'Tab', 'double-click']) {
    it(`places Noise at the block search corner after ${gesture}`, async () => {
      const { page } = await fresh();
      const sound = page.getByTestId('sound-view');
      if (gesture === 'double-click') {
        await sound.dblclick({ position: { x: 50, y: 32 } });
      } else {
        await sound.focus();
        await page.keyboard.press('Tab');
      }
      const search = page.getByRole('combobox', { name: 'Add a block' });
      await search.fill('noise');
      const corner = (await page.locator('.palette').boundingBox())!;
      if (gesture === 'Tab and pan') {
        const gain = page.locator('.vue-flow__node[data-id="gain1"]');
        const start = (await gain.boundingBox())!;
        await sound.hover({ position: { x: 30, y: 30 } });
        for (let i = 0; i < 5; i++) await page.mouse.wheel(0, 300);
        await frames(page);
        assert.ok(
          (await gain.boundingBox())!.y < start.y - 300,
          'the patch panned under the search',
        );
      }
      await search.press('Enter');
      const noise = page
        .locator('.vue-flow__node')
        .filter({ has: page.getByText('Noise', { exact: true }) });
      const added = (await noise.boundingBox())!;
      // The nearest point on the 12-unit snap grid is at most half a cell away at this zoom.
      assert.ok(Math.abs(added.x - corner.x) <= 6, `Noise x=${added.x}, search x=${corner.x}`);
      assert.ok(Math.abs(added.y - corner.y) <= 6, `Noise y=${added.y}, search y=${corner.y}`);
      await page.close();
    });
  }

  it('closes the block search when a module is clicked and lets Delete remove it', async () => {
    const { page } = await fresh();
    const gain = page.locator('.vue-flow__node[data-id="gain1"]');
    await page.getByTestId('sound-view').focus();
    await page.keyboard.press('Tab');
    const search = page.getByRole('combobox', { name: 'Add a block' });
    await search.waitFor();
    await gain.locator('.title').click();
    assert.equal(await search.count(), 0);
    assert.deepEqual(await kit(page, k => k.selection.value), ['gain1']);
    await page.keyboard.press('Delete');
    assert.equal(await gain.count(), 0);
    await page.keyboard.press('Meta+KeyA');
    assert.equal(await kit(page, k => k.selection.value.length), await nodeCount(page));
    await page.keyboard.press('Escape');
    assert.deepEqual(await kit(page, k => k.selection.value), []);
    await page.close();
  });

  it('dismisses the block search with Escape in the matches or field, and when focus leaves', async () => {
    const { page } = await fresh();
    const sound = page.getByTestId('sound-view');
    const search = page.getByRole('combobox', { name: 'Add a block' });
    await sound.focus();
    await page.keyboard.press('Tab');
    await search.press('Tab');
    assert.ok(
      await page.getByRole('listbox', { name: 'Matches' }).evaluate(el => el.matches(':focus')),
    );
    await page.keyboard.press('Escape');
    assert.equal(await search.count(), 0);

    await page.keyboard.press('Tab');
    await search.press('Escape');
    assert.equal(await search.count(), 0);

    await page.keyboard.press('Tab');
    await search.waitFor();
    await page.getByTestId('palette-filter').focus();
    assert.equal(await search.count(), 0);
    await page.close();
  });

  it('closes the block search on a category or the canvas and adds a clicked match', async () => {
    const { page } = await fresh();
    const sound = page.getByTestId('sound-view');
    const search = page.getByRole('combobox', { name: 'Add a block' });
    await sound.focus();
    await page.keyboard.press('Tab');
    await search.waitFor();
    await page
      .getByTestId('grid-palette')
      .getByRole('button', { name: 'Filter', exact: true })
      .click();
    assert.equal(await search.count(), 0);
    assert.ok(
      await page.locator('.grid-palette .tile[data-type="den.characterFilter"]').isVisible(),
    );

    await sound.focus();
    await page.keyboard.press('Tab');
    await search.waitFor();
    await sound.click({ position: { x: 20, y: 20 } });
    assert.equal(await search.count(), 0);

    const before = await nodeCount(page);
    await page.keyboard.press('Tab');
    await search.fill('reverb');
    await page.getByRole('option', { name: /^Reverb / }).click();
    assert.equal(await search.count(), 0);
    assert.equal(await nodeCount(page), before + 1);
    assert.equal(
      await kit(page, k => k.doc.value.nodes[k.selection.value[0]].type),
      'den.algorithmicReverb',
    );
    await page.close();
  });

  it('uses the arrow keys and Enter to add a match while the block search list has focus', async () => {
    const { page } = await fresh();
    await page.getByTestId('sound-view').focus();
    await page.keyboard.press('Tab');
    const search = page.getByRole('combobox', { name: 'Add a block' });
    await search.fill('filter');
    await search.press('Tab');
    const list = page.getByRole('listbox', { name: 'Matches' });
    assert.ok(await list.evaluate(el => el.matches(':focus')));
    const rows = list.getByRole('option');
    await page.keyboard.press('ArrowDown');
    assert.equal(await rows.nth(1).getAttribute('aria-selected'), 'true');
    await page.keyboard.press('ArrowUp');
    assert.equal(await rows.first().getAttribute('aria-selected'), 'true');
    await page.keyboard.press('ArrowDown');
    const type = await rows.nth(1).getAttribute('data-type');
    const before = await nodeCount(page);
    await page.keyboard.press('Enter');
    assert.equal(await search.count(), 0);
    assert.equal(await nodeCount(page), before + 1);
    assert.equal(await kit(page, k => k.doc.value.nodes[k.selection.value[0]].type), type);
    await page.close();
  });

  it('the search popup adds the top match after typing, even with the mouse resting over the list; moving the mouse still picks a row', async () => {
    const { page, errors } = await fresh();
    await page.locator('[data-testid=sound-view]').click({ position: { x: 20, y: 20 } });
    await page.keyboard.press('Tab');
    await page.waitForSelector('[data-testid=palette-search]');
    const list = (await page.locator('.palette ul').boundingBox())!;
    await page.mouse.move(list.x + list.width / 2, list.y + Math.min(list.height, 300) * 0.6);
    const active = () => page.locator('.palette li.active').getAttribute('data-type');
    const row = (i: number) => page.locator('.palette li[data-type]').nth(i);
    for (const c of 'delay') {
      await page.keyboard.type(c);
      await frames(page);
      assert.equal(
        await active(),
        await row(0).getAttribute('data-type'),
        `after "${c}" the top row is chosen`,
      );
    }
    const second = (await row(1).boundingBox())!;
    await page.mouse.move(second.x + 10, second.y + second.height / 2);
    assert.equal(await active(), await row(1).getAttribute('data-type'));
    await page.keyboard.press('Backspace');
    await page.keyboard.type('y');
    await frames(page);
    const top = await row(0).getAttribute('data-type');
    assert.equal(await active(), top);
    const types = () =>
      kit(page, k => Object.values<any>(k.doc.value.nodes).map((n: any) => n.type));
    const before = await types();
    await page.keyboard.press('Enter');
    const after = await types();
    assert.equal(after.length, before.length + 1);
    assert.equal(
      after.filter((t: string) => t === top).length,
      before.filter((t: string) => t === top).length + 1,
    );
    assert.deepEqual(errors, []);
    await page.close();
  });

  it('patches by dragging between ports; cycles are refused; replacing an input is one undo step', async () => {
    const { page } = await fresh();
    await kit(page, k =>
      k.commit([
        { op: 'addNode', node: { id: 'lfo9', type: 'den.lfo', pos: { x: 0, y: 700 } } },
        { op: 'addNode', node: { id: 'gain9', type: 'kit.gain', pos: { x: 300, y: 700 } } },
      ]),
    );
    await page.evaluate(`window.__kit.loadEpoch.value++`);
    await page.waitForTimeout(500);
    const e0 = await edgeCount(page);
    await dragBetween(
      page,
      await handle(page, 'lfo9', 'out', 'source'),
      await handle(page, 'gain9', 'in', 'target'),
    );
    assert.equal(await edgeCount(page), e0 + 1);
    assert.ok(
      await kit(page, k =>
        Object.values<any>(k.doc.value.edges).some(
          (e: any) => e.from.node === 'lfo9' && e.to.node === 'gain9',
        ),
      ),
    );
    // gain9 → lfo9.rate would close a loop without History: refused, nothing changes.
    await dragBetween(
      page,
      await handle(page, 'gain9', 'out', 'source'),
      await handle(page, 'lfo9', 'rate', 'target'),
    );
    assert.equal(await edgeCount(page), e0 + 1);
    // Drop onto an occupied input: replaces in one transaction; undo restores the original cable.
    const before = await snapshot(page);
    await dragBetween(
      page,
      await handle(page, 'osc1', 'out', 'source'),
      await handle(page, 'gain9', 'in', 'target'),
    );
    assert.ok(
      await kit(page, k =>
        Object.values<any>(k.doc.value.edges).some(
          (e: any) => e.from.node === 'osc1' && e.to.node === 'gain9',
        ),
      ),
    );
    await page.keyboard.press('Control+z');
    assert.equal(await snapshot(page), before);
    await page.close();
  });

  it('a cable lands only between an output and an input: output on output or input on input connects nothing', async () => {
    const { page } = await fresh();
    await kit(page, k =>
      k.commit([
        { op: 'addNode', node: { id: 'lfo9', type: 'den.lfo', pos: { x: 0, y: 700 } } },
        { op: 'addNode', node: { id: 'lfo8', type: 'den.lfo', pos: { x: 0, y: 860 } } },
        { op: 'addNode', node: { id: 'gain9', type: 'kit.gain', pos: { x: 300, y: 700 } } },
        { op: 'addNode', node: { id: 'gain8', type: 'kit.gain', pos: { x: 300, y: 860 } } },
      ]),
    );
    await page.evaluate(`window.__kit.loadEpoch.value++`);
    await page.waitForTimeout(500);
    const toasts = () => page.locator('[data-testid=toast]').allInnerTexts();
    const said = await toasts();
    const before = await snapshot(page);
    await dragBetween(
      page,
      await handle(page, 'lfo9', 'out', 'source'),
      await handle(page, 'lfo8', 'out', 'source'),
    );
    await dragBetween(
      page,
      await handle(page, 'gain9', 'in', 'target'),
      await handle(page, 'gain8', 'in', 'target'),
    );
    assert.equal(await snapshot(page), before);
    assert.deepEqual(await toasts(), said);
    // From an input to an output connects, as from the output to the input.
    await dragBetween(
      page,
      await handle(page, 'gain9', 'in', 'target'),
      await handle(page, 'lfo9', 'out', 'source'),
    );
    assert.ok(
      await kit(page, k =>
        Object.values<any>(k.doc.value.edges).some(
          (e: any) =>
            e.from.node === 'lfo9' &&
            e.from.port === 'out' &&
            e.to.node === 'gain9' &&
            e.to.port === 'in',
        ),
      ),
    );
    // An input with a cable, dragged to another input: the cable is lifted by its end there and plugged into the
    // other input, and nothing else changes.
    const plugged = await snapshot(page);
    const moved = plugged.replace(
      '"to":{"node":"gain9","port":"in"}',
      '"to":{"node":"gain8","port":"in"}',
    );
    assert.notEqual(moved, plugged);
    await dragBetween(
      page,
      await handle(page, 'gain9', 'in', 'target'),
      await handle(page, 'gain8', 'in', 'target'),
    );
    assert.equal(await snapshot(page), moved);
    assert.deepEqual(await toasts(), said);
    await page.close();
  });

  it('deletes, copies/pastes and moves with the keyboard and mouse; undo/redo restore exactly', async () => {
    const { page } = await fresh();
    const doc0 = await snapshot(page);
    await page.locator('.vue-flow__node[data-id="filter1"] header').click();
    assert.deepEqual(await kit(page, k => k.selection.value), ['filter1']);
    await page.keyboard.press('Delete');
    assert.equal(await kit(page, k => k.doc.value.nodes.filter1), undefined);
    assert.equal((await waitCompiled(page)).status, 'ok'); // still compiles (osc no longer reaches Out → silence is fine)
    await page.keyboard.press(process.platform === 'darwin' ? 'Meta+z' : 'Control+z');
    assert.equal(await snapshot(page), doc0);
    // Copy/paste the filter: new id, same type and values, no cable to outside nodes.
    await page.locator('.vue-flow__node[data-id="filter1"] header').click();
    await page.keyboard.press('Control+c');
    await page.keyboard.press('Control+v');
    const pasted = await kit(page, k => k.selection.value[0]);
    assert.notEqual(pasted, 'filter1');
    assert.equal(await kit(page, k => k.doc.value.nodes[k.selection.value[0]].type), 'den.filter');
    // Move by dragging the header: one undo step.
    const size0 = await kit(page, k => k.history.size);
    const header = page.locator(`.vue-flow__node[data-id="${pasted}"] header`);
    const box = (await header.boundingBox())!;
    await dragBetween(page, { x: box.x + 20, y: box.y + 8 }, { x: box.x + 220, y: box.y + 128 });
    assert.equal(await kit(page, k => k.history.size), size0 + 1);
    const moved = await kit(page, k => k.doc.value.nodes[k.selection.value[0]].pos);
    assert.ok(moved.x !== 0 || moved.y !== 0);
    await page.close();
  });

  it('a module added again lands beside the last, not on it: ⌘V twice, Tab search twice, the palette seven times; ⌘Z takes each back', async () => {
    const { page } = await fresh();
    const doc0 = await snapshot(page);
    const pos = () => kit(page, k => k.doc.value.nodes[k.selection.value[0]].pos);
    const undo = process.platform === 'darwin' ? 'Meta+z' : 'Control+z';
    // ⌘V twice: the second paste lands beside the first.
    await page.locator('.vue-flow__node[data-id="filter1"] header').click();
    await page.keyboard.press('Control+c');
    await page.keyboard.press('Control+v');
    const first = await pos();
    await page.keyboard.press('Control+v');
    const second = await pos();
    assert.deepEqual(second, { x: first.x + 40, y: first.y + 40 });
    // Tab search twice without moving the view.
    await page.locator('[data-testid=sound-view]').click({ position: { x: 400, y: 30 } });
    for (const q of ['reverb', 'delay']) {
      await page.keyboard.press('Tab');
      await page.fill('[data-testid=palette-search]', q);
      await page.keyboard.press('Enter');
    }
    // The docked palette seven times.
    for (let i = 0; i < 7; i++) await page.click('.grid-palette .tile[data-type="den.oscillator"]');
    const places = await kit(page, k =>
      Object.values<any>(k.doc.value.nodes)
        .filter((n: any) => !n.inside)
        .map((n: any) => `${n.pos.x},${n.pos.y}`),
    );
    assert.equal(new Set(places).size, places.length, `two modules share a place: ${places}`);
    // Each add is one operation: undoing them all gives the work back as it was.
    for (let i = 0; i < 11; i++) await page.keyboard.press(undo);
    assert.equal(await snapshot(page), doc0);
    await page.close();
  });

  it('Delete removes only what the view shows: a part made from a box keeps the cables inside it', async () => {
    const { page } = await fresh();
    const node = (id: string) => page.locator(`.vue-flow__node[data-id="${id}"]`);
    const depth = (await node('fdepth1').boundingBox())!,
      cut = (await node('cut1').boundingBox())!;
    // A box from the empty canvas above Filter Depth over it and Cutoff Mod picks their cables too.
    await dragBetween(
      page,
      { x: depth.x + 4, y: depth.y - 20 },
      { x: cut.x + cut.width / 2, y: depth.y + depth.height / 2 },
    );
    assert.deepEqual((await kit(page, k => k.selection.value)).sort(), ['cut1', 'fdepth1']);
    await page.keyboard.press('ControlOrMeta+KeyG');
    const part: string = await kit(page, k => k.doc.value.nodes[k.selection.value[0]].part);
    // A second use of the part, so that its definition stays when the first use goes.
    await page.evaluate(
      p =>
        (window as any).__kit.commit([
          { op: 'addNode', node: { type: 'kit.part', part: p, pos: { x: 0, y: 600 } } },
        ]),
      part,
    );
    const inside = () =>
      kit(page, k =>
        Object.values<any>(k.doc.value.edges)
          .filter((e: any) => k.doc.value.nodes[e.from.node]?.inside)
          .map((e: any) => `${e.from.node}.${e.from.port}->${e.to.node}.${e.to.port}`)
          .sort(),
      );
    const cables = await inside();
    assert.ok(cables.includes('fdepth1.out->cut1.octaves'), cables.join(', '));
    await page.keyboard.press('Delete');
    assert.equal(
      await kit(
        page,
        k => Object.values<any>(k.doc.value.nodes).filter((n: any) => n.type === 'kit.part').length,
      ),
      1,
    );
    assert.deepEqual(await inside(), cables);
    await page.close();
  });

  it('draws each module where the work puts it, from the first frame; a dragged one lands on the grid', async () => {
    // Every place each module is drawn at, as the page shows it.
    const { page } = await openKit(h, {
      initScript: `window.__places = {};
        new MutationObserver(() => {
          for (const n of document.querySelectorAll('.vue-flow__node')) {
            const seen = (window.__places[n.dataset.id] ??= []);
            if (seen.at(-1) !== n.style.transform) seen.push(n.style.transform);
          }
        }).observe(document, { subtree: true, childList: true, attributes: true, attributeFilter: ['style'] });`,
    });
    await waitCompiled(page);
    const nodes: Array<{ id: string; x: number; y: number }> = await kit(page, k =>
      Object.values<any>(k.doc.value.nodes).map(n => ({ id: n.id, ...n.pos })),
    );
    const between = nodes.find(n => n.x % 12 || n.y % 12);
    // The starter's layout puts modules between points of the grid.
    assert.ok(between);
    const places = await page.evaluate(() => (window as any).__places);
    for (const n of nodes) assert.deepEqual(places[n.id], [`translate(${n.x}px, ${n.y}px)`], n.id);
    const header = page.locator(`.vue-flow__node[data-id="${between.id}"] header`);
    const box = (await header.boundingBox())!;
    await dragBetween(page, { x: box.x + 20, y: box.y + 8 }, { x: box.x + 85, y: box.y + 47 });
    const pos = await page.evaluate(
      id => (window as any).__kit.doc.value.nodes[id].pos,
      between.id,
    );
    assert.notDeepEqual(pos, { x: between.x, y: between.y });
    assert.deepEqual([pos.x % 12, pos.y % 12], [0, 0]);
    assert.equal(
      await page
        .locator(`.vue-flow__node[data-id="${between.id}"]`)
        .evaluate(n => (n as HTMLElement).style.transform),
      `translate(${pos.x}px, ${pos.y}px)`,
    );
    await page.close();
  });

  it("fits the patch in view as the modules are drawn with den-kit's fonts, also when the fonts come late", async () => {
    const { page } = await openKit(h, { holdFonts: 3000 });
    // The modules are drawn before the font of their titles (in the default theme) arrives.
    await page.waitForSelector('.vue-flow__node');
    assert.ok(await page.evaluate(() => !document.fonts.check('700 13px "Schibsted Grotesk"')));
    const view = () =>
      page.evaluate(
        () => document.querySelector<HTMLElement>('.vue-flow__transformationpane')!.style.transform,
      );
    await page.waitForFunction(() => {
      const t = document.querySelector<HTMLElement>('.vue-flow__transformationpane')?.style
        .transform;
      return !!t && t !== 'translate(0px, 0px) scale(1)';
    });
    await page.evaluate(() => document.fonts.ready.then(() => undefined));
    const opened = await view();
    // Shift+1 fits the modules again, with the sizes they have now.
    await page.keyboard.press('Shift+Digit1');
    await page.waitForTimeout(600);
    assert.equal(await view(), opened);
    await page.close();
  });

  it('fits every module in view, also one far from the others, on Shift+1 and when the work opens', async () => {
    const { page } = await fresh();
    // Shift+1 in the same task as the new module, before Vue Flow has measured it.
    await kit(page, k => {
      k.commit([{ op: 'addNode', node: { id: 'far9', type: 'den.lfo', pos: { x: 6000, y: 0 } } }]);
      window.dispatchEvent(
        new KeyboardEvent('keydown', { code: 'Digit1', key: '!', shiftKey: true }),
      );
    });
    const outside = () =>
      page.evaluate(() => {
        const view = document.querySelector('[data-testid=sound-view]')!.getBoundingClientRect();
        return [...document.querySelectorAll<HTMLElement>('.vue-flow__node')]
          .filter(n => {
            const b = n.getBoundingClientRect();
            return (
              b.left < view.left ||
              b.right > view.right ||
              b.top < view.top ||
              b.bottom > view.bottom
            );
          })
          .map(n => n.dataset.id);
      });
    await page.waitForTimeout(600);
    assert.deepEqual(await outside(), []);
    // Zoomed in, the view zooms out again as far as the fit, and no further.
    await page.keyboard.press('Shift+Digit0');
    await page.waitForTimeout(400);
    const pane = page.locator('[data-testid=sound-view]');
    const box = (await pane.boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.keyboard.down('Control');
    for (let i = 0; i < 40; i++) await page.mouse.wheel(0, 200);
    await page.keyboard.up('Control');
    await page.waitForTimeout(300);
    assert.deepEqual(await outside(), []);
    // The work opened again: its first view shows every module too.
    await kit(page, k => k.loadEpoch.value++);
    await page.waitForTimeout(800);
    assert.deepEqual(await outside(), []);
    await page.close();
  });

  it("draws every cable to its ports when den-kit's fonts come late, in the patch and inside a part", async () => {
    // A work with a part of three modules.
    const { page: first } = await fresh();
    for (const [i, id] of ['osc1', 'filter1', 'vca1'].entries())
      await first.click(`.vue-flow__node[data-id="${id}"] header`, {
        modifiers: i ? ['Shift'] : [],
      });
    await first.keyboard.press('Control+KeyG');
    await first.waitForSelector('[data-testid=toast]:has-text("Made a part")');
    const use: string = await kit(first, k => k.selection.value[0]);
    await kit(first, k => k.saveNow());
    // The record once the host keeps the part: what a reload opens.
    const work: string = await kit(first, async k => {
      for (;;) {
        const kept: string | null = await k.host.storage.read('den-kit:editor:work');
        if (kept?.includes(k.selection.value[0])) return kept;
        await new Promise(resolve => setTimeout(resolve, 100));
      }
    });
    await first.close();
    // The work opened with every font file held back, in a theme whose font changes the width
    // of a short title.
    const open = async () =>
      (
        await openKit(h, {
          holdFonts: 6000,
          initScript: `localStorage.setItem('den-kit:editor:work', ${JSON.stringify(work)});
            localStorage.setItem('den-kit:theme', 'plate-light');`,
        })
      ).page;
    // The font of the modules' titles in that theme has not arrived yet.
    const titleFontLate = (p: Page) =>
      p.evaluate(() => !document.fonts.check('600 13px "Inter Tight"'));
    // The cables shown that do not start and end at their ports, once the fonts are in.
    const offPorts = async (p: Page): Promise<string[]> => {
      await p.evaluate(() => document.fonts.ready.then(() => undefined));
      await p.waitForTimeout(300);
      return kit(p, k => {
        const off: string[] = [];
        for (const g of document.querySelectorAll<SVGGElement>('.vue-flow__edge')) {
          const e = k.doc.value.edges[g.dataset.id!];
          const path = g.querySelector<SVGPathElement>('path.cable');
          if (!e || !path) continue;
          const port = (node: string, id: string, type: string) =>
            document
              .querySelector(
                `.vue-flow__node[data-id="${node}"] .vue-flow__handle.${type}[data-handleid="${id}"]`,
              )!
              .getBoundingClientRect();
          const at = (length: number) => {
            const p = path.getPointAtLength(length);
            return new DOMPoint(p.x, p.y).matrixTransform(path.getScreenCTM()!);
          };
          const from = port(e.from.node, e.from.port, 'source');
          const to = port(e.to.node, e.to.port, 'target');
          const start = at(0);
          const end = at(path.getTotalLength());
          const startGap = Math.hypot(start.x - from.right, start.y - (from.top + from.height / 2));
          // Between modules side by side, a cable ends in a short arrow before the port.
          const endGap = g.querySelector('.kit-edge.adjacent')
            ? 0
            : Math.hypot(end.x - to.left, end.y - (to.top + to.height / 2));
          if (startGap > 0.5 || endGap > 0.5)
            off.push(
              `${e.from.node}.${e.from.port} → ${e.to.node}.${e.to.port}: ${startGap.toFixed(1)} px, ${endGap.toFixed(1)} px`,
            );
        }
        return off;
      });
    };
    // The patch, drawn before the fonts arrive.
    const page = await open();
    await page.waitForSelector(`.vue-flow__node[data-id="${use}"]`);
    assert.ok(await titleFontLate(page));
    assert.deepEqual(await offPorts(page), []);
    await page.close();
    // Inside the part, gone into before the fonts arrive.
    const inside = await open();
    // Not a double-click: the use is clicked once it is in view, which is once the fonts are in.
    assert.ok(await inside.evaluate(id => (window as any).__kit.enterPart(id), use));
    await inside.waitForSelector('[data-testid=part-crumbs]');
    assert.ok(await titleFontLate(inside));
    assert.deepEqual(await offPorts(inside), []);
    await inside.close();
  });

  it('modules selected with a box keep their knobs and clicks, also when a later selection is made', async () => {
    const { page } = await fresh();
    const node = (id: string) => page.locator(`.vue-flow__node[data-id="${id}"]`);
    const env = (await node('fenv1').boundingBox())!,
      depth = (await node('fdepth1').boundingBox())!;
    // A box from the empty canvas above Filter Env over it and Filter Depth.
    await dragBetween(
      page,
      { x: env.x - 10, y: env.y - 20 },
      { x: depth.x + depth.width / 2, y: env.y + env.height / 2 },
    );
    assert.deepEqual((await kit(page, k => k.selection.value)).sort(), ['fdepth1', 'fenv1']);
    const pos = () => kit(page, k => [k.doc.value.nodes.fenv1.pos, k.doc.value.nodes.fdepth1.pos]);
    const at = await pos();
    const turn = async () => {
      const knob = (await node('fenv1').locator('.grid-knob.big svg').first().boundingBox())!;
      await dragBetween(
        page,
        { x: knob.x + knob.width / 2, y: knob.y + knob.height / 2 },
        { x: knob.x + knob.width / 2, y: knob.y - 40 },
      );
    };
    const attack0 = await kit(page, k => k.doc.value.nodes.fenv1.values.attack);
    await turn();
    assert.ok((await kit(page, k => k.doc.value.nodes.fenv1.values.attack)) > attack0);
    assert.deepEqual(await pos(), at);
    // ⌘-click takes one module out of the selection.
    await node('fdepth1')
      .locator('header')
      .click({ modifiers: ['ControlOrMeta'] });
    assert.deepEqual(await kit(page, k => k.selection.value), ['fenv1']);
    // After a click on empty canvas, ⌘A selects every module, and their knobs still turn.
    await page.mouse.click(env.x - 10, env.y - 20);
    await page.keyboard.press('ControlOrMeta+KeyA');
    const attack1 = await kit(page, k => k.doc.value.nodes.fenv1.values.attack);
    await turn();
    assert.ok((await kit(page, k => k.doc.value.nodes.fenv1.values.attack)) > attack1);
    assert.deepEqual(await pos(), at);
    // Dragging one of the selected modules by its title still moves them all.
    const title = (await node('fenv1').locator('header').boundingBox())!;
    await dragBetween(
      page,
      { x: title.x + 20, y: title.y + 8 },
      { x: title.x + 20, y: title.y + 8 + 48 },
    );
    const [envAt, depthAt] = await pos();
    assert.ok(envAt.y > at[0].y);
    assert.equal(depthAt.y - at[1].y, envAt.y - at[0].y);
    await page.close();
  });

  it('turning a face knob changes the AudioParam value without recompiling, as one undo step', async () => {
    const { page } = await fresh();
    const started = await kit(page, k => k.compiler.stats.started);
    const size0 = await kit(page, k => k.history.size);
    const knob = page.locator('.vue-flow__node[data-id="filter1"] .grid-knob.big svg').first();
    const box = (await knob.boundingBox())!;
    await dragBetween(
      page,
      { x: box.x + box.width / 2, y: box.y + box.height / 2 },
      { x: box.x + box.width / 2, y: box.y - 60 },
    );
    const res = await kit(page, k => k.doc.value.nodes.filter1.values.resonance);
    assert.ok(res > 0.9, `resonance ${res}`);
    assert.equal(await kit(page, k => k.history.size), size0 + 1);
    await page.waitForTimeout(200);
    assert.equal(await kit(page, k => k.compiler.stats.started), started);
    await page.close();
  });

  it('arrow keys and the wheel on another module start a new undo step', async () => {
    const { page } = await fresh();
    const pos = () => kit(page, k => [k.doc.value.nodes.filter1.pos, k.doc.value.nodes.osc1.pos]);
    const pos0 = await pos();
    const size0 = await kit(page, k => k.history.size);
    // Arrows on filter1, then right away on osc1: two steps; ⌘Z puts back only osc1.
    await page.locator('.vue-flow__node[data-id="filter1"] header').click();
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('ArrowDown');
    await page.locator('.vue-flow__node[data-id="osc1"] header').click();
    await page.keyboard.press('ArrowDown');
    assert.equal(await kit(page, k => k.history.size), size0 + 2);
    const [filterMoved] = await pos();
    await page.keyboard.press('Control+z');
    assert.deepEqual(await pos(), [filterMoved, pos0[1]]);
    await page.keyboard.press('Control+z');
    assert.deepEqual(await pos(), pos0);
    // The wheel on filter1's knob, then right away on gain1's: ⌘Z puts back only the gain.
    const values = () =>
      kit(page, k => [
        k.doc.value.nodes.filter1.values.resonance,
        k.doc.value.nodes.gain1.values.gain,
      ]);
    const values0 = await values();
    const size1 = await kit(page, k => k.history.size);
    const wheelOn = async (id: string) => {
      const knob = page.locator(`.vue-flow__node[data-id="${id}"] .grid-knob svg`).first();
      const box = (await knob.boundingBox())!;
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      await page.mouse.wheel(0, -100);
    };
    await wheelOn('filter1');
    await wheelOn('gain1');
    const [resTurned, gainTurned] = await values();
    assert.ok(resTurned !== values0[0] && gainTurned !== values0[1], 'both knobs turned');
    assert.equal(await kit(page, k => k.history.size), size1 + 2);
    await page.keyboard.press('Control+z');
    assert.deepEqual(await values(), [resTurned, values0[1]]);
    await page.close();
  });

  describe('patch knob travel', () => {
    const knob = (page: Page, node: string) =>
      page.locator(`.vue-flow__node[data-id="${node}"] .grid-knob.big svg`).first();

    it('keeps both filter knobs in place as the cutoff changes from Hz to kHz', async () => {
      const { page, errors } = await fresh();
      await kit(page, k =>
        k.commit([
          { op: 'disconnectInput', to: { node: 'filter1', port: 'cutoff' } },
          { op: 'setValue', node: 'filter1', port: 'cutoff', value: 800 },
        ]),
      );
      const filter = page.locator('[data-node="filter1"]');
      const labels = filter.locator('.grid-knob.big .label');
      const layout = () =>
        filter.evaluate(node => {
          const { width, height } = node.getBoundingClientRect();
          const knobs = Array.from(node.querySelectorAll('.grid-knob.big svg'), svg => {
            const { x, y } = svg.getBoundingClientRect();
            return { x, y };
          });
          return { width, height, knobs };
        });
      await page.mouse.move(0, 0);
      await frames(page);
      assert.deepEqual(await labels.allInnerTexts(), ['Cutoff', 'Res']);
      const initial = await layout();
      assert.equal(initial.knobs[0]!.y, initial.knobs[1]!.y);
      const dial = knob(page, 'filter1');
      await dial.hover();
      assert.deepEqual(await labels.allInnerTexts(), ['800 Hz', 'Res']);
      assert.deepEqual(await layout(), initial);
      const box = (await dial.boundingBox())!;
      await page.mouse.down();
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2 - 100, { steps: 5 });
      assert.deepEqual(await labels.allInnerTexts(), ['20.00 kHz', 'Res']);
      assert.deepEqual(await layout(), initial);
      await page.mouse.up();
      await page.mouse.move(0, 0);
      assert.deepEqual(await labels.allInnerTexts(), ['Cutoff', 'Res']);
      assert.deepEqual(await layout(), initial);
      assert.deepEqual(errors, []);
      await page.close();
    });

    it('draws the Dynamics curve inside the graph across the full threshold range', async () => {
      const { page, errors } = await fresh();
      await kit(page, k =>
        k.commit([{ op: 'addNode', node: { id: 'dyn1', type: 'den.dynamics' } }]),
      );
      const curve = page.locator('[data-node="dyn1"] .module-viz path:not([stroke-dasharray])');
      let previousY = Infinity;
      for (const value of [-120, -90, -60, -18, 0, 12, 24]) {
        await page.evaluate(threshold => {
          const k = (window as any).__kit;
          k.commit([{ op: 'setValue', node: 'dyn1', port: 'thresholdDb', value: threshold }]);
        }, value);
        const { inside, endY } = await curve.evaluate(el => {
          const path = el as SVGPathElement;
          const { width, height } = path.ownerSVGElement!.viewBox.baseVal;
          const b = path.getBBox();
          return {
            inside: b.x > 0 && b.y > 0 && b.x + b.width < width && b.y + b.height < height,
            endY: path.getPointAtLength(path.getTotalLength()).y,
          };
        });
        assert.ok(inside, `the curve fits at ${value} dB`);
        assert.ok(endY < previousY, `the output rises as the threshold reaches ${value} dB`);
        previousY = endY;
      }
      assert.deepEqual(errors, []);
      await page.close();
    });

    async function dragBy(page: Page, control: Locator, dx: number, dy: number) {
      await control.hover();
      const box = (await control.boundingBox())!;
      const x = box.x + box.width / 2;
      const y = box.y + box.height / 2;
      await page.mouse.move(x, y);
      await page.mouse.down();
      await page.mouse.move(x + dx, y + dy);
      await page.mouse.up();
    }

    for (const gesture of ['wheel up', 'drag up', 'drag right in the inspector']) {
      it(`continues from gain 3 when you ${gesture}`, async () => {
        const { page } = await fresh();
        await kit(page, k => k.select(['gain1']));
        await typeValue(page, 'gain', '3');
        const dial = knob(page, 'gain1');
        if (gesture === 'wheel up') await dial.dispatchEvent('wheel', { deltaY: -100 });
        else if (gesture === 'drag up') await dragBy(page, dial, 0, -2);
        else await dragBy(page, page.locator('.value-field[title^="gain:"]'), 2, 0);
        const gain = await kit(page, k => k.doc.value.nodes.gain1.values.gain);
        assert.ok(gain > 3 && gain < 3.05, `gain after ${gesture}: ${gain}`);
        await page.close();
      });
    }

    it("increases the Bass starter's Filter Depth from 3 and turns back by the same step", async () => {
      const { page } = await fresh();
      const dial = knob(page, 'fdepth1');
      const amount = () => kit(page, k => k.doc.value.nodes.fdepth1.values.b);
      assert.equal(await amount(), 3);
      await dial.dispatchEvent('wheel', { deltaY: -100 });
      assert.equal(await amount(), 3.08);
      await dial.dispatchEvent('wheel', { deltaY: 100 });
      assert.equal(await amount(), 3);

      // A small step still moves a value many turns below the dial.
      await kit(page, k => k.select(['fdepth1']));
      await typeValue(page, 'b', '-900000.25');
      await dial.dispatchEvent('wheel', { deltaY: 100 });
      assert.equal(await amount(), -900000.33);
      await page.close();
    });

    it('stops at zero on the LFO rate and can turn back up below the log range', async () => {
      const { page } = await fresh();
      await kit(page, k => k.loadStarter('pad'));
      await kit(page, k => k.select(['lfo1']));
      await typeValue(page, 'rate', '0');
      const dial = knob(page, 'lfo1');
      const rate = () => kit(page, k => k.doc.value.nodes.lfo1.values.rate);
      await dial.dispatchEvent('wheel', { deltaY: 100 });
      assert.equal(await rate(), 0);
      await dial.dispatchEvent('wheel', { deltaY: -100 });
      const first = await rate();
      assert.ok(first > 0 && first < 0.01, `first step above zero: ${first}`);
      await page.close();
    });

    it('keeps the gain step inside the knob range, pins its pointer, and stops at the port maximum', async () => {
      const { page } = await fresh();
      await kit(page, k => k.select(['gain1']));
      const dial = knob(page, 'gain1');
      const gain = () => kit(page, k => k.doc.value.nodes.gain1.values.gain);
      await typeValue(page, 'gain', '1');
      await dial.dispatchEvent('wheel', { deltaY: -100 });
      assert.equal(await gain(), 1.04);
      await typeValue(page, 'gain', '2');
      const pointer = dial.locator('line');
      const end = await pointer.getAttribute('x2');
      await typeValue(page, 'gain', '3.99');
      assert.equal(await pointer.getAttribute('x2'), end);
      await dial.dispatchEvent('wheel', { deltaY: -100 });
      assert.equal(await gain(), 4);
      await page.close();
    });
  });

  it('a time knob and its inspector field turn on a log scale from 1 ms, like the plugin knobs', async () => {
    const { page } = await fresh();
    const attack = () => kit(page, k => k.doc.value.nodes.aenv1.values.attack);
    await kit(page, k =>
      k.commit([{ op: 'setValue', node: 'aenv1', port: 'attack', value: 0.01 }]),
    );
    // One wheel notch is 2% of the knob: from 1 ms to 5 s on a log scale, 10 ms becomes about 12 ms.
    const knob = page.locator('.vue-flow__node[data-id="aenv1"] .grid-knob.big svg').first();
    const box = (await knob.boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.wheel(0, -100);
    const turned = await attack();
    assert.ok(turned > 0.01 && turned < 0.013, `attack after a wheel notch: ${turned}`);
    // Dragging the inspector field 10 px (240 px is the whole range) moves it by a step of the same kind.
    await kit(page, k =>
      k.commit([{ op: 'setValue', node: 'aenv1', port: 'attack', value: 0.01 }]),
    );
    await kit(page, k => k.select(['aenv1']));
    const field = page.locator('[data-testid=inspector] .value-field[title^="attack:"]');
    const at = (await field.boundingBox())!;
    await page.mouse.move(at.x + at.width / 2, at.y + at.height / 2);
    await page.mouse.down();
    await page.mouse.move(at.x + at.width / 2 + 10, at.y + at.height / 2, { steps: 5 });
    await page.mouse.up();
    const dragged = await attack();
    assert.ok(dragged > 0.01 && dragged < 0.02, `attack after a 10 px drag: ${dragged}`);
    await page.close();
  });

  it('a value typed in the inspector is set by Enter; Esc or an empty field leaves it as it was', async () => {
    const { page, errors } = await fresh();
    await kit(page, k => k.select(['fenv1']));
    const field = '[data-testid=inspector] .value-field[title^="attack:"]';
    const input = '[data-testid=inspector] .value-input';
    const attack = () => kit(page, k => k.doc.value.nodes.fenv1.values.attack);
    // Each double-click opens the field focused, with its value selected, so typing
    // replaces it and keys never reach the patch (Backspace there deletes the module).
    const open = async () => {
      await page.dblclick(field);
      await page.waitForSelector(input);
      return page.evaluate(() => {
        const el = document.activeElement as HTMLInputElement;
        return {
          focused: el.classList.contains('value-input'),
          all: el.selectionStart === 0 && el.selectionEnd === el.value.length,
          value: el.value,
        };
      });
    };
    const before = await attack();
    const first = await open();
    assert.ok(first.focused && first.all);
    assert.ok(first.value !== '');
    await page.keyboard.type('0.123');
    await page.keyboard.press('Escape');
    await page.waitForSelector(input, { state: 'detached' });
    assert.equal(await attack(), before);
    assert.deepEqual(await open(), { focused: true, all: true, value: first.value });
    await page.keyboard.type('0.2');
    await page.keyboard.press('Enter');
    await page.waitForSelector(input, { state: 'detached' });
    assert.equal(await attack(), 0.2);
    assert.deepEqual(await open(), { focused: true, all: true, value: '0.2' });
    await page.keyboard.press('Backspace');
    await page.keyboard.press('Enter');
    await page.waitForSelector(input, { state: 'detached' });
    assert.equal(await attack(), 0.2);
    assert.ok(await kit(page, k => !!k.doc.value.nodes.fenv1));
    assert.deepEqual(errors, []);
    await page.close();
  });

  it('reads typed inspector values in the units shown on the patch', async () => {
    const { page, errors } = await fresh();
    await kit(page, k => k.select(['cut1']));
    for (const [text, value] of [
      ['1.5k', 1500],
      ['440 Hz', 440],
      ['1.5 kHz', 1500],
      ['４４０', 440],
    ] as const) {
      await typeValue(page, 'hz', text);
      assert.equal(await kit(page, k => k.doc.value.nodes.cut1.values.hz), value);
    }
    await kit(page, k => k.select(['fenv1']));
    await typeValue(page, 'sustain', '50%');
    await typeValue(page, 'attack', '10ms');
    assert.deepEqual(
      await kit(page, k => [
        k.doc.value.nodes.fenv1.values.sustain,
        k.doc.value.nodes.fenv1.values.attack,
      ]),
      [0.5, 0.01],
    );
    assert.deepEqual(errors, []);
    await page.close();
  });

  it('shows a delay warning on the module and in the inspector until the rhythm fits', async () => {
    const { page, errors } = await fresh();
    await kit(page, k => {
      k.loadStarter('rhythmic');
      k.select(['delay1']);
    });
    const badge = page.locator('[data-id="delay1"] .badge');
    const warning = page.getByTestId('inspector').locator('.issue.warning');
    await typeValue(page, 'beatsLeft', '4');
    assert.equal(await badge.count(), 0);
    await typeValue(page, 'bpm', '119');
    assert.match((await badge.getAttribute('title'))!, /beatsLeft/);
    assert.match(await warning.innerText(), /maxDelaySeconds/);
    assert.ok(
      await warning.evaluate(el => {
        const box = el.getBoundingClientRect();
        const panel = el.closest('.sidebar')!.getBoundingClientRect();
        return box.top >= panel.top && box.bottom <= panel.bottom;
      }),
    );
    await typeValue(page, 'bpm', '120');
    assert.equal(await warning.count(), 0);
    assert.equal(await badge.count(), 0);
    assert.deepEqual(errors, []);
    await page.close();
  });

  it('reports invalid and out-of-range inspector values', async () => {
    const { page, errors } = await fresh();
    await kit(page, k => k.select(['cut1']));
    const hz = () => kit(page, k => k.doc.value.nodes.cut1.values.hz);
    const toast = page.getByTestId('toast').last();
    const original = await hz();
    await typeValue(page, 'hz', 'abc');
    assert.equal(await hz(), original);
    assert.deepEqual(await toast.allTextContents(), ['"abc" is not a value for hz.']);
    await typeValue(page, 'hz', '99999');
    assert.equal(await hz(), 20000);
    assert.deepEqual(await toast.allTextContents(), [
      'hz goes up to 20.00 kHz; it is set to that.',
    ]);
    await typeValue(page, 'hz', '-5');
    assert.equal(await hz(), 20);
    assert.deepEqual(await toast.allTextContents(), [
      'hz goes down to 20.0 Hz; it is set to that.',
    ]);
    assert.deepEqual(errors, []);
    await page.close();
  });

  it('a label or part name typed in the inspector is kept for what it was typed for when a press on the patch empties the selection; Esc leaves it as it was', async () => {
    const { page, errors } = await fresh();
    const label = page.locator('[data-testid=inspector] .row:has(label:text-is("Label")) input');
    const labelOf = (id: string) =>
      page.evaluate(id => (window as any).__kit.doc.value.nodes[id].label ?? null, id);
    const select = (id: string) => page.locator(`.vue-flow__node[data-id="${id}"] header`).click();
    const typeIn = async (field: typeof label, text: string) => {
      await field.click();
      await page.keyboard.press('ControlOrMeta+KeyA');
      await page.keyboard.type(text);
    };
    const pane = page.locator('[data-testid=sound-view]');
    const empty = { x: 500, y: 600 };
    await select('filter1');
    await openModuleSettings(page);
    await typeIn(label, 'Two');
    await pane.click({ position: empty });
    assert.deepEqual(await kit(page, k => k.selection.value), []);
    assert.equal(await labelOf('filter1'), 'Two');
    // A drag on the empty patch (a box selection) empties the selection too.
    await select('filter1');
    await openModuleSettings(page);
    await typeIn(label, 'Four');
    const box = (await pane.boundingBox())!;
    await dragBetween(
      page,
      { x: box.x + empty.x, y: box.y + empty.y },
      { x: box.x + empty.x + 20, y: box.y + empty.y + 20 },
    );
    assert.equal(await labelOf('filter1'), 'Four');
    // A press on another module keeps it for the first one.
    const other = await labelOf('fenv1');
    await select('filter1');
    await openModuleSettings(page);
    await typeIn(label, 'Three');
    await select('fenv1');
    assert.equal(await labelOf('filter1'), 'Three');
    assert.equal(await labelOf('fenv1'), other);
    await select('filter1');
    await openModuleSettings(page);
    await typeIn(label, 'Four');
    await page.keyboard.press('Enter');
    assert.equal(await labelOf('filter1'), 'Four');
    await typeIn(label, 'Five');
    await page.keyboard.press('Escape');
    assert.equal(await labelOf('filter1'), 'Four');
    assert.equal(await label.inputValue(), 'Four');
    // A part's name and description, typed and left by a press on the empty patch.
    await select('filter1');
    await page.keyboard.press('ControlOrMeta+KeyG');
    await page.waitForSelector('[data-testid=toast]:has-text("Made a part")');
    const part: string = await kit(page, k => k.doc.value.nodes[k.selection.value[0]].part);
    const partOf = (id: string) =>
      page.evaluate(id => (window as any).__kit.doc.value.parts[id], id);
    const name = page.locator('[data-testid=part-name]');
    await typeIn(name, 'Tone');
    await pane.click({ position: empty });
    assert.equal((await partOf(part)).name, 'Tone');
    await page.locator(`.vue-flow__node:has([data-testid=part-contents]) header`).click();
    await typeIn(page.locator('[data-testid=part-doc]'), 'Darker');
    await pane.click({ position: empty });
    assert.equal((await partOf(part)).doc, 'Darker');
    await page.locator(`.vue-flow__node:has([data-testid=part-contents]) header`).click();
    await typeIn(name, 'Shade');
    await page.keyboard.press('Escape');
    assert.equal((await partOf(part)).name, 'Tone');
    assert.equal(await name.inputValue(), 'Tone');
    assert.deepEqual(errors, []);
    await page.close();
  });

  it('a name the work changes while it is typed is not saved over it; Esc leaves a description as it was; a number typed for a module is kept for it', async () => {
    const { page, errors } = await fresh();
    const label = page.locator('[data-testid=inspector] .row:has(label:text-is("Label")) input');
    const labelOf = (id: string) =>
      page.evaluate(id => (window as any).__kit.doc.value.nodes[id].label ?? null, id);
    const select = (id: string) => page.locator(`.vue-flow__node[data-id="${id}"] header`).click();
    const typeIn = async (field: typeof label, text: string) => {
      await field.click();
      await page.keyboard.press('ControlOrMeta+KeyA');
      await page.keyboard.type(text);
    };
    const pane = page.locator('[data-testid=sound-view]');
    const empty = { x: 500, y: 600 };
    const named = (name: string) =>
      page.evaluate(
        name =>
          (window as any).__kit.commit([{ op: 'setLabel', node: 'filter1', label: name }], {
            author: { kind: 'ai-llm', take: 't1' },
          }).ok,
        name,
      );
    // The AI names the module while the person types a name: the field shows the AI's, and leaving it saves nothing over it.
    for (const [leave, name] of [
      ['Enter', 'AI one'],
      ['Tab', 'AI two'],
      ['a press on the patch', 'AI three'],
    ] as const) {
      await select('filter1');
      await openModuleSettings(page);
      await typeIn(label, 'Mine');
      assert.equal(await named(name), true);
      assert.equal(await label.inputValue(), name);
      if (leave === 'a press on the patch') await pane.click({ position: empty });
      else await page.keyboard.press(leave);
      assert.equal(await labelOf('filter1'), name, leave);
    }
    // What is typed after that is saved as usual.
    await select('filter1');
    await openModuleSettings(page);
    await typeIn(label, 'Mine');
    assert.equal(await named('AI four'), true);
    await page.keyboard.press('End');
    await page.keyboard.type('!');
    await page.keyboard.press('Enter');
    assert.equal(await labelOf('filter1'), 'AI four!');
    // A number typed in a setting's field and left by a press on the empty patch is saved for its module.
    await select('voice1');
    const held = page.locator('[data-testid=inspector] [data-config=heldCapacity]');
    await typeIn(held, '24');
    await pane.click({ position: empty });
    assert.deepEqual(await kit(page, k => k.selection.value), []);
    assert.equal(await kit(page, k => k.doc.value.nodes.voice1.config.heldCapacity), 24);
    // A part's description: Esc leaves it as it was.
    await select('filter1');
    await page.keyboard.press('ControlOrMeta+KeyG');
    await page.waitForSelector('[data-testid=toast]:has-text("Made a part")');
    const part: string = await kit(page, k => k.doc.value.nodes[k.selection.value[0]].part);
    const describing = page.locator('[data-testid=part-doc]');
    await typeIn(describing, 'A draft');
    await page.keyboard.press('Escape');
    assert.equal(await describing.inputValue(), '');
    await pane.click({ position: empty });
    assert.equal(
      await page.evaluate(id => (window as any).__kit.doc.value.parts[id].doc ?? null, part),
      null,
    );
    assert.deepEqual(errors, []);
    await page.close();
  });

  it("the inspector shows each input's value with its unit once, with Glide and UI inside the panel", async () => {
    const { page } = await fresh();
    await kit(page, k => k.select(['fenv1']));
    const rows = page.locator('[data-testid=inspector] .row:has(.value-field)');
    await rows.first().waitFor();
    assert.deepEqual(await page.getByTestId('inspector').locator('.column').allInnerTexts(), [
      'Glide',
      'UI',
    ]);
    assert.deepEqual(
      (await rows.allInnerTexts()).map(t => t.replace(/\s+/g, ' ').trim()),
      ['attack 3.0 ms +', 'decay 180 ms +', 'sustain 20.0 % +', 'release 120 ms +'],
    );
    for (const [i, name] of ['attack', 'decay', 'sustain', 'release'].entries()) {
      const help = rows.nth(i).getByRole('button', { name: `About ${name}`, expanded: false });
      const glide = rows.nth(i).getByRole('button', { name: `Glide ${name}`, pressed: true });
      const add = rows.nth(i).getByRole('button', { name: `Add ${name} to UI` });
      assert.equal(await help.getAttribute('data-help'), name);
      assert.ok(await help.isVisible());
      assert.equal(await glide.getAttribute('data-glide'), name);
      assert.equal(await add.getAttribute('data-expose'), name);
    }
    for (const id of ['fenv1', 'gain1', 'cut1']) {
      await page.evaluate(m => (window as any).__kit.select([m]), id);
      const outside = await page.evaluate(() => {
        const panel = document.querySelector('[data-testid=inspector]')!.getBoundingClientRect();
        return [
          ...document.querySelectorAll(
            '[data-testid=inspector] button:is([data-expose], [data-glide], [data-help])',
          ),
        ]
          .filter(b => b.getBoundingClientRect().right > panel.right)
          .map(b => b.textContent?.trim());
      });
      assert.deepEqual(outside, [], id);
    }
    await page.close();
  });

  it('keeps parameter values and their units on one line with actions under their headings at minimum width in every theme', async () => {
    const { page, errors } = await fresh();
    await kit(page, k => {
      const result = k.commit([
        {
          op: 'addNode',
          node: { id: 'dyn1', type: 'den.dynamics', values: { thresholdDb: -39.87 } },
        },
        {
          op: 'addNode',
          node: { id: 'dyn2', type: 'den.dynamics', values: { thresholdDb: -120 } },
        },
        {
          op: 'addNode',
          node: { id: 'lfo2', type: 'den.musicalLfo', values: { phaseOffset: -1 } },
        },
        { op: 'addNode', node: { id: 'echo2', type: 'den.delayFx', values: { beatsLeft: 16 } } },
      ]);
      if (!result.ok) throw result.error;
      k.select(['dyn1']);
    });
    const dock = page.getByTestId('inspector-dock');
    await dock.locator('.resizer').hover();
    await page.mouse.down();
    await page.mouse.move(120, 300);
    await page.mouse.up();
    assert.equal((await dock.boundingBox())!.width, 270);
    const inspector = page.getByTestId('inspector');
    const threshold = inspector.locator('.value-field[title^="thresholdDb:"]');
    assert.equal(await threshold.innerText(), '-39.87 dB');
    const release = inspector.locator('.row:has([data-glide=detectorRelease]) label');
    const fine = inspector.getByTestId('fine-tuning');
    for (const [id, value] of [
      ['dyn1', '-39.87 dB'],
      ['dyn2', '-120.0 dB'],
      ['lfo2', '-1.00 cycles'],
      ['echo2', '16.00 beats'],
    ] as const) {
      await page.evaluate(id => (window as any).__kit.select([id]), id);
      if (id === 'dyn1' || id === 'dyn2') {
        assert.equal(await fine.getAttribute('open'), null);
        for (const port of ['thresholdDb', 'ratio', 'attack', 'release'])
          assert.ok(await inspector.locator(`[data-glide="${port}"]`).isVisible(), port);
        assert.ok(await release.isHidden());
        await fine.locator(':scope > summary').click();
        assert.ok(await release.isVisible());
        assert.equal(await release.textContent(), 'detectorRelease');
      }
      assert.ok(await inspector.getByText(value, { exact: true }).isVisible(), value);
      for (const theme of THEMES) {
        const broken = await inspector.evaluate(async (panel, theme) => {
          document.documentElement.dataset.theme = theme;
          await new Promise(requestAnimationFrame);
          await document.fonts.ready;
          const rect = (el: Element) => el.getBoundingClientRect();
          const center = (el: Element) => rect(el).left + rect(el).width / 2;
          return [...panel.querySelectorAll('.row:has(.value-field)')]
            .filter(row => {
              const field = row.querySelector('.value-field')!;
              const text = document.createRange();
              text.selectNodeContents(field);
              const box = text.getBoundingClientRect();
              if (
                text.getClientRects().length !== 1 ||
                box.left < rect(field).left ||
                box.right > rect(field).right
              )
                return true;
              return ['glide', 'target'].some(action => {
                const button = row.querySelector('button.' + action);
                if (!button) return false;
                const header = panel.querySelector('.column.' + action)!;
                return (
                  Math.abs(center(button) - center(header)) > 1 ||
                  rect(button).right > rect(panel).right
                );
              });
            })
            .map(row => row.textContent);
        }, theme.id);
        assert.deepEqual(broken, [], `${id} in ${theme.name}`);
      }
    }
    assert.deepEqual(errors, []);
    await page.close();
  });

  it('removes a dedicated plugin control and its cable together after reopening, with one undo', async () => {
    const { page, errors } = await fresh();
    const before = await snapshot(page);
    await wireKnob(page, 'knob1', 'cut1', 'hz');
    const withControl = await snapshot(page);
    await kit(page, k => k.saveNow());
    await page.evaluate(() => sessionStorage.setItem('kit-e2e-keep', '1'));
    await reloadKit(page);
    await startAudio(page);
    assert.equal((await waitCompiled(page)).status, 'ok');
    assert.equal(await snapshot(page), withControl);
    await page.locator('.vue-flow__node[data-id=cut1] header').click();
    const remove = page.getByRole('button', { name: /^Remove knob1 and disconnect / });
    assert.match((await remove.getAttribute('title'))!, /click to disconnect only/);
    await remove.click();
    assert.equal(await snapshot(page), before);
    assert.ok(await page.locator('[data-expose=hz]').isVisible());
    await page.getByTestId('view-ui').click();
    const knob = page.locator('[data-widget=knob1]');
    assert.equal(await knob.count(), 0);
    await page.keyboard.press('ControlOrMeta+z');
    assert.equal(await snapshot(page), withControl);
    await knob.waitFor();
    await page.keyboard.press('ControlOrMeta+Shift+z');
    assert.equal(await snapshot(page), before);
    await knob.waitFor({ state: 'detached' });
    assert.deepEqual(errors, []);
    await page.close();
  });

  it('keeps the control on Alt-click and when it is wired by hand or shared', async () => {
    const { page, errors } = await fresh();
    await page.locator('.vue-flow__node[data-id=cut1] header').click();
    const cables = await edgeCount(page);
    await wireKnob(page, 'knob1', 'cut1', 'hz');
    const count = await nodeCount(page);
    await page
      .getByRole('button', { name: /^Remove knob1 and disconnect / })
      .click({ modifiers: ['Alt'] });
    assert.equal(await nodeCount(page), count);
    assert.equal(await edgeCount(page), cables);
    const disconnect = page.getByRole('button', { name: /^Disconnect .* from knob1\.out$/ });
    await kit(page, k =>
      k.commit([
        { op: 'connect', from: { node: 'knob1', port: 'out' }, to: { node: 'cut1', port: 'hz' } },
      ]),
    );
    await disconnect.click();
    assert.equal(await nodeCount(page), count);
    assert.equal(await edgeCount(page), cables);
    await wireKnob(page, 'knob2', 'cut1', 'hz');
    await kit(page, k =>
      k.commit([
        {
          op: 'connect',
          from: { node: 'knob2', port: 'out' },
          to: { node: 'filter1', port: 'resonance' },
        },
      ]),
    );
    await page.getByRole('button', { name: /^Disconnect .* from knob2\.out$/ }).click();
    assert.equal(await nodeCount(page), count + 1);
    assert.equal(await edgeCount(page), cables + 1);
    assert.ok(await page.locator('[data-expose=hz]').isVisible());
    assert.ok(
      await kit(page, k =>
        Object.values<any>(k.doc.value.edges).some(
          e => e.from.node === 'knob2' && e.to.node === 'filter1' && e.to.port === 'resonance',
        ),
      ),
    );
    assert.deepEqual(errors, []);
    await page.close();
  });

  it('publishes an input without changing the patch and unpublishes it after reopening', async () => {
    const { page, errors } = await fresh();
    await page.locator('.vue-flow__node[data-id="cut1"] header').click();
    const before = await snapshot(page);
    await page.click('[data-expose="hz"]');
    const published = await snapshot(page);
    const { n, e } = JSON.parse(published);
    const { knob1, ...patch } = n;
    assert.equal(knob1.type, 'ui.knob');
    assert.deepEqual(knob1.binding, { node: 'cut1', port: 'hz' });
    assert.deepEqual(knob1.values, {});
    assert.deepEqual({ n: patch, e }, JSON.parse(before));
    assert.ok(await page.locator('[data-published=hz]').isVisible());
    assert.equal(await page.locator('.vue-flow__node[data-id=knob1]').count(), 0);
    await kit(page, k => k.saveNow());
    await page.evaluate(() => sessionStorage.setItem('kit-e2e-keep', '1'));
    await reloadKit(page);
    await startAudio(page);
    assert.equal((await waitCompiled(page)).status, 'ok');
    assert.equal(await snapshot(page), published);
    await page.locator('.vue-flow__node[data-id=cut1] header').click();
    await page.locator('[data-published=hz]').click();
    assert.equal(await snapshot(page), before);
    assert.ok(await page.locator('[data-expose=hz]').isVisible());
    await page.keyboard.press('ControlOrMeta+z');
    assert.equal(await snapshot(page), published);
    assert.ok(await page.locator('[data-published=hz]').isVisible());
    await page.keyboard.press('ControlOrMeta+Shift+z');
    assert.equal(await snapshot(page), before);
    assert.deepEqual(errors, []);
    await page.close();
  });

  it('shares one value between patch and plugin and lets the user move the control and undo', async () => {
    const { page, errors } = await fresh();
    await page.locator('.vue-flow__node[data-id=cut1] header').click();
    const edges = () => kit(page, k => k.doc.value.edges);
    const hz = () => kit(page, k => k.doc.value.nodes.cut1.values.hz);
    const cables = await edges();
    const originalHz = await hz();
    await page.click('[data-expose=hz]');
    assert.equal(await hz(), originalHz);
    await typeValue(page, 'hz', '440');
    assert.equal(await hz(), 440);
    assert.equal((await waitCompiled(page)).status, 'ok');
    await page.click('[data-testid=view-ui]');
    const widget = page.locator('[data-widget=knob1] dk-knob');
    // Drag the dial that handles pointerdown, after its shadow DOM is visible.
    // The host also contains the label and value rows.
    const dial = widget.locator('.dial');
    await dial.waitFor({ state: 'visible' });
    await dial.hover(); // waits for the scaled plugin layout and pointer target to settle
    const before = await hz();
    assert.equal(Number(await widget.getAttribute('aria-valuenow')), before);
    const box = (await dial.boundingBox())!;
    await dragBetween(
      page,
      { x: box.x + box.width / 2, y: box.y + box.height / 2 },
      { x: box.x + box.width / 2, y: box.y - 40 },
    );
    const after = await hz();
    assert.ok(after > before, `${before} → ${after}`);
    // A double-click returns it to the input's default (1000 Hz), not the bottom of its range.
    await dial.dblclick();
    const reset = await hz();
    assert.ok(Math.abs(reset - 1000) < 1e-6, String(reset));
    assert.deepEqual(await edges(), cables);
    assert.deepEqual(await kit(page, k => k.doc.value.nodes.knob1.values), {});
    await page.selectOption('[data-testid=plugin-theme]', 'neon');
    assert.equal(await kit(page, k => k.doc.value.panel.theme), 'neon');
    // Edit layout: drag the widget.
    await page.click('[data-testid=plugin-edit]');
    const cell = page.locator('[data-widget=knob1]');
    const panelRect = () => kit(page, k => k.doc.value.nodes.knob1.panel);
    const original = await panelRect();
    const cb = (await cell.boundingBox())!;
    const scale = cb.width / original.w;
    await dragBetween(page, { x: cb.x + 10, y: cb.y + 10 }, { x: cb.x + 130, y: cb.y + 50 });
    const moved = await panelRect();
    assert.ok(Math.abs(moved.x - original.x - 120 / scale) <= 1, JSON.stringify(moved));
    assert.ok(Math.abs(moved.y - original.y - 40 / scale) <= 1, JSON.stringify(moved));
    await page.keyboard.press('Control+z');
    assert.deepEqual(await panelRect(), original);
    await page.getByTestId('view-sound').click();
    await frames(page);
    await page.locator('.vue-flow__node[data-id=cut1] header').click();
    // The selection on the plugin must leave the Sound inspector free for this module.
    assert.deepEqual(await kit(page, k => k.selection.value), ['cut1']);
    await page.locator('[data-published=hz]').click();
    assert.equal(await hz(), reset);
    assert.deepEqual(await edges(), cables);
    assert.deepEqual(errors, []);
    await page.close();
  });

  it('codebox: edit in the editor, see a type error at its line, fix it and hear it compile', async () => {
    const { page } = await fresh();
    await kit(page, k =>
      k.commit([
        { op: 'addNode', node: { id: 'box1', type: 'kit.codebox', pos: { x: 0, y: 600 } } },
        { op: 'connect', from: { node: 'gain1', port: 'out' }, to: { node: 'box1', port: 'in' } },
        {
          op: 'connect',
          from: { node: 'box1', port: 'out' },
          to: { node: 'out1', port: 'left' },
          replace: true,
        },
      ]),
    );
    assert.equal((await waitCompiled(page)).status, 'ok', 'the default codebox template compiles');
    await page.evaluate(`window.__kit.loadEpoch.value++`);
    await page.waitForTimeout(400);
    await page.locator('.vue-flow__node[data-id="box1"] button.code').click();
    const source = page.locator('[data-testid=codebox-source]');
    await source.fill(
      "import { defineSubgraph, f32, type Node } from '@unworklet/core';\nexport default defineSubgraph((config: { sampleRate: number }) => ({\n  tick(i: { in: Node<'f32'> }) {\n    return { out: i.in.mul('loud') };\n  },\n}));\n",
    );
    // The code is coloured (keywords, strings), and the colours are the text being edited.
    await page.waitForSelector('[data-testid=codebox-editor] .paint .hljs-keyword');
    assert.equal(
      await page.locator('[data-testid=codebox-editor] .paint').evaluate(e => e.textContent),
      `${await source.inputValue()}\n`,
    );
    await page.click('[data-testid=codebox-editor] button.primary');
    assert.equal((await waitCompiled(page)).status, 'error');
    await page.locator('[data-testid=codebox-issue]').first().waitFor();
    assert.match(await page.locator('[data-testid=codebox-issue]').first().innerText(), /L4/);
    await source.fill(
      "import { defineSubgraph, type Node } from '@unworklet/core';\nexport default defineSubgraph((config: { sampleRate: number }) => ({\n  tick(i: { in: Node<'f32'> }) {\n    return { out: i.in.mul(2).tanh().mul(0.5) };\n  },\n}));\n",
    );
    await page.click('[data-testid=codebox-editor] button.primary');
    assert.equal((await waitCompiled(page)).status, 'ok');
    assert.match(await kit(page, k => k.generated.value.source), /tanh\(\)/);
    await page.close();
  });

  it('codebox: the editor has the keys while open; after Apply they edit the code, and the patch behind never takes them', async () => {
    const { page, errors } = await fresh();
    await kit(page, k => {
      k.commit([
        { op: 'addNode', node: { id: 'box1', type: 'kit.codebox', pos: { x: 0, y: 600 } } },
      ]);
      k.select(['box1']);
    });
    // Opened from the inspector, the focus stays on its button behind the editor.
    await page.click('[data-testid=inspector] button:text-is("Edit code")');
    await page.waitForSelector('[data-testid=codebox-editor]');
    await page.keyboard.press('Backspace');
    assert.ok(await kit(page, k => !!k.doc.value.nodes.box1), 'Backspace deleted the codebox');
    const source = page.locator('[data-testid=codebox-source]');
    await source.click();
    await page.keyboard.press('End');
    await page.keyboard.type(' ');
    await page.click('[data-testid=codebox-editor] button.primary');
    const applied = await source.inputValue();
    assert.equal(await kit(page, k => k.doc.value.nodes.box1?.code), applied);
    await page.keyboard.press('Backspace'); // the space again
    assert.equal((await source.inputValue()).length, applied.length - 1);
    assert.ok(await kit(page, k => !!k.doc.value.nodes.box1), 'Backspace deleted the codebox');
    assert.deepEqual(errors, []);
    await page.close();
  });

  it('codebox: renaming a port in the editor keeps its cable, plugin control and value; removing one says what it disconnected', async () => {
    const { page, errors } = await fresh();
    const box = (inputs: string) =>
      `import { defineSubgraph, type Node } from '@unworklet/core';\nexport default defineSubgraph(() => ({\n  tick(i: { ${inputs
        .split(' ')
        .map(id => `${id}: Node<'f32'>`)
        .join('; ')} }) {\n    return { out: ${inputs
        .split(' ')
        .map(id => `i.${id}`)
        .reduce((a, b) => `${a}.mul(${b})`)} };\n  },\n}));\n`;
    await page.evaluate(
      ([code]) =>
        (window as any).__kit.commit([
          {
            op: 'addNode',
            node: {
              id: 'box1',
              type: 'kit.codebox',
              pos: { x: 0, y: 600 },
              code,
              ports: {
                inputs: [
                  { id: 'in', type: 'signal' },
                  { id: 'amt', type: 'signal' },
                ],
                outputs: [{ id: 'out', type: 'signal' }],
              },
            },
          },
          { op: 'setValue', node: 'box1', port: 'amt', value: 0.3 },
          { op: 'connect', from: { node: 'gain1', port: 'out' }, to: { node: 'box1', port: 'in' } },
          {
            op: 'connect',
            from: { node: 'box1', port: 'out' },
            to: { node: 'out1', port: 'left' },
            replace: true,
          },
        ]),
      [box('in amt')],
    );
    assert.equal((await waitCompiled(page)).status, 'ok');
    await wireKnob(page, 'knob1', 'box1', 'amt');
    const into = () =>
      kit(page, k =>
        Object.values(k.doc.value.edges)
          .filter((e: any) => e.to.node === 'box1')
          .map((e: any) => `${k.doc.value.nodes[e.from.node].type}->${e.to.port}`)
          .sort(),
      );
    assert.deepEqual(await into(), ['kit.gain->in', 'ui.knob->amt']);
    const before = await snapshot(page);

    await page.locator('.vue-flow__node[data-id="box1"] button.code').click();
    const ports = page.locator('[data-testid=codebox-editor] .port input');
    // Overlapping renames: in takes amt's name, and amt becomes level.
    await ports.nth(0).fill('amt');
    await ports.nth(1).fill('level');
    await page.locator('[data-testid=codebox-source]').fill(box('amt level'));
    await page.click('[data-testid=codebox-editor] button.primary');
    assert.equal((await waitCompiled(page)).status, 'ok');
    assert.deepEqual(await into(), ['kit.gain->amt', 'ui.knob->level']);
    assert.deepEqual(await kit(page, k => k.doc.value.nodes.box1.values), { amt: 0, level: 0.3 });
    assert.equal(
      await kit(page, k => k.toasts.value.some((t: any) => /Disconnected/.test(t.text))),
      false,
      'nothing was disconnected',
    );
    // Undone with the editor open, rows that nothing was typed into show the ports again.
    await kit(page, k => k.undo());
    assert.equal(await snapshot(page), before);
    const names = () => ports.evaluateAll(els => els.map(e => (e as HTMLInputElement).value));
    assert.deepEqual(await names(), ['in', 'amt', 'out']);
    // Renamed and applied again, then renamed further and the Apply undone under the typing: the
    // typed rows still stand for their ports, so applying them over the undo renames from the
    // old names.
    await ports.nth(0).fill('amt');
    await ports.nth(1).fill('level');
    await page.locator('[data-testid=codebox-source]').fill(box('amt level'));
    await page.click('[data-testid=codebox-editor] button.primary');
    assert.equal((await waitCompiled(page)).status, 'ok');
    await ports.nth(1).fill('depth');
    await page.locator('[data-testid=codebox-source]').fill(box('amt depth'));
    await kit(page, k => k.undo());
    assert.equal(await snapshot(page), before);
    await page.click('[data-testid=code-notice] button[data-action=overwrite]');
    assert.equal((await waitCompiled(page)).status, 'ok');
    assert.deepEqual(await into(), ['kit.gain->amt', 'ui.knob->depth']);
    assert.deepEqual(await kit(page, k => k.doc.value.nodes.box1.values), { amt: 0, depth: 0.3 });
    // The rename is one step: one undo brings the old names, cables and value back.
    await page.click('[data-testid=codebox-editor] button:text-is("Close")');
    await page.keyboard.press(process.platform === 'darwin' ? 'Meta+z' : 'Control+z');
    assert.equal(await snapshot(page), before);

    // Removing a port still disconnects its cable, and says so.
    await page.locator('.vue-flow__node[data-id="box1"] button.code').click();
    await page.locator('[data-testid=codebox-editor] .port button').nth(1).click();
    await page.locator('[data-testid=codebox-source]').fill(box('in'));
    await page.click('[data-testid=codebox-editor] button.primary');
    assert.equal((await waitCompiled(page)).status, 'ok');
    assert.deepEqual(await into(), ['kit.gain->in']);
    // It names the undo key as the host does: Ctrl+Z on Windows and Linux, ⌘Z on a Mac.
    await page.waitForFunction(() => {
      const kit = (window as any).__kit;
      const undo = kit.keys.name('mod+Z');
      return kit.toasts.value.some(
        (t: { text: string }) =>
          /^Disconnected a cable from ports that are gone: knob\d+\.out → box1\.amt\. /.test(
            t.text,
          ) && t.text.endsWith(`. ${undo} brings it back.`),
      );
    });
    assert.deepEqual(errors, []);
    await page.close();
  });

  it('codebox: removing a part parameter names the cables on both uses and undo restores them', async () => {
    const { page, errors } = await fresh();
    await kit(page, k => {
      const wire = (node: string) => ({
        op: 'connect',
        from: { node: 'mod', port: 'out' },
        to: { node, port: 'amount' },
      });
      const result = k.commit([
        {
          op: 'addNode',
          node: {
            id: 'box',
            type: 'kit.codebox',
            pos: { x: 0, y: 600 },
            ports: {
              inputs: [
                { id: 'in', type: 'signal' },
                { id: 'depth', type: 'signal' },
              ],
              outputs: [{ id: 'out', type: 'signal' }],
            },
          },
        },
        { op: 'connect', from: { node: 'gain1', port: 'out' }, to: { node: 'box', port: 'in' } },
        {
          op: 'connect',
          from: { node: 'box', port: 'out' },
          to: { node: 'out1', port: 'left' },
          replace: true,
        },
        { op: 'makePart', ids: ['box'], id: 'fx', name: 'FX' },
        { op: 'addParam', part: 'fx', node: 'box', port: 'depth', id: 'amount' },
        { op: 'addNode', node: { id: 'fx2', type: 'kit.part', part: 'fx' } },
        { op: 'addNode', node: { id: 'mod', type: 'den.lfo' } },
        wire('fx1'),
        wire('fx2'),
      ]);
      if (!result.ok) throw result.error;
      if (!k.enterPart('fx1')) throw new Error('Cannot open FX');
    });
    assert.equal((await waitCompiled(page)).status, 'ok');
    const before = await snapshot(page);
    await page.locator('.vue-flow__node[data-id="box"] button.code').click();
    const editor = page.getByTestId('codebox-editor');
    await editor.locator('.port button').nth(1).click();
    await editor.locator('button.primary').click();
    const warning = page.getByTestId('toast').filter({ hasText: 'Disconnected 2 cables' });
    await warning.waitFor({ state: 'visible', timeout: 5000 });
    const text = await warning.innerText();
    for (const use of ['fx1', 'fx2']) assert.ok(text.includes(`mod.out → ${use}.amount`), text);
    assert.equal((await waitCompiled(page)).status, 'ok');
    await editor.getByText('Close', { exact: true }).click();
    await page.keyboard.press(process.platform === 'darwin' ? 'Meta+z' : 'Control+z');
    assert.equal(await snapshot(page), before);
    assert.deepEqual(errors, []);
    await page.close();
  });

  it('codebox: a port added in the editor, undone and redone while it is open, is still the port its row renames', async () => {
    const { page, errors } = await fresh();
    const box = (inputs: string) =>
      `import { defineSubgraph, type Node } from '@unworklet/core';\nexport default defineSubgraph(() => ({\n  tick(i: { ${inputs
        .split(' ')
        .map(id => `${id}: Node<'f32'>`)
        .join('; ')} }) {\n    return { out: ${inputs
        .split(' ')
        .map(id => `i.${id}`)
        .reduce((a, b) => `${a}.mul(${b})`)} };\n  },\n}));\n`;
    await page.evaluate(
      ([code]) =>
        (window as any).__kit.commit([
          {
            op: 'addNode',
            node: {
              id: 'box1',
              type: 'kit.codebox',
              pos: { x: 0, y: 600 },
              code,
              ports: {
                inputs: [{ id: 'in', type: 'signal' }],
                outputs: [{ id: 'out', type: 'signal' }],
              },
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
      [box('in')],
    );
    assert.equal((await waitCompiled(page)).status, 'ok');
    const into = () =>
      kit(page, k =>
        Object.values(k.doc.value.edges)
          .filter((e: any) => e.to.node === 'box1')
          .map((e: any) => `${e.from.node}->${e.to.port}`)
          .sort(),
      );
    // An input added in the editor, then a cable and a value for it made outside it.
    await page.locator('.vue-flow__node[data-id="box1"] button.code').click();
    await page.click('[data-testid=codebox-editor] button:text-is("+ input")');
    const ports = page.locator('[data-testid=codebox-editor] .port input');
    await ports.nth(1).fill('amt');
    await page.locator('[data-testid=codebox-source]').fill(box('in amt'));
    await page.click('[data-testid=codebox-editor] button.primary');
    assert.equal((await waitCompiled(page)).status, 'ok');
    await kit(page, k =>
      k.commit([
        { op: 'connect', from: { node: 'gain1', port: 'out' }, to: { node: 'box1', port: 'amt' } },
        { op: 'setValue', node: 'box1', port: 'amt', value: 0.3 },
      ]),
    );
    // Both undone, then both redone, with the editor still open.
    await kit(page, k => (k.undo(), k.undo(), k.redo(), k.redo()));
    assert.deepEqual(await into(), ['gain1->amt', 'gain1->in']);
    // Renamed in the editor, the input keeps its cable and value.
    await ports.nth(1).fill('level');
    await page.locator('[data-testid=codebox-source]').fill(box('in level'));
    await page.click('[data-testid=codebox-editor] button.primary');
    assert.equal((await waitCompiled(page)).status, 'ok');
    assert.deepEqual(await into(), ['gain1->in', 'gain1->level']);
    assert.equal(await kit(page, k => k.doc.value.nodes.box1.values.level), 0.3);
    // One Apply renames in to src and adds another input named in; undone and redone, the new
    // row is still the new input, not the one renamed away from its name.
    await ports.nth(0).fill('src');
    await page.click('[data-testid=codebox-editor] button:text-is("+ input")');
    await ports.nth(2).fill('in');
    await page.locator('[data-testid=codebox-source]').fill(box('src level in'));
    await page.click('[data-testid=codebox-editor] button.primary');
    assert.equal((await waitCompiled(page)).status, 'ok');
    assert.deepEqual(await into(), ['gain1->level', 'gain1->src']);
    await kit(page, k => (k.undo(), k.redo()));
    await ports.nth(2).fill('mod');
    await page.locator('[data-testid=codebox-source]').fill(box('src level mod'));
    await page.click('[data-testid=codebox-editor] button.primary');
    assert.equal((await waitCompiled(page)).status, 'ok');
    assert.deepEqual(await into(), ['gain1->level', 'gain1->src']);
    assert.deepEqual(
      await kit(page, k => k.doc.value.nodes.box1.ports.inputs.map((p: any) => p.id)),
      ['src', 'level', 'mod'],
    );
    // mod renamed to x, then x removed and an input named mod added: the second Apply leaves the
    // ports the first started from. That new mod gets a cable and a value outside the editor, its
    // row is typed c, and both steps are undone and redone: the row is still the new mod.
    await ports.nth(2).fill('x');
    await page.locator('[data-testid=codebox-source]').fill(box('src level x'));
    await page.click('[data-testid=codebox-editor] button.primary');
    assert.equal((await waitCompiled(page)).status, 'ok');
    await page.locator('[data-testid=codebox-editor] .port button').nth(2).click();
    await page.click('[data-testid=codebox-editor] button:text-is("+ input")');
    await ports.nth(2).fill('mod');
    await page.locator('[data-testid=codebox-source]').fill(box('src level mod'));
    await page.click('[data-testid=codebox-editor] button.primary');
    assert.equal((await waitCompiled(page)).status, 'ok');
    await kit(page, k =>
      k.commit([
        { op: 'connect', from: { node: 'gain1', port: 'out' }, to: { node: 'box1', port: 'mod' } },
        { op: 'setValue', node: 'box1', port: 'mod', value: 0.5 },
      ]),
    );
    await ports.nth(2).fill('c');
    await page.locator('[data-testid=codebox-source]').fill(box('src level c'));
    await kit(page, k => (k.undo(), k.undo(), k.redo(), k.redo()));
    await page.click('[data-testid=codebox-editor] button.primary');
    assert.equal((await waitCompiled(page)).status, 'ok');
    assert.deepEqual(await into(), ['gain1->c', 'gain1->level', 'gain1->src']);
    assert.equal(await kit(page, k => k.doc.value.nodes.box1.values.c), 0.5);
    assert.deepEqual(errors, []);
    await page.close();
  });

  it('shows a pending import in the Patch menu and re-enables it after opening the file', async () => {
    const { page } = await fresh();
    await startSlowImport(page);
    await page.getByTestId('patch-menu').click();
    const newWork = page.getByTestId('menu-new');
    const openFile = page.getByTestId('menu-import');
    assert.match(await openFile.innerText(), /Importing…/);
    assert.ok(await openFile.isDisabled());
    assert.ok(await newWork.isDisabled());
    await page.keyboard.press('Control+Alt+n');
    assert.equal(await page.getByTestId('start-screen').count(), 0);

    await kit(page, k => k.releaseAssetWrite());
    await page.waitForFunction(() => (window as any).__kit.doc.value.name === 'Imported work');
    assert.ok(await newWork.isEnabled());
    assert.ok(await openFile.isEnabled());
    assert.match(await openFile.innerText(), /Import…/);
    await page.close();
  });
  it('shows import progress outside the menu and keeps the current work after a stalled write', async () => {
    const { page, errors } = await fresh();
    await page.clock.install();
    await startSlowImport(page);
    const status = page.getByRole('status').filter({ hasText: 'Saving file 1 of 1' });
    assert.ok(await status.isVisible());
    await page.clock.fastForward(120_001);
    await page.getByRole('alert').filter({ hasText: 'Import timed out' }).waitFor();
    assert.equal(await status.count(), 0);
    await page.getByTestId('patch-menu').click();
    for (const item of ['menu-new', 'menu-import'])
      assert.ok(await page.getByTestId(item).isEnabled());
    await kit(page, k => k.releaseAssetWrite());
    await page.waitForTimeout(100);
    assert.equal(await kit(page, k => k.doc.value.name), 'Bass');
    assert.deepEqual(errors, []);
    await page.close();
  });

  it('keeps the import error visible if the start screen opened while choosing a file', async () => {
    const { page } = await fresh();
    await page.clock.install();
    await startSlowImport(page, () => page.keyboard.press('Control+Alt+n'));
    await page.clock.fastForward(120_001);
    const error = page.getByRole('alert').filter({ hasText: 'Import timed out' });
    await error.waitFor();
    const layer = await error.evaluate(el => Number(getComputedStyle(el.parentElement!).zIndex));
    const screen = await page
      .getByTestId('start-screen')
      .evaluate(el => Number(getComputedStyle(el).zIndex));
    assert.ok(layer > screen);
    await page.close();
  });

  it('keeps an open start screen from starting a work while a file is importing', async () => {
    const { page } = await fresh();
    await startSlowImport(page, () => page.keyboard.press('Control+Alt+n'));
    const screen = page.getByTestId('start-screen');
    assert.ok(await screen.getByRole('option').first().isDisabled());
    assert.ok(await screen.getByRole('button', { name: 'Pad', exact: true }).isDisabled());
    await page.keyboard.press('Enter');
    assert.ok(await screen.isVisible());
    assert.equal(await kit(page, k => k.doc.value.name), 'Bass');
    await page.keyboard.press('Escape');
    await kit(page, k => k.releaseAssetWrite());
    await page.waitForFunction(() => (window as any).__kit.doc.value.name === 'Imported work');
    await page.close();
  });
  it('keeps a starter opened during an import and adds no Import step to undo', async () => {
    const { page } = await fresh();
    await startSlowImport(page);
    await kit(page, k => k.loadStarter('pad'));
    const steps = await kit(page, k => k.history.entries().map((step: { id: string }) => step.id));
    await kit(page, k => k.releaseAssetWrite());
    const message =
      'The work file was not opened, because another work was opened while it was read.';
    await page.getByTestId('toast').filter({ hasText: message }).waitFor({ timeout: 5000 });
    assert.equal(await page.getByTestId('patch-name').inputValue(), 'Pad');
    assert.deepEqual(
      await kit(page, k => k.history.entries().map((step: { id: string }) => step.id)),
      steps,
    );
    await page.close();
  });
  it('import refuses broken files with a reason; export → import round-trips', async () => {
    const { page } = await fresh();
    // den-kit keeps one work: the menu says an import replaces it.
    await page.click('[data-testid=patch-menu]');
    assert.equal(
      (await page.textContent('[data-testid=menu-import] .menu-note'))?.trim(),
      'Replaces the current patch',
    );
    await page.click('[data-testid=patch-menu]');
    const newer = writeZip([
      {
        path: 'work.json',
        data: new TextEncoder().encode('{"format":"den-kit/work","version":99}'),
      },
    ]);
    await page.setInputFiles('[data-testid=import-file]', {
      name: 'bad.denkit',
      mimeType: 'application/zip',
      buffer: Buffer.from(newer),
    });
    await page.waitForFunction(() =>
      (window as any).__kit.toasts.value.some((t: { text: string }) =>
        /newer den-kit/.test(t.text),
      ),
    );
    await page.getByTestId('patch-menu').click();
    assert.ok(await page.getByTestId('menu-new').isEnabled());
    assert.match(await page.getByTestId('menu-import').innerText(), /Import…/);
    assert.ok(await page.getByTestId('menu-import').isEnabled());
    await page.setInputFiles('[data-testid=import-file]', {
      name: 'old.denkit.json',
      mimeType: 'application/json',
      buffer: Buffer.from('{"schema":"den-kit/patch","version":4}'),
    });
    await page.waitForFunction(() =>
      (window as any).__kit.toasts.value.some((t: { text: string }) =>
        /not a den-kit work file/.test(t.text),
      ),
    );
    const exported: Uint8Array = await kit(page, k => k.exportWork());
    await kit(page, k => k.loadStarter('chorus'));
    await page.setInputFiles('[data-testid=import-file]', {
      name: 'bass.denkit',
      mimeType: 'application/zip',
      buffer: Buffer.from(exported),
    });
    await page.waitForFunction(() => (window as any).__kit.doc.value.name === 'Bass');
    await page.locator('.vue-flow__node[data-id="filter1"] header').click();
    assert.deepEqual(await kit(page, k => k.selection.value), ['filter1']);
    assert.equal((await waitCompiled(page)).status, 'ok');
    assert.match(await kit(page, k => k.generated.value.source), /filter1/);
    await page.close();
  });
  it('an import that fails says why, and the same file can be chosen again', async () => {
    const { page } = await fresh();
    const exported: Uint8Array = await kit(page, k => k.exportWork());
    await kit(page, k => k.loadStarter('chorus'));
    const file = {
      name: 'bass.denkit',
      mimeType: 'application/zip',
      buffer: Buffer.from(exported),
    };
    // Fail the first disk read and let the next selection read the same file.
    await page.evaluate(() => {
      const read = File.prototype.arrayBuffer;
      File.prototype.arrayBuffer = async () => {
        File.prototype.arrayBuffer = read;
        throw new Error('the file could not be read');
      };
    });
    await page.setInputFiles('[data-testid=import-file]', file);
    await page.waitForFunction(() =>
      (window as any).__kit.toasts.value.some(
        (t: { text: string }) => t.text === 'Import failed: the file could not be read',
      ),
    );
    // The choice is emptied, so the same file can be chosen again.
    assert.equal(
      await page
        .locator('[data-testid=import-file]')
        .evaluate(input => (input as HTMLInputElement).files?.length),
      0,
    );
    await page.setInputFiles('[data-testid=import-file]', file);
    await page.waitForFunction(() => (window as any).__kit.doc.value.name === 'Bass');
    await page.close();
  });
  it('a work opens in one window: a second window says so and saves nothing; once the first closes it opens again', async () => {
    const context = await h.browser.newContext();
    const a = await context.newPage();
    await a.goto(h.url);
    await a.getByTestId('start-screen').waitFor();
    await a.keyboard.press('Escape');
    await waitCompiled(a);
    assert.equal(await kit(a, k => k.commit([{ op: 'setName', name: 'from a' }]).ok), true);
    await kit(a, k => k.saveNow());
    const b = await context.newPage();
    await b.goto(h.url);
    await b.waitForSelector('[data-testid=work-refused]');
    assert.match(
      (await b.textContent('[data-testid=work-refused]')) ?? '',
      /den-kit is already open in another window/,
    );
    // The first window keeps the work; the second wrote nothing over it.
    assert.equal(await kit(a, k => k.commit([{ op: 'setName', name: 'still a' }]).ok), true);
    await kit(a, k => k.saveNow());
    await b.waitForTimeout(1200);
    await a.close();
    const c = await context.newPage();
    await c.goto(h.url);
    await waitCompiled(c);
    assert.equal(await kit(c, k => k.doc.value.name), 'still a');
    assert.equal(await c.$('[data-testid=work-refused]'), null);
    await context.close();
  });
});
