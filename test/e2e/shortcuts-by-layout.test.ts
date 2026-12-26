// Exercise editor shortcuts with the letter and physical position reported separately by Chromium.
import assert from 'node:assert/strict';
import { after, before, it } from 'node:test';
import type { CDPSession } from 'playwright';
import { openKit, startHarness, waitCompiled, type Harness } from './harness.ts';

let h: Harness;
before(async () => {
  h = await startHarness();
});
after(async () => {
  await h?.close();
});

const ALT = 1,
  CTRL = 2,
  META = 4,
  SHIFT = 8;
type Stroke = readonly [key: string, code: string];
async function press(cdp: CDPSession, [key, code]: Stroke, modifiers: number) {
  const event = { key: modifiers & SHIFT ? key.toUpperCase() : key, code, modifiers };
  await cdp.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', ...event });
  await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', ...event });
}

const layouts = {
  US: { undo: ['z', 'KeyZ'], redo: ['y', 'KeyY'], all: ['a', 'KeyA'] },
  German: { undo: ['z', 'KeyY'], redo: ['y', 'KeyZ'], all: ['a', 'KeyA'] },
  French: { undo: ['z', 'KeyW'], redo: ['y', 'KeyY'], all: ['a', 'KeyQ'] },
  Russian: { undo: ['я', 'KeyZ'], redo: ['н', 'KeyY'], all: ['ф', 'KeyA'] },
} as const;

for (const [name, { undo, redo, all }] of Object.entries(layouts)) {
  it(`undo and redo a deletion and select the whole patch on the ${name} layout`, async t => {
    const { page, errors } = await openKit(h);
    t.after(() => page.close());
    await waitCompiled(page);
    const cdp = await page.context().newCDPSession(page);
    const nodes = page.locator('.vue-flow__node');
    const osc = page.locator('.vue-flow__node[data-id=osc1]');
    for (const mod of [CTRL, META]) {
      await osc.locator('header').click();
      await page.keyboard.press('Delete');
      assert.equal(await osc.count(), 0);
      await press(cdp, undo, mod);
      assert.equal(await osc.count(), 1, 'undo');
      await press(cdp, redo, mod);
      assert.equal(await osc.count(), 0, 'redo with Y');
      await press(cdp, undo, mod);
      assert.equal(await osc.count(), 1);
      await press(cdp, undo, mod | SHIFT);
      assert.equal(await osc.count(), 0, 'redo with Shift+Z');
      await page.keyboard.press('Control+k');
      await page.locator('[data-testid=ai-input]:focus').waitFor();
      await press(cdp, undo, mod);
      assert.equal(await osc.count(), 1, 'undo from an empty prompt');
      await page.keyboard.press('Escape');
      await press(cdp, all, mod);
      assert.equal(await page.locator('.vue-flow__node.selected').count(), await nodes.count());
      await page.keyboard.press('Escape');
    }
    assert.deepEqual(errors, []);
  });
}

it('French A selects the controls in UI Edit and Option shortcuts work with dead keys', async t => {
  const { page, errors } = await openKit(h);
  t.after(() => page.close());
  await waitCompiled(page);
  const cdp = await page.context().newCDPSession(page);
  await press(cdp, ['Dead', 'KeyE'], META | ALT);
  await page.getByTestId('plugin-edit').click();
  for (let i = 0; i < 2; i++) {
    await page.keyboard.press('Shift+Space');
    await page.keyboard.type('rect');
    await page.keyboard.press('Enter');
    await page.getByTestId('insert-menu').waitFor({ state: 'detached' });
  }
  for (const mod of [CTRL, META]) {
    await page.keyboard.press('Escape');
    await press(cdp, ['q', 'KeyA'], mod);
    assert.equal(await page.locator('[data-shield].selected').count(), 0);
    await press(cdp, layouts.French.all, mod);
    assert.equal(await page.locator('[data-shield].selected').count(), 2);
  }
  await press(cdp, ['Dead', 'KeyN'], META | ALT);
  await page.getByTestId('start-screen').waitFor();
  assert.deepEqual(errors, []);
});

it('the pen keeps layout-specific undo, redo and select all out of the patch', async t => {
  const { page, errors } = await openKit(h);
  t.after(() => page.close());
  await waitCompiled(page);
  const cdp = await page.context().newCDPSession(page);
  const osc = page.locator('.vue-flow__node[data-id=osc1]');
  await osc.locator('header').click();
  await page.keyboard.press('Delete');
  assert.equal(await osc.count(), 0);
  await page.keyboard.press('p');
  const ink = page.locator('[data-ink=patch].active');
  await ink.hover();
  await page.mouse.down();
  await ink.hover({ position: { x: 80, y: 80 } });
  await page.mouse.up();
  const marks = ink.locator('[data-mark]');
  assert.equal(await marks.count(), 1);
  for (const { undo, redo, all } of [layouts.German, layouts.French]) {
    await press(cdp, undo, CTRL);
    assert.equal(await marks.count(), 0);
    assert.equal(await osc.count(), 0);
    await press(cdp, redo, CTRL);
    assert.equal(await marks.count(), 1);
    await press(cdp, undo, META);
    assert.equal(await marks.count(), 0);
    assert.equal(await osc.count(), 0);
    await press(cdp, undo, META | SHIFT);
    assert.equal(await marks.count(), 1);
    await press(cdp, all, CTRL);
    assert.equal(await page.locator('.vue-flow__node.selected').count(), 0);
  }
  assert.deepEqual(errors, []);
});
