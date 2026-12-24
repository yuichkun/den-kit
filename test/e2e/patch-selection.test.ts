// The patch selection after a box selection, adding modules, or undoing an edit, and the sidebar beside it.
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { Locator, Page } from 'playwright';
import { openKit, outputPeak, startHarness, waitCompiled, type Harness } from './harness.ts';

const kit = (page: Page, fn: (k: any) => unknown): Promise<any> =>
  page.evaluate(`(${fn.toString()})(window.__kit)`);
const edgeIds = (page: Page): Promise<string[]> =>
  kit(page, k => Object.keys(k.doc.value.edges).sort());

let h: Harness;
before(async () => {
  h = await startHarness({ bridge: false });
});
after(async () => {
  await h?.close();
});

const node = (page: Page, id: string) => page.locator(`.vue-flow__node[data-id="${id}"]`);
const selected = (page: Page, kind: 'node' | 'edge') =>
  page
    .locator(`.vue-flow__${kind}.selected`)
    .evaluateAll(items => items.map(i => i.getAttribute('data-id')).sort());

/** Drag up from empty canvas below the module, ending just above its top edge. */
async function boxModule(page: Page, id: string, modifier?: string) {
  const box = (await node(page, id).boundingBox())!;
  await page.mouse.move(box.x + 1, box.y + box.height + 6);
  if (modifier) await page.keyboard.down(modifier);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width + 2, box.y - 1, { steps: 8 });
  await page.mouse.up();
  if (modifier) await page.keyboard.up(modifier);
}

describe('box selection on the patch', () => {
  for (const modifier of ['Shift', 'Meta', 'Control', undefined]) {
    it(`a box with ${modifier ?? 'no modifier'} ${modifier ? 'adds to' : 'replaces'} the selection`, async () => {
      const { page } = await openKit(h);
      await waitCompiled(page);
      await node(page, 'out1').locator('header').click();
      await boxModule(page, 'voice1', modifier);
      assert.deepEqual(await selected(page, 'node'), modifier ? ['out1', 'voice1'] : ['voice1']);
      await page.close();
    });
  }

  it('keeps the original cables as the box grows and shrinks, even after Shift is released', async () => {
    const { page } = await openKit(h);
    await waitCompiled(page);
    await boxModule(page, 'out1');
    assert.deepEqual(await selected(page, 'node'), ['out1']);
    const cables = await selected(page, 'edge');
    assert.ok(cables.length);

    const voice = (await node(page, 'voice1').boundingBox())!;
    const env = (await node(page, 'fenv1').boundingBox())!;
    await page.mouse.move(voice.x - 4, voice.y + voice.height + 6);
    await page.keyboard.down('Shift');
    await page.mouse.down();
    await page.keyboard.up('Shift');
    await page.mouse.move(voice.x + voice.width / 2, env.y + env.height / 2, { steps: 8 });
    assert.deepEqual(await selected(page, 'node'), ['fenv1', 'out1', 'voice1']);
    await page.mouse.move(voice.x + voice.width / 2, voice.y + voice.height / 2, { steps: 4 });
    await page.mouse.up();
    assert.deepEqual(await selected(page, 'node'), ['out1', 'voice1']);
    const combined = await selected(page, 'edge');
    await boxModule(page, 'voice1');
    assert.deepEqual(await selected(page, 'node'), ['voice1']);
    const voiceCables = await selected(page, 'edge');
    assert.ok(voiceCables.length);
    assert.deepEqual(combined, [...cables, ...voiceCables].sort());
    await page.close();
  });
});

