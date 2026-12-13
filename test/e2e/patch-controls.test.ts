// Patch controls edit the values that play, leaving the module and its cables where they are.
import assert from 'node:assert/strict';
import { after, before, it } from 'node:test';
import type { Locator, Page } from 'playwright';
import { openKit, startHarness, waitCompiled, type Harness } from './harness.ts';

let h: Harness;
before(async () => {
  h = await startHarness({ bridge: false, localBrowser: true });
});
after(async () => {
  await h?.close();
});

async function typeNumber(node: Locator, text: string) {
  await node.locator('.value-field').dblclick();
  const field = node.locator('.value-input');
  await field.fill(text);
  await field.press('Enter');
  await node.locator('.value-field').waitFor();
}
const read = (page: Page, id: string) =>
  page.evaluate(id => (window as any).__kit.doc.value.nodes[id], id);

it('adds Float or Int and lets the patch set a number by typing, dragging and turning', async () => {
  const { page, errors } = await openKit(h);
  await waitCompiled(page);
  const palette = page.getByTestId('grid-palette');
  await palette.getByRole('button', { name: 'Values' }).click();
  const tiles = () =>
    palette.locator('.tile').evaluateAll(list => list.map(el => el.getAttribute('data-type')));
  const values = await tiles();
  for (const type of ['kit.value', 'kit.int', 'ui.toggle', 'ui.button'])
    assert.ok(values.includes(type));
  for (const type of ['ui.scope', 'ui.meter', 'ui.keyboard', 'ui.knob', 'ui.slider'])
    assert.ok(!values.includes(type));
  await palette.locator('[data-type="kit.int"]').click();
  const id = await page.evaluate(() => (window as any).__kit.selection.value[0]);
  const int = page.locator(`[data-node="${id}"]`);
  await typeNumber(int, '11.8');
  assert.equal((await read(page, id)).values.value, 12);
  assert.equal(await int.locator('.value-field').innerText(), '12');
  await int.locator('.grid-knob svg').hover();
  await page.mouse.wheel(0, -100);
  await page.waitForFunction(
    id => (window as any).__kit.doc.value.nodes[id].values.value === 13,
    id,
  );
  const before = await read(page, id);
  await int.locator('.value-field').hover();
  await page.mouse.down();
  const box = (await int.locator('.value-field').boundingBox())!;
  await page.mouse.move(box.x + box.width + 42, box.y, { steps: 6 });
  await page.mouse.up();
  const after = await read(page, id);
  assert.ok(after.values.value > 13 && Number.isInteger(after.values.value));
  assert.deepEqual(after.pos, before.pos);
  await page.keyboard.press('Control+z');
  assert.equal((await read(page, id)).values.value, 13);
  await page.keyboard.press('Delete');
  await page.keyboard.press('Tab');
  await page.getByTestId('palette-search').fill('float');
  await page.getByTestId('palette-search').press('Enter');
  const floatId = await page.evaluate(() => (window as any).__kit.selection.value[0]);
  const float = page.locator(`[data-node="${floatId}"]`);
  await typeNumber(float, '0.125');
  assert.equal((await read(page, floatId)).values.value, 0.125);
  assert.equal(await float.locator('.value-field').innerText(), '0.125');
  await palette.getByRole('button', { name: 'Monitors' }).click();
  assert.deepEqual(await tiles(), ['ui.scope', 'ui.meter']);
  await page.getByTestId('palette-filter').fill('keyboard');
  assert.ok(!(await tiles()).includes('ui.keyboard'));
  assert.deepEqual(errors, []);
  await page.close();
});

