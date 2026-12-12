// Edit box effects in the narrow plugin inspector.
import { after, before, it } from 'node:test';
import assert from 'node:assert/strict';
import type { Locator } from 'playwright';
import type { ElementStyle } from '../../src/work/ui.ts';
import { openKit, startHarness, waitCompiled, type Harness } from './harness.ts';

let h: Harness;
before(async () => {
  h = await startHarness({ bridge: false });
});
after(async () => {
  await h?.close();
});

async function box(id: 'dial' | 'shape', style: ElementStyle) {
  const { page, errors } = await openKit(h, {
    clearStorage: false,
    initScript: "localStorage.setItem('den-kit:inspector-width', '270')",
  });
  await waitCompiled(page);
  await page.getByTestId('view-plugin').click();
  await page.getByTestId('plugin-edit').click();
  await page.evaluate(
    ({ id, style }) => {
      const k = (window as any).__kit;
      const rect = { x: 20, y: 20, w: 140, h: 100 };
      k.commit([
        id === 'shape'
          ? { op: 'addElement', element: { kind: 'shape', shape: 'rect', id, rect, style } }
          : { op: 'addNode', node: { type: 'ui.knob', id, panel: rect, style: { style } } },
      ]);
      k.select([id]);
    },
    { id, style },
  );
  const read = (): Promise<ElementStyle> =>
    page.evaluate(id => {
      const doc = (window as any).__kit.doc.value;
      return doc.ui.elements[id]?.style ?? doc.nodes[id]?.style?.style ?? {};
    }, id);
  const inspector = page.getByTestId('plugin-inspector');
  const editor = inspector.locator('.style-editor');
  await editor.waitFor();
  assert.equal((await page.getByTestId('inspector-dock').boundingBox())!.width, 270);
  const effects = editor.getByRole('button', { name: 'Add box effect', exact: true });
  const menu = inspector.getByRole('menu');
  const add = async (trigger: Locator, name: string) => {
    await trigger.click();
    await menu.getByRole('menuitem', { name, exact: true }).click();
    await menu.waitFor({ state: 'hidden' });
  };
  const effect = (name: string) => editor.getByRole('group', { name, exact: true });
  return { page, errors, read, inspector, effects, menu, add, effect };
}

async function enter(input: Locator, value: string) {
  await input.fill(value);
  await input.press('Enter');
}

it('keeps Shadow and Glow distinct after editing a shape and offers a single Blur', async () => {
  const base: ElementStyle = {
    fill: [{ kind: 'color', color: 'accent', opacity: 0.3 }],
    rotate: 12,
  };
  const { page, errors, read, inspector, effects, menu, add, effect } = await box('shape', base);
  const remove = (name: string) =>
    effect(name)
      .getByRole('button', { name: 'Remove ' + name })
      .click();
  await add(effects, 'Shadow');
  await add(effects, 'Glow');
  await add(effects, 'Blur');
  assert.equal((await read()).blur, 4);
  await effects.click();
  assert.deepEqual(await menu.getByRole('menuitem').allTextContents(), ['Shadow', 'Glow']);
  await page.keyboard.press('Escape');
  await enter(effect('Shadow').getByLabel('Y offset'), '0');
  await enter(effect('Shadow').locator('input.text'), '#112233');
  await enter(effect('Glow').getByLabel('X offset'), '-21');
  await enter(effect('Glow').getByLabel('Y offset'), '6');
  await enter(effect('Glow').getByLabel('Blur', { exact: true }), '19');
  await enter(effect('Glow').getByLabel('Spread'), '-2');
  await effect('Glow').getByLabel('Inside').check();
  await enter(effect('Blur').getByLabel('Radius'), '7');
  const shadow = {
    preset: 'shadow',
    x: 0,
    y: 0,
    blur: 10,
    spread: 0,
    color: '#112233',
    inset: false,
  };
  const glow = { preset: 'glow', x: -21, y: 6, blur: 19, spread: -2, color: 'glow', inset: true };
  const all = { ...base, shadows: [shadow, glow], blur: 7 };
  assert.deepEqual(await read(), all);
  assert.ok(await inspector.evaluate(el => el.scrollWidth <= el.clientWidth));
  await remove('Shadow');
  assert.deepEqual(await read(), { ...base, shadows: [glow], blur: 7 });
  await page.keyboard.press('ControlOrMeta+z');
  assert.deepEqual(await read(), all);
  await remove('Glow');
  await remove('Shadow');
  await remove('Blur');
  assert.deepEqual(await read(), base);
  assert.deepEqual(errors, []);
  await page.close();
});