describe('Assets beside the patch', () => {
  /** Press on the middle of the target, travel by way of these distances from it, in screen pixels, and let go. */
  async function press(page: Page, target: Locator, ...way: [dx: number, dy: number][]) {
    const box = (await target.boundingBox())!;
    const [x, y] = [box.x + box.width / 2, box.y + box.height / 2];
    await page.mouse.move(x, y);
    await page.mouse.down();
    for (const [dx, dy] of way) await page.mouse.move(x + dx, y + dy, { steps: 4 });
    await page.mouse.up();
  }

  it('gives way to the settings of a clicked module, not to a drag, a turned knob or a box', async () => {
    const { page, errors } = await openKit(h);
    await waitCompiled(page);
    const list = page.getByTestId('asset-panel');
    const settings = page.getByTestId('inspector').locator('[data-glide=gain]');
    const title = node(page, 'gain1').locator('header');
    const knob = node(page, 'gain1').locator('.knobs svg');
    await page.getByTestId('assets-tab').click();
    for (const [gesture, act] of [
      ['a knob turned and turned back', () => press(page, knob, [0, -30], [0, 0])],
      ['a dragged module', () => press(page, title, [0, 90])],
      ['a box', () => boxModule(page, 'gain1')],
    ] as const) {
      await act();
      assert.deepEqual(await selected(page, 'node'), ['gain1'], gesture);
      assert.ok(await list.isVisible(), gesture);
    }
    for (const [gesture, act] of [
      ['a click', () => title.click()],
      ['a click that shakes', () => press(page, title, [2, 1])],
      ['a click on a knob', () => knob.click()],
    ] as const) {
      await page.getByTestId('assets-tab').click();
      await act();
      assert.ok(await settings.isVisible(), gesture);
      assert.equal(await list.isVisible(), false, gesture);
    }
    assert.deepEqual(errors, []);
    await page.close();
  });

  it('leaves the keys to the clicked module, and a folded panel folded', async () => {
    const { page, errors } = await openKit(h);
    await waitCompiled(page);
    const title = node(page, 'filter1').locator('header');
    const x = () => kit(page, k => k.doc.value.nodes.filter1.pos.x);
    await page.getByTestId('assets-tab').click();
    const start = await x();
    await title.click();
    await page.keyboard.press('ArrowRight');
    assert.equal(await x(), start + 12);
    await page.getByTestId('assets-tab').click();
    await page.getByTestId('assets-close').click();
    await title.click();
    assert.deepEqual(await selected(page, 'node'), ['filter1']);
    assert.ok(await page.getByTestId('assets-open').isVisible());
    assert.deepEqual(errors, []);
    await page.close();
  });
});

describe('duplicating a selection', () => {
  for (const method of ['box', 'header']) {
    it(`deleting a copy made by ${method} selection keeps the original cables and sound`, async () => {
      const { page } = await openKit(h);
      await waitCompiled(page);
      const before = await edgeIds(page);
      if (method === 'box') {
        await boxModule(page, 'osc1');
        assert.equal((await selected(page, 'edge')).length, 2);
      } else await node(page, 'osc1').locator('header').click();
      await page.keyboard.press('ControlOrMeta+KeyD');
      assert.deepEqual(await selected(page, 'node'), ['osc2']);
      assert.deepEqual(await selected(page, 'edge'), []);
      await page.keyboard.press('Delete');
      assert.equal(await node(page, 'osc2').count(), 0);
      assert.deepEqual(await edgeIds(page), before);
      await waitCompiled(page);
      await page.keyboard.down('a');
      assert.ok((await outputPeak(page, 500)) > 0.005);
      await page.keyboard.up('a');
      await page.close();
    });
  }

  it('ignores the patch selection when nothing is selected on the plugin', async () => {
    const { page } = await openKit(h);
    await waitCompiled(page);
    await page.keyboard.press('ControlOrMeta+KeyA');
    assert.ok((await selected(page, 'node')).includes('osc1'));
    await page.keyboard.press('Control+Alt+KeyE');
    await page.getByTestId('ui-view').waitFor();
    await page.keyboard.press('Control+KeyE');
    await page.waitForSelector('[data-testid=plugin-edit].active');
    const state = () =>
      kit(page, k => ({
        nodes: Object.keys(k.doc.value.nodes),
        edges: Object.keys(k.doc.value.edges),
        history: k.history.size,
      }));
    const before = await state();
    await page.keyboard.press('ControlOrMeta+KeyD');
    assert.deepEqual(await state(), before);
    await page.close();
  });
});