it('plays a switch, momentary button and pad, and edits the numbers of placed controls', async () => {
  const { page, errors } = await openKit(h);
  await waitCompiled(page);
  await page.evaluate(() => {
    const k = (window as any).__kit;
    const r = k.commit(
      ['toggle', 'button', 'xy', 'knob', 'slider'].map((kind, i) => ({
        op: 'addNode',
        node: {
          id: kind,
          type: 'ui.' + kind,
          pos: { x: 200 * i, y: 600 },
          panel: { x: i * 120, y: 20, w: 80, h: 80 },
        },
      })),
    );
    if (!r.ok) throw new Error(r.error.message);
  });
  await page.locator('[data-node="xy"]').waitFor();
  await page.keyboard.press('Shift+Digit1');
  const toggle = page.locator('[data-node="toggle"] .gate');
  await toggle.click();
  assert.equal((await read(page, 'toggle')).values.value, true);
  const button = page.locator('[data-node="button"] .gate');
  await button.hover();
  await page.mouse.down();
  assert.equal((await read(page, 'button')).values.value, true);
  await page.mouse.move(10, 10);
  await page.mouse.up();
  assert.equal((await read(page, 'button')).values.value, false);
  await page.evaluate(() => {
    const k = (window as any).__kit;
    const r = k.commit([{ op: 'setControlType', node: 'button', type: 'ui.toggle' }]);
    if (!r.ok) throw new Error(r.error.message);
  });
  await button.click();
  assert.equal((await read(page, 'button')).values.value, true);
  const xy = page.locator('[data-node="xy"] dk-xy');
  await xy.hover();
  const box = (await xy.boundingBox())!;
  await xy.click({ position: { x: box.width * 0.8, y: box.height * 0.2 } });
  const { x, y } = (await read(page, 'xy')).values;
  assert.ok(x > 0.65 && y > 0.65);
  await page.keyboard.press('Control+z');
  assert.deepEqual((await read(page, 'xy')).values, { x: 0.5, y: 0.5 });
  for (const id of ['knob', 'slider']) {
    const node = page.locator(`[data-node="${id}"]`);
    await node.locator('[data-published-port=value]').waitFor();
    await typeNumber(node, '0.375');
    assert.equal((await read(page, id)).values.value, 0.375);
  }
  await page.getByTestId('view-plugin').click();
  for (const kind of ['knob', 'slider']) {
    const el = page.locator(`[data-widget="${kind}"] dk-${kind}`);
    assert.equal(Number(await el.getAttribute('value')), 0.375);
  }
  assert.deepEqual(errors, []);
  await page.close();
});

it('feeds each patch monitor its own signal, without placing it on the plugin', async () => {
  const { page, errors } = await openKit(h);
  await waitCompiled(page);
  await page.evaluate(() => {
    const k = (window as any).__kit;
    const r = k.commit(
      ['scope', 'meter'].flatMap((id, i) => [
        {
          op: 'addNode',
          node: { id, type: 'ui.' + id, patchOnly: true, pos: { x: 240, y: 600 + i * 120 } },
        },
        {
          op: 'addNode',
          node: {
            id: 'level' + i,
            type: 'kit.value',
            values: { value: 0.25 * (i + 1) },
            pos: { x: 0, y: 600 + i * 120 },
          },
        },
        { op: 'connect', from: { node: 'level' + i, port: 'out' }, to: { node: id, port: 'in' } },
      ]),
    );
    if (!r.ok) throw new Error(r.error.message);
  });
  assert.equal((await waitCompiled(page)).status, 'ok');
  await page.waitForFunction(() =>
    ['scope', 'meter'].every((id, i) => {
      const el = document.querySelector(`[data-node="${id}"] dk-scope`) as any;
      if (!el?.analyser) return false;
      const buffer = new Float32Array(el.analyser.fftSize);
      el.analyser.getFloatTimeDomainData(buffer);
      return Math.abs(buffer[buffer.length - 1]! - 0.25 * (i + 1)) < 0.001;
    }),
  );
  assert.equal(
    await page
      .locator('[data-node=scope] [data-published-port], [data-node=meter] [data-published-port]')
      .count(),
    0,
  );
  assert.deepEqual(errors, []);
  await page.close();
});
