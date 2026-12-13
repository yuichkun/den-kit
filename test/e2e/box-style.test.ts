// Box fills and effects share the narrow inspector with a control's text effects.
import { after, before, it } from 'node:test';
import assert from 'node:assert/strict';
import type { Locator } from 'playwright';
import { LIMITS, type ElementStyle } from '../../src/work/ui.ts';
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
  const fill = editor.getByRole('button', { name: 'Add fill', exact: true });
  const effects = editor.getByRole('button', { name: 'Add box effect', exact: true });
  const menu = inspector.getByRole('menu');
  const add = async (trigger: Locator, name: string) => {
    await trigger.click();
    await menu.getByRole('menuitem', { name, exact: true }).click();
    await menu.waitFor({ state: 'hidden' });
  };
  const layer = (i: number) => editor.locator(`[data-fill="${i}"]`);
  const effect = (name: string) => editor.getByRole('group', { name, exact: true });
  return { page, errors, read, inspector, fill, effects, menu, add, layer, effect };
}

async function enter(input: Locator, value: string) {
  await input.fill(value);
  await input.press('Enter');
}

it('opens each menu by its own button and edits, moves and removes fill layers on a knob', async () => {
  const base = { radius: 8, opacity: 0.7 };
  const { page, errors, read, inspector, fill, effects, menu, add, layer } = await box(
    'dial',
    base,
  );
  const open = async (trigger: Locator, choices: string[]) => {
    await trigger.click();
    assert.equal(await menu.count(), 1);
    assert.deepEqual(await menu.getByRole('menuitem').allTextContents(), choices);
    const button = (await trigger.boundingBox())!;
    const popover = (await menu.boundingBox())!;
    assert.ok(Math.abs(button.x + button.width - popover.x - popover.width) < 1);
    assert.ok(
      Math.min(
        Math.abs(button.y - popover.y - popover.height),
        Math.abs(popover.y - button.y - button.height),
      ) <= 5,
    );
  };
  await open(inspector.getByRole('button', { name: 'Add text effect' }), [
    'Glow',
    'Engrave',
    'Outline',
  ]);
  await open(effects, ['Shadow', 'Glow', 'Blur']);
  await open(fill, ['Colour', 'Gradient', 'Picture']);
  assert.ok(await menu.getByRole('menuitem', { name: 'Picture' }).isDisabled());
  await page.keyboard.press('Escape');
  await menu.waitFor({ state: 'hidden' });
  assert.deepEqual(await read(), base);
  await add(fill, 'Colour');
  const colourInput = layer(0).locator('input.text');
  await enter(colourInput, '#abcdef99');
  await colourInput.blur();
  assert.ok(await colourInput.evaluate(el => el.scrollWidth <= el.clientWidth));
  const type = (await layer(0).getByLabel('Fill type for layer 1').boundingBox())!;
  assert.equal(type.y, (await colourInput.boundingBox())!.y);
  await add(fill, 'Gradient');
  const gradientType = layer(1).getByLabel('Fill type for layer 2');
  await gradientType.selectOption('radial');
  assert.equal((await read()).fill?.[1]?.kind, 'radial');
  await gradientType.selectOption('linear');
  await enter(layer(1).getByLabel('Angle'), '45');
  await layer(1).getByLabel('Blend').selectOption('multiply');
  await page.getByTestId('assets-tab').click();
  await page.getByTestId('asset-input').setInputFiles({
    name: 'dot.png',
    mimeType: 'image/png',
    buffer: Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAEUlEQVR42mP4z8DwH4QZYAwAR8oH+Rq28akAAAAASUVORK5CYII=',
      'base64',
    ),
  });
  await page.locator('[data-asset="assets/dot.png"]').waitFor();
  await page.getByTestId('inspector-tab').click();
  await add(fill, 'Picture');
  await layer(2).getByLabel('Fit').selectOption('contain');
  const colour = { kind: 'color', color: '#abcdef99' };
  const gradient = {
    kind: 'linear',
    angle: 45,
    blend: 'multiply',
    stops: [
      { color: '#ffffff33', at: 0 },
      { color: '#00000066', at: 1 },
    ],
  };
  const picture = { kind: 'image', asset: 'assets/dot.png', fit: 'contain' };
  const all = { ...base, fill: [colour, gradient, picture] };
  assert.deepEqual(await read(), all);
  await layer(1).getByTitle('Down (drawn earlier)').click();
  assert.deepEqual(await read(), { ...base, fill: [gradient, colour, picture] });
  await layer(0).getByTitle('Up (drawn later)').click();
  assert.deepEqual(await read(), all);
  await layer(1).getByTitle('Remove this layer').click();
  assert.deepEqual(await read(), { ...base, fill: [colour, picture] });
  await page.keyboard.press('ControlOrMeta+z');
  assert.deepEqual(await read(), all);
  assert.ok(await inspector.evaluate(el => el.scrollWidth <= el.clientWidth));
  assert.deepEqual(errors, []);
  await page.close();
});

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

it('limits fills and shadows separately and keeps existing shadows without presets intact', async () => {
  const layers = Array.from({ length: LIMITS.fills }, (_, i) => ({
    kind: 'color' as const,
    color: 'fg',
    opacity: i / LIMITS.fills,
  }));
  const shadows = Array.from({ length: LIMITS.shadows }, (_, i) => ({
    x: i + 1,
    y: 3,
    blur: 2,
    color: 'fg',
    spread: 1,
    inset: false,
  }));
  const { page, errors, read, fill, effects, menu, layer, effect } = await box('dial', {
    fill: layers,
    shadows,
  });
  assert.ok(await fill.isDisabled());
  await effects.click();
  assert.deepEqual(await menu.getByRole('menuitem').allTextContents(), ['Blur']);
  await page.keyboard.press('Enter');
  assert.ok(await effects.isDisabled());
  await layer(0).getByTitle('Remove this layer').click();
  assert.ok(await fill.isEnabled());
  assert.ok(await effects.isDisabled());
  await effect('Shadow').first().getByRole('button', { name: 'Remove Shadow' }).click();
  assert.deepEqual(await read(), { fill: layers.slice(1), shadows: shadows.slice(1), blur: 4 });
  await effects.click();
  assert.deepEqual(await menu.getByRole('menuitem').allTextContents(), ['Shadow', 'Glow']);
  assert.deepEqual(errors, []);
  await page.close();
});