describe('the patch selection after an add', () => {
  it('a module added from the palette or Tab search is all that is selected: Delete keeps the cable selected before', async () => {
    const { page, errors } = await openKit(h);
    await waitCompiled(page);
    const before = await edgeIds(page);
    const cable = await kit(
      page,
      k =>
        Object.values<any>(k.doc.value.edges).find(
          (e: any) => e.from.node === 'aenv1' && e.to.node === 'mix1',
        ).id,
    );
    // A cable selected as a click on it selects it; then a module from the palette.
    await page.evaluate(id => (window as any).__kit.selectEdges([id]), cable);
    await page.waitForSelector('.vue-flow__edge.selected');
    await page.click('.grid-palette .catgrid button:has-text("FX")');
    await page.click('.grid-palette .tile[data-type="den.algorithmicReverb"]');
    const added = await kit(page, k => k.selection.value);
    assert.equal(added.length, 1);
    assert.deepEqual(await kit(page, k => k.edgeSelection.value), []);
    assert.equal(await page.locator('.vue-flow__edge.selected').count(), 0);
    await page.keyboard.press('Delete');
    assert.equal(
      await page.evaluate(id => !!(window as any).__kit.doc.value.nodes[id], added[0]),
      false,
      'the added module is gone',
    );
    assert.deepEqual(await edgeIds(page), before, 'the cable selected before is still there');
    // The same with Tab search.
    await page.evaluate(id => (window as any).__kit.selectEdges([id]), cable);
    await page.locator('[data-testid=sound-view] .vue-flow__pane').hover();
    await page.keyboard.press('Tab');
    await page.fill('[data-testid=palette-search]', 'reverb');
    await page.keyboard.press('Enter');
    assert.deepEqual(await kit(page, k => k.edgeSelection.value), []);
    await page.keyboard.press('Delete');
    assert.deepEqual(await edgeIds(page), before);
    assert.deepEqual(errors, []);
    await page.close();
  });
});

describe('undo on the patch', () => {
  it('nudges only visible modules after undoing and redoing a part', async () => {
    const { page } = await openKit(h);
    await waitCompiled(page);
    const x = () => kit(page, k => k.doc.value.nodes.filter1.pos.x);
    await node(page, 'filter1').locator('header').click();
    await page.keyboard.press('ControlOrMeta+KeyG');
    await page.keyboard.press('Enter');
    await page.getByTestId('part-crumbs').waitFor();
    await node(page, 'filter1').locator('header').click();
    const start = await x();
    await page.keyboard.press('ControlOrMeta+KeyZ');
    await page.keyboard.press('ControlOrMeta+Shift+KeyZ');
    await node(page, 'filter1').waitFor({ state: 'detached' });
    await page.keyboard.press('ArrowRight');
    assert.equal(await x(), start);
    assert.deepEqual(await kit(page, k => k.selection.value), []);
    await page.locator('.mod.part header').click();
    await page.keyboard.press('Enter');
    await node(page, 'filter1').locator('header').click();
    await page.keyboard.press('ArrowRight');
    assert.equal(await x(), start + 12);
    await page.close();
  });

  it('clears the canvas and inspector selection when the selected copies disappear', async () => {
    const { page } = await openKit(h, { startScreen: true, start: false });
    await page.getByTestId('start-screen').locator('[data-card=bass]').click();
    await page.getByTestId('view-sound').click();
    await waitCompiled(page);
    await node(page, 'osc1').locator('header').click();
    await node(page, 'filter1')
      .locator('header')
      .click({ modifiers: ['Shift'] });
    await page.keyboard.press('ControlOrMeta+KeyD');
    assert.deepEqual(await selected(page, 'node'), ['filter2', 'osc2']);
    const inspector = page.getByTestId('inspector');
    await inspector.getByText('2 modules selected').waitFor();
    await page.keyboard.press('ControlOrMeta+KeyZ');
    assert.equal(await node(page, 'filter2').count(), 0);
    assert.equal(await node(page, 'osc2').count(), 0);
    assert.deepEqual(await selected(page, 'node'), []);
    assert.deepEqual(await kit(page, k => k.selection.value), []);
    await inspector.getByText('Select a module to see all of its settings.').waitFor();
    await page.close();
  });

  it('clears the selection when undo removes a module added from the palette', async () => {
    const { page } = await openKit(h);
    await waitCompiled(page);
    await page.click('.grid-palette .catgrid button:has-text("FX")');
    await page.click('.grid-palette .tile[data-type="den.algorithmicReverb"]');
    const added = await selected(page, 'node');
    assert.equal(added.length, 1);
    await page.keyboard.press('ControlOrMeta+KeyZ');
    assert.equal(await node(page, added[0]!).count(), 0);
    assert.deepEqual(await kit(page, k => k.selection.value), []);
    await page.close();
  });
});

