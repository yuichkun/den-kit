// Editing and playing plugin controls, including published parameters.
import assert from 'node:assert/strict';
import { after, before, it } from 'node:test';
import type { Page } from 'playwright';
import { openKit, outputPeak, startHarness, waitCompiled, type Harness } from './harness.ts';

let h: Harness;
before(async () => {
  h = await startHarness({ bridge: false, localBrowser: true });
});
after(async () => {
  await h?.close();
});

async function edit(page: Page) {
  await page.getByTestId('view-ui').click();
  await page.getByTestId('plugin-edit').click();
  return page.getByTestId('plugin-inspector');
}

async function add(page: Page, kind: string) {
  await page.getByTestId('plugin-add').click();
  await page.locator(`[data-insert="${kind}"]`).click();
}

async function publishCutoff(page: Page) {
  await page.locator('.vue-flow__node[data-id="cut1"] header').click();
  await page.locator('[data-expose="hz"]').click();
}

it('duplicates a published knob in UI Edit without taking the source input from the original', async () => {
  const { page, errors } = await openKit(h);
  await waitCompiled(page);
  await publishCutoff(page);
  const inspector = await edit(page);
  await inspector.locator('[data-layer="knob1"]').click();
  await page.keyboard.press('Control+KeyD');
  const duplicate = page.locator('[data-widget=knob2] dk-knob');
  await duplicate.waitFor();
  assert.equal(Number(await duplicate.getAttribute('value')), 300);
  const controls = await page.evaluate(() => {
    const { knob1, knob2 } = (window as any).__kit.doc.value.nodes;
    return [knob1.binding, knob2.binding ?? null];
  });
  assert.deepEqual(controls, [{ node: 'cut1', port: 'hz' }, null]);
  await page.keyboard.press('Control+KeyZ');
  await duplicate.waitFor({ state: 'detached' });
  assert.ok(await page.locator('[data-widget=knob1] dk-knob').isVisible());
  assert.deepEqual(errors, []);
  await page.close();
});

it('changes the presentation of a published number and a standalone switch within their families', async () => {
  const { page, errors } = await openKit(h);
  await waitCompiled(page);
  await publishCutoff(page);
  const inspector = await edit(page);
  await inspector.locator('[data-layer="knob1"]').click();
  const field = inspector.getByLabel('Control', { exact: true });
  const types = () =>
    field.locator('option').evaluateAll(options => options.map(o => o.getAttribute('value')));
  assert.deepEqual(await types(), ['ui.knob', 'ui.slider']);
  await field.selectOption('ui.slider');
  const slider = page.locator('[data-widget=knob1] dk-slider');
  await slider.waitFor();
  assert.equal(Number(await slider.getAttribute('value')), 300);
  assert.deepEqual(await page.evaluate(() => (window as any).__kit.doc.value.nodes.knob1.binding), {
    node: 'cut1',
    port: 'hz',
  });
  await page.keyboard.press('Control+KeyZ');
  await page.locator('[data-widget=knob1] dk-knob').waitFor();
  await add(page, 'toggle');
  assert.deepEqual(await types(), ['ui.toggle', 'ui.button']);
  await field.selectOption('ui.button');
  const toggle = page.locator('[data-widget=toggle1] dk-toggle');
  assert.equal(await toggle.getAttribute('momentary'), '');
  await field.selectOption('ui.toggle');
  assert.equal(await toggle.getAttribute('momentary'), null);
  assert.deepEqual(errors, []);
  await page.close();
});

it('links two parameters together, swaps the axes, plays both and unlinks without losing their values', async () => {
  const { page, errors } = await openKit(h);
  await waitCompiled(page);
  await publishCutoff(page);
  const inspector = await edit(page);
  await add(page, 'xy');
  const x = inspector.getByLabel('X axis', { exact: true });
  const y = inspector.getByLabel('Y axis', { exact: true });
  assert.ok(await x.isDisabled());
  await add(page, 'slider');
  await add(page, 'toggle');
  await inspector.locator('[data-layer=xy1]').click();
  const bindings = () => page.evaluate(() => (window as any).__kit.doc.value.nodes.xy1.xyBindings);
  assert.equal(await x.locator('option[value=toggle1]').count(), 0);
  await x.selectOption('knob1');
  assert.equal(await bindings(), undefined);
  assert.ok(await y.locator('option[value=knob1]').isDisabled());
  await y.selectOption('slider1');
  assert.deepEqual(await bindings(), { x: 'knob1', y: 'slider1' });
  await page.keyboard.press('Control+KeyZ');
  assert.equal(await bindings(), undefined);
  assert.equal(await x.inputValue(), '');
  await page.keyboard.press('Control+Shift+KeyZ');
  assert.equal(await y.inputValue(), 'slider1');
  await inspector.getByRole('button', { name: 'Swap axes' }).click();
  assert.deepEqual(await bindings(), { x: 'slider1', y: 'knob1' });
  await page.getByTestId('plugin-play').click();
  const pad = page.locator('[data-widget=xy1] dk-xy .pad');
  // Let the plugin finish scaling from Edit to Play before reading viewport coordinates.
  await pad.hover({ position: { x: 5, y: 5 } });
  const box = (await pad.boundingBox())!;
  await page.mouse.click(box.x + box.width * 0.2, box.y + box.height * 0.25);
  const values = () =>
    page.evaluate(() => {
      const nodes = (window as any).__kit.doc.value.nodes;
      return { level: nodes.slider1.values.value, cutoff: nodes.cut1.values.hz };
    });
  const played = await values();
  assert.ok(Math.abs(played.level - 0.2) < 0.02);
  assert.ok(played.cutoff > 300);
  await page.getByTestId('plugin-edit').click();
  await inspector.locator('[data-layer=xy1]').click();
  await inspector.getByRole('button', { name: 'Unlink' }).click();
  assert.equal(await bindings(), undefined);
  assert.equal(await y.inputValue(), '');
  assert.deepEqual(await values(), played);
  assert.deepEqual(errors, []);
  await page.close();
});

