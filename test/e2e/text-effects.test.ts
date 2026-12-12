// Text effects on a text layer and on a control's label in the narrowest inspector.
import { after, before, it } from 'node:test';
import assert from 'node:assert/strict';
import type { Locator } from 'playwright';
import { THEMES } from '../../src/editor/theme.ts';
import { LIMITS, type TextStyle } from '../../src/work/ui.ts';
import { openKit, startHarness, waitCompiled, type Harness } from './harness.ts';

let h: Harness;
before(async () => {
  h = await startHarness({ bridge: false });
});
after(async () => {
  await h?.close();
});

async function inspector(id: 'title' | 'dial', textStyle: TextStyle) {
  const { page, errors } = await openKit(h, {
    clearStorage: false,
    initScript: "localStorage.setItem('den-kit:inspector-width', '270')",
  });
  await waitCompiled(page);
  await page.getByTestId('view-plugin').click();
  await page.getByTestId('plugin-edit').click();
  await page.evaluate(
    ({ id, textStyle }) => {
      const k = (window as any).__kit;
      const rect = { x: 20, y: 20, w: 140, h: 100 };
      k.commit([
        id === 'title'
          ? { op: 'addElement', element: { kind: 'text', text: 'Echo', id, rect, textStyle } }
          : { op: 'addNode', node: { type: 'ui.knob', id, panel: rect, style: { textStyle } } },
      ]);
      k.select([id]);
    },
    { id, textStyle },
  );
  const read = (): Promise<TextStyle> =>
    page.evaluate(id => {
      const doc = (window as any).__kit.doc.value;
      return doc.ui.elements[id]?.textStyle ?? doc.nodes[id]?.style?.textStyle ?? {};
    }, id);
  const style = page.getByTestId('plugin-inspector').locator('.text-style');
  await style.getByRole('heading', { name: 'Effects' }).waitFor();
  assert.equal((await page.getByTestId('inspector-dock').boundingBox())!.width, 270);
  const plus = style.getByRole('button', { name: 'Add text effect' });
  const menu = style.getByRole('menu');
  const add = async (name: string) => {
    await plus.click();
    await menu.getByRole('menuitem', { name }).click();
    await menu.waitFor({ state: 'hidden' });
  };
  const effect = (name: string) => style.getByRole('group', { name, exact: true });
  const remove = (name: string) =>
    effect(name)
      .getByRole('button', { name: 'Remove ' + name })
      .click();
  return { page, errors, read, style, plus, menu, add, effect, remove };
}

async function enter(field: Locator, text: string) {
  await field.fill(text);
  await field.press('Enter');
}

it('edits and removes each effect without renaming or reordering shadows, with undo and redo', async () => {
  const original = { x: 4, y: -3, blur: 7, color: '#102030' };
  const { page, errors, read, style, plus, menu, add, effect, remove } = await inspector('title', {
    shadows: [original],
    size: 24,
  });
  await plus.press('Enter');
  const trigger = (await plus.boundingBox())!;
  const popover = (await menu.boundingBox())!;
  assert.ok(Math.abs(trigger.x + trigger.width - (popover.x + popover.width)) < 1);
  assert.ok(
    Math.min(
      Math.abs(trigger.y - popover.y - popover.height),
      Math.abs(popover.y - trigger.y - trigger.height),
    ) <= 5,
  );
  assert.deepEqual(await menu.getByRole('menuitem').allTextContents(), [
    'Glow',
    'Engrave',
    'Outline',
  ]);
  await page.keyboard.press('Escape');
  await menu.waitFor({ state: 'hidden' });
  assert.deepEqual((await read()).shadows, [original]);
  await add('Glow');
  await add('Engrave');
  await add('Outline');
  await plus.click();
  assert.deepEqual(await menu.getByRole('menuitem').allTextContents(), ['Glow', 'Engrave']);
  await plus.click();
  await enter(effect('Glow').getByLabel('X offset'), '-200');
  await enter(effect('Glow').getByLabel('Y offset'), '-200');
  await enter(effect('Glow').getByLabel('Blur'), '200');
  await enter(effect('Engrave').getByLabel('Blur'), '5');
  await enter(effect('Shadow').locator('input.text'), '#abcdef');
  await enter(effect('Outline').getByLabel('Width'), '2.5');
  await enter(effect('Outline').locator('input.text'), '#112233');
  const shadows = [
    { ...original, color: '#abcdef' },
    { preset: 'glow', x: -200, y: -200, blur: 200, color: 'glow' },
    { preset: 'engrave', x: 0, y: 1, blur: 5, color: '#ffffff55' },
  ];
  const before = { size: 24, shadows, stroke: { width: 2.5, color: '#112233' } };
  assert.deepEqual(await read(), before);
  await page.evaluate(() => (window as any).__kit.select([]));
  await style.waitFor({ state: 'detached' });
  await page.evaluate(() => (window as any).__kit.select(['title']));
  await effect('Glow').waitFor();
  assert.ok(await effect('Engrave').isVisible());
  for (const { id } of THEMES) {
    await page.evaluate(theme => (document.documentElement.dataset.theme = theme), id);
    const rows = await style.getByRole('group').evaluateAll(groups =>
      groups.map(row => {
        const left = (selector: string) =>
          row.querySelector(selector)!.getBoundingClientRect().left;
        return {
          positions: [left('label'), left('.swatch'), left('.text'), left('button')],
          fits: [row, ...row.querySelectorAll('label, input[type=text]')].every(
            el => el.scrollWidth <= el.clientWidth,
          ),
        };
      }),
    );
    assert.equal(rows.length, 4);
    for (const row of rows) {
      assert.deepEqual(row.positions, rows[0]!.positions, id);
      assert.ok(row.fits, id);
    }
  }
  await remove('Glow');
  assert.deepEqual(await read(), { ...before, shadows: [shadows[0], shadows[2]] });
  await page.keyboard.press('ControlOrMeta+z');
  assert.deepEqual(await read(), before);
  assert.ok(await effect('Glow').isVisible());
  await page.keyboard.press('ControlOrMeta+Shift+z');
  assert.deepEqual((await read()).shadows, [shadows[0], shadows[2]]);
  await remove('Engrave');
  await remove('Outline');
  await remove('Shadow');
  assert.deepEqual(await read(), { size: 24 });
  assert.deepEqual(errors, []);
  await page.close();
});

it('offers only available effects at the shadow limit on a control label', async () => {
  const shadows = Array.from({ length: LIMITS.shadows }, (_, i) => ({
    x: i + 1,
    y: 0,
    blur: 2,
    color: 'fg',
  }));
  const { page, errors, read, plus, menu, effect, remove } = await inspector('dial', { shadows });
  await plus.click();
  assert.deepEqual(await menu.getByRole('menuitem').allTextContents(), ['Outline']);
  await page.keyboard.press('Enter');
  assert.deepEqual(await read(), { shadows, stroke: { color: 'accent', width: 1 } });
  assert.ok(await plus.isDisabled());
  await effect('Shadow').first().getByRole('button').click();
  assert.deepEqual((await read()).shadows, shadows.slice(1));
  await plus.click();
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  assert.deepEqual((await read()).shadows, [
    ...shadows.slice(1),
    { preset: 'engrave', x: 0, y: 1, blur: 0, color: '#ffffff55' },
  ]);
  assert.ok(await plus.isDisabled());
  await remove('Outline');
  assert.ok(await plus.isEnabled());
  assert.deepEqual(errors, []);
  await page.close();
});