describe('writing a comment on the patch', () => {
  const text = (page: Page) => kit(page, k => k.doc.value.nodes.comment1.text);
  async function addComment(page: Page) {
    await waitCompiled(page);
    await page.keyboard.press('Tab');
    await page.getByTestId('palette-search').fill('comment');
    await page.keyboard.press('Enter');
    await node(page, 'comment1').waitFor();
    return page.getByRole('textbox', { name: 'Comment text' });
  }

  it('double-click edits the body and leaving saves the whole edit as one undo step', async () => {
    const { page, errors } = await openKit(h);
    const field = await addComment(page);
    const note = node(page, 'comment1').locator('.note');
    await note.dblclick();
    await field.waitFor();
    assert.equal(await page.getByTestId('palette-search').count(), 0);
    await page.keyboard.type('Bass');
    await page.keyboard.press('Enter');
    await page.keyboard.type('Play it lows');
    await page.keyboard.press('Backspace');
    assert.equal(await text(page), '');
    await node(page, 'out1').locator('header').click();
    assert.equal(await note.innerText(), 'Bass\nPlay it low');
    assert.equal(
      await node(page, 'comment1')
        .locator('.title')
        .evaluate(el => getComputedStyle(el).color),
      await note.evaluate(el => getComputedStyle(el).color),
    );
    await page.keyboard.press('ControlOrMeta+KeyZ');
    assert.equal(await text(page), '');
    assert.deepEqual(errors, []);
    await page.close();
  });

  it('Enter edits the selection, leaving IME keys alone and keeping Esc local', async () => {
    const { page, errors } = await openKit(h);
    const field = await addComment(page);
    await page.keyboard.press('Enter');
    await field.waitFor();
    await page.keyboard.type('First');
    await field.dispatchEvent('keydown', { key: 'Escape', isComposing: true });
    await field.dispatchEvent('keydown', { key: 'Enter', ctrlKey: true, keyCode: 229 });
    assert.equal(await field.inputValue(), 'First');
    await page.keyboard.press('ControlOrMeta+Enter');
    assert.equal(await text(page), 'First');
    await page.keyboard.press('Enter');
    await field.waitFor();
    await page.keyboard.type('Second');
    assert.equal(await field.inputValue(), 'Second');
    await page.keyboard.press('Escape');
    assert.equal(await field.count(), 0);
    assert.equal(await text(page), 'First');
    assert.deepEqual(await selected(page, 'node'), ['comment1']);
    assert.deepEqual(errors, []);
    await page.close();
  });

  it('does not overwrite a concurrent edit or carry a draft to another work with the same module id', async () => {
    const { page, errors } = await openKit(h);
    const field = await addComment(page);
    await page.keyboard.press('Enter');
    await field.fill('Mine');
    await kit(page, k => k.commit([{ op: 'setText', node: 'comment1', text: 'Other' }]));
    let asked = false;
    page.once('dialog', async dialog => {
      asked = true;
      await dialog.dismiss();
    });
    await page.keyboard.press('ControlOrMeta+Enter');
    assert.ok(asked);
    assert.equal(await text(page), 'Other');
    await page.keyboard.press('Enter');
    await field.fill('A draft');
    await kit(page, k => k.replace(k.doc.value, 'Reopen'));
    await field.waitFor({ state: 'detached' });
    assert.equal(await text(page), 'Other');
    assert.deepEqual(errors, []);
    await page.close();
  });
});