it('plays two published Floats from one pad when their individual controls are hidden', async () => {
  const { page, errors } = await openKit(h);
  await waitCompiled(page);
  const palette = page.getByTestId('grid-palette');
  await palette.getByRole('button', { name: 'Values' }).click();
  const ids: string[] = [];
  for (let i = 0; i < 2; i++) {
    await palette.locator('[data-type="kit.value"]').click();
    ids.push(await page.evaluate(() => (window as any).__kit.selection.value[0]));
    await page.locator('[data-expose=value]').click();
    await page.getByRole('button', { name: 'Hide control' }).click();
  }
  const inspector = await edit(page);
  await add(page, 'xy');
  await inspector.getByLabel('Y axis').selectOption('knob2');
  await inspector.getByLabel('X axis').selectOption('knob1');
  await page.getByTestId('plugin-play').click();
  assert.equal(await page.locator('[data-widget]').count(), 1);
  const pad = page.locator('[data-widget=xy1] dk-xy .pad');
  // Let the plugin finish scaling from Edit to Play before reading viewport coordinates.
  await pad.hover({ position: { x: 5, y: 5 } });
  const box = (await pad.boundingBox())!;
  await page.mouse.click(box.x + box.width / 4, box.y + box.height / 4);
  const read = () =>
    page.evaluate(
      ids => ids.map(id => (window as any).__kit.doc.value.nodes[id].values.value),
      ids,
    );
  const [x, y] = await read();
  assert.ok(Math.abs(x + 0.5) < 0.02 && Math.abs(y - 0.5) < 0.02, JSON.stringify({ x, y, box }));
  await page.keyboard.press('Control+KeyZ');
  assert.deepEqual(await read(), [0, 0]);
  assert.deepEqual(errors, []);
  await page.close();
});

it('protects wired pads and leaves controls private to the patch out of the plugin', async () => {
  const { page, errors } = await openKit(h);
  await waitCompiled(page);
  await page.evaluate(() => {
    const k = (window as any).__kit;
    const result = k.commit([
      {
        op: 'addNode',
        node: { type: 'ui.xy', id: 'pad', panel: { x: 10, y: 10, w: 160, h: 160 } },
      },
      {
        op: 'connect',
        from: { node: 'pad', port: 'x' },
        to: { node: 'filter1', port: 'resonance' },
      },
      { op: 'addNode', node: { type: 'ui.knob', id: 'local', patchOnly: true } },
      { op: 'addNode', node: { type: 'ui.knob', id: 'level' } },
      { op: 'addNode', node: { type: 'ui.slider', id: 'tone' } },
    ]);
    if (!result.ok) throw new Error(result.error.message);
  });
  const inspector = await edit(page);
  await inspector.locator('[data-layer=pad]').click();
  assert.equal(await page.getByRole('button', { name: '+ local', exact: true }).count(), 0);
  const x = inspector.getByLabel('X axis', { exact: true });
  assert.ok(await x.isDisabled());
  assert.ok(await inspector.getByLabel('Y axis', { exact: true }).isDisabled());
  assert.equal(await x.locator('option[value=local]').count(), 0);
  assert.equal(await x.locator('option[value=level], option[value=tone]').count(), 2);
  assert.deepEqual(errors, []);
  await page.close();
});

it('keeps a released Button silent through undo and redo after a long press', async () => {
  const { page, errors } = await openKit(h);
  await waitCompiled(page);
  await page.evaluate(() => {
    const kit = (window as any).__kit;
    const result = kit.commit([
      { op: 'addNode', node: { type: 'den.oscillator', id: 'tone' } },
      {
        op: 'addNode',
        node: { type: 'ui.button', id: 'hold', panel: { x: 90, y: 90, w: 128, h: 64 } },
      },
      {
        op: 'connect',
        from: { node: 'tone', port: 'out' },
        to: { node: 'gain1', port: 'in' },
        replace: true,
      },
      { op: 'connect', from: { node: 'hold', port: 'out' }, to: { node: 'gain1', port: 'gain' } },
    ]);
    if (!result.ok) throw new Error(result.error.message);
  });
  await waitCompiled(page);
  await page.getByTestId('view-ui').click();
  const button = page.locator('[data-widget=hold] dk-toggle');
  const steps = () => page.evaluate(() => (window as any).__kit.history.size);
  const start = await steps();
  await button.hover();
  await page.mouse.down();
  await page.waitForTimeout(1800);
  assert.ok((await outputPeak(page)) > 0.1);
  await page.mouse.up();
  await page.waitForTimeout(300);
  assert.equal(await outputPeak(page), 0);
  assert.equal(await steps(), start + 1);
  for (const key of ['ControlOrMeta+KeyZ', 'ControlOrMeta+Shift+KeyZ']) {
    await page.keyboard.press(key);
    assert.equal(await steps(), key.includes('Shift') ? start + 1 : start);
    assert.equal(await button.getAttribute('aria-pressed'), 'false');
    assert.equal(await outputPeak(page), 0);
  }
  assert.deepEqual(errors, []);
  await page.close();
});
