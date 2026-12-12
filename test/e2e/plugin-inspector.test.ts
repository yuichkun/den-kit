// The plugin inspector reads the same work as the patch, including assets,
// controls added after a readout, and colour references.
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { Page } from 'playwright';
import { COLOR_TOKENS } from '../../src/work/ui.ts';
import { THEMES } from '../../src/editor/theme.ts';
import { openKit, startHarness, waitCompiled, type Harness } from './harness.ts';

let h: Harness;
before(async () => {
  h = await startHarness({ bridge: false });
});
after(async () => {
  await h?.close();
});

async function edit(page: Page) {
  await page.keyboard.press('Control+Alt+KeyE');
  await page.getByTestId('plugin-view').waitFor();
  await page.keyboard.press('Control+KeyE');
  await page.waitForSelector('[data-testid=plugin-edit].active');
}

it('marks a dropped WAV as used until its Sampler lets it go', async () => {
  const { page, errors } = await openKit(h);
  await waitCompiled(page);
  await page.getByTestId('patch-view').evaluate(target => {
    // 16 silent samples at 48 kHz.
    const bytes = Uint8Array.from(
      atob(
        'UklGRkQAAABXQVZFZm10IBAAAAABAAEAgLsAAAB3AQACABAAZGF0YSAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA==',
      ),
      c => c.charCodeAt(0),
    );
    const transfer = new DataTransfer();
    transfer.items.add(new File([bytes], 'kick.wav', { type: 'audio/wav' }));
    target.dispatchEvent(
      new DragEvent('drop', {
        dataTransfer: transfer,
        bubbles: true,
        cancelable: true,
        clientX: 400,
        clientY: 300,
      }),
    );
  });
  await page.waitForFunction(() =>
    Object.values<any>((window as any).__kit.doc.value.nodes).some(
      n => n.config.sound === 'assets/kick.wav',
    ),
  );
  await edit(page);
  const thumb = page.locator('[data-asset="assets/kick.wav"]');
  await thumb.click();
  assert.match((await thumb.getAttribute('title')) ?? '', /used by .*'s sound/);
  const remove = page.getByTestId('asset-detail').getByRole('button', { name: 'Remove' });
  assert.equal(await remove.isDisabled(), true);
  await page.evaluate(() => {
    const k = (window as any).__kit;
    const sampler = Object.values<any>(k.doc.value.nodes).find(
      n => n.config.sound === 'assets/kick.wav',
    );
    k.commit([{ op: 'setConfig', node: sampler.id, key: 'sound', value: '' }]);
  });
  await remove.click();
  await thumb.waitFor({ state: 'detached' });
  assert.deepEqual(errors, []);
  await page.close();
});

it('binds a readout added before a knob and preserves custom text', async () => {
  const { page, errors } = await openKit(h);
  await waitCompiled(page);
  await edit(page);
  for (const key of ['Value readout', 'Knob']) {
    await page.keyboard.press('Shift+Space');
    await page.getByTestId('insert-menu').waitFor();
    await page.keyboard.type(key);
    await page.keyboard.press('Enter');
    await page.getByTestId('insert-menu').waitFor({ state: 'detached' });
  }
  await page.evaluate(() => (window as any).__kit.select(['text1']));
  await page.getByLabel('Shows', { exact: true }).selectOption('knob1');
  const readout = page.locator('[data-element=text1]');
  assert.equal(await readout.innerText(), '0');
  await page.evaluate(() =>
    (window as any).__kit.commit([{ op: 'setValue', node: 'knob1', port: 'value', value: 0.5 }]),
  );
  assert.equal(await readout.innerText(), '0.500');
  const text = page.locator('textarea[data-field=text]');
  for (const [label, expected] of [
    ['Gain', 'Gain 0.500'],
    ['{value} dB', '0.500 dB'],
  ] as const) {
    await text.fill(label);
    await text.blur();
    assert.equal(await readout.innerText(), expected);
  }
  assert.deepEqual(errors, []);
  await page.close();
});

it('offers colour references that leave the look free of cycles', async () => {
  const { page, errors } = await openKit(h);
  await waitCompiled(page);
  await edit(page);
  const field = (name: string) => page.getByRole('combobox', { name, exact: true });
  const choices = (name: string) =>
    field(name).evaluate((el: HTMLInputElement) => [...el.list!.options].map(o => o.value));
  assert.equal((await choices('Foreground')).includes('fg'), false);
  assert.ok((await choices('Foreground')).includes('accent'));
  await field('Foreground').fill('accent');
  await field('Foreground').blur();
  assert.equal((await choices('Accent')).includes('fg'), false);
  assert.ok((await choices('Accent')).includes('bg'));
  await field('Foreground').fill('fg');
  await field('Foreground').blur();
  await page.getByTestId('toast').filter({ hasText: 'refers to itself' }).waitFor();
  assert.equal(await field('Foreground').inputValue(), 'accent');
  assert.deepEqual(errors, []);
  await page.close();
});

async function narrowInspector() {
  const { page, errors } = await openKit(h, {
    clearStorage: false,
    initScript: "localStorage.setItem('den-kit:inspector-width', '270')",
  });
  await waitCompiled(page);
  await edit(page);
  const inspector = page.getByTestId('plugin-inspector');
  await inspector.waitFor();
  assert.equal((await page.getByTestId('inspector-dock').boundingBox())!.width, 270);
  return { page, errors, inspector };
}

describe('plugin inspector at minimum width', () => {
  it('edits one background and undoes a picture import with its change of mode', async () => {
    const { page, errors, inspector } = await narrowInspector();
    const bg = inspector.getByTestId('plugin-background');
    const mode = (name: string) => bg.getByRole('button', { name, exact: true });
    const look = () => page.evaluate(() => (window as any).__kit.doc.value.ui.look);
    assert.equal(await inspector.locator('[data-look-color=bg]').count(), 1);
    const colour = bg.locator('input[type=text]');
    await colour.fill('#123456');
    await colour.press('Enter');
    assert.equal((await look()).tokens.bg, '#123456');
    await mode('Gradient').click();
    assert.equal(await inspector.locator('[data-look-color=bg]').count(), 1);
    const base = bg.locator('[data-look-color=bg] input[type=text]');
    await base.fill('#223344');
    await base.press('Enter');
    assert.equal((await look()).tokens.bg, '#223344');
    assert.equal((await look()).background[0].kind, 'linear');
    await bg.getByLabel('Type', { exact: true }).selectOption('radial');
    const radial = await look();
    assert.equal(radial.background[0].kind, 'radial');
    assert.ok(await inspector.evaluate(el => el.scrollWidth <= el.clientWidth));

    const picker = page.waitForEvent('filechooser');
    await mode('Picture').click();
    assert.deepEqual(await look(), radial);
    const chooser = await picker;
    await chooser.setFiles({
      name: 'dot.png',
      mimeType: 'image/png',
      buffer: Buffer.from(
        'iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAEUlEQVR42mP4z8DwH4QZYAwAR8oH+Rq28akAAAAASUVORK5CYII=',
        'base64',
      ),
    });
    const fit = bg.getByLabel('Fit', { exact: true });
    await fit.waitFor();
    const picture = [{ kind: 'image', asset: 'assets/dot.png', fit: 'cover' }];
    assert.deepEqual((await look()).background, picture);
    const thumb = inspector.locator('[data-asset="assets/dot.png"]');
    await thumb.waitFor();
    await page.keyboard.press('Control+KeyZ');
    assert.deepEqual(await look(), radial);
    assert.equal(await thumb.count(), 0);
    await page.keyboard.press('Control+Shift+KeyZ');
    assert.deepEqual((await look()).background, picture);
    await fit.selectOption('tile');
    assert.equal(await bg.getByLabel('Tile size').inputValue(), '256');
    assert.ok(await inspector.evaluate(el => el.scrollWidth <= el.clientWidth));
    await mode('Solid').click();
    assert.equal((await look()).background, undefined);
    assert.equal(await colour.inputValue(), '#223344');
    await mode('Picture').click();
    assert.deepEqual((await look()).background, picture);
    await thumb.click();
    assert.equal(await inspector.getByRole('button', { name: 'Reference' }).count(), 0);
    assert.deepEqual(errors, []);
    await page.close();
  });

  it('preserves layered backgrounds and a distinct base colour used by controls', async () => {
    const { page, errors, inspector } = await narrowInspector();
    const bg = inspector.getByTestId('plugin-background');
    const look = () => page.evaluate(() => (window as any).__kit.doc.value.ui.look);
    const layers = [
      { kind: 'color', color: '#223344', opacity: 0.5 },
      { kind: 'color', color: 'accent' },
    ];
    await page.evaluate(
      background =>
        (window as any).__kit.commit([
          { op: 'setLook', look: { tokens: { bg: '#112233' }, background } },
        ]),
      layers,
    );
    assert.deepEqual((await look()).background, layers);
    assert.equal(await bg.locator('[data-fill]').count(), 2);
    await bg.getByRole('button', { name: 'Add background layer' }).click();
    assert.equal((await look()).background.length, 3);
    await bg.getByTitle('Remove this layer').last().click();
    assert.deepEqual((await look()).background, layers);
    await bg.getByTitle('Remove this layer').last().click();
    const colour = bg.locator('[data-fill] input[type=text]');
    await colour.fill('#445566');
    await colour.press('Enter');
    assert.deepEqual((await look()).background, [{ ...layers[0], color: '#445566' }]);
    assert.equal((await look()).tokens.bg, '#112233');
    assert.equal(await bg.getByLabel('Opacity').inputValue(), '0.5');
    await bg.getByTitle('Remove this layer').click();
    assert.equal((await look()).background, undefined);
    assert.equal(await bg.locator('input[type=text]').inputValue(), '#112233');
    assert.deepEqual(errors, []);
    await page.close();
  });

  it('edits a solid background that repeats the base swatch only once', async () => {
    const { page, errors, inspector } = await narrowInspector();
    const bg = inspector.getByTestId('plugin-background');
    const look = () => page.evaluate(() => (window as any).__kit.doc.value.ui.look);
    await page.evaluate(() =>
      (window as any).__kit.commit([
        {
          op: 'setLook',
          look: { tokens: { bg: '#123456' }, background: [{ kind: 'color', color: '#123456' }] },
        },
      ]),
    );
    const before = await look();
    assert.equal(before.background.length, 1);
    const colour = bg.locator('input[type=text]');
    assert.equal(await colour.count(), 1);
    const layer = page.getByTestId('panel').locator(':scope > .fill');
    assert.equal(await layer.count(), 1);
    await colour.fill('#121212');
    await colour.press('Enter');
    assert.equal((await look()).tokens.bg, '#121212');
    assert.equal((await look()).background, undefined);
    await bg.getByRole('button', { name: 'Solid' }).focus();
    await page.keyboard.press('Control+KeyZ');
    assert.deepEqual(await look(), before);
    assert.deepEqual(errors, []);
    await page.close();
  });

  it('keeps all eight colour fields aligned when editing and clearing an override', async () => {
    const { page, errors, inspector } = await narrowInspector();
    const rows = inspector.locator('[data-look-color]');
    assert.deepEqual(
      await rows.evaluateAll(all => all.map(r => r.getAttribute('data-look-color'))),
      COLOR_TOKENS,
    );
    const glow = inspector.locator('[data-look-color=glow]');
    const input = glow.locator('input[type=text]');
    await input.fill('#ffaa00');
    await input.press('Enter');
    assert.equal(await glow.locator('input[type=color]').inputValue(), '#ffaa00');
    for (const { id } of THEMES) {
      await page.evaluate(t => (document.documentElement.dataset.theme = t), id);
      await page.evaluate(() => document.fonts.ready);
      const boxes = await rows.locator('input[type=text]').evaluateAll(fields =>
        fields.map(field => {
          const { x, width } = field.getBoundingClientRect();
          return { x, width };
        }),
      );
      assert.equal(boxes.length, COLOR_TOKENS.length);
      for (const box of boxes) assert.deepEqual(box, boxes[0], id);
      assert.ok(await input.evaluate(el => el.scrollWidth <= el.clientWidth), id);
      assert.ok(await inspector.evaluate(el => el.scrollWidth <= el.clientWidth), id);
    }
    await glow.getByTitle('Back to the default').click();
    assert.equal(await input.inputValue(), '');
    assert.equal(await inspector.getByTestId('design-brief').count(), 0);
    await page.getByTestId('plugin-add').click();
    await page.locator('[data-insert=knob]').click();
    await page.evaluate(() => (window as any).__kit.select([]));
    assert.equal(await input.inputValue(), '');
    assert.deepEqual(errors, []);
    await page.close();
  });

  it('pairs X with Y and width with height in the same place for controls and shapes', async () => {
    const { page, errors, inspector } = await narrowInspector();
    const fields = async () => {
      const [x, y, w, h] = await Promise.all(
        ['X', 'Y', 'Width', 'Height'].map(
          async name => (await inspector.getByLabel(name, { exact: true }).first().boundingBox())!,
        ),
      );
      assert.equal(x.y, y.y);
      assert.equal(w.y, h.y);
      assert.ok(w.y > x.y && y.x > x.x);
      assert.equal(x.x, w.x);
      assert.equal(y.x, h.x);
      for (const box of [y, w, h]) assert.equal(box.width, x.width);
      return [x, y, w, h];
    };
    await page.getByTestId('plugin-add').click();
    await page.locator('[data-insert=knob]').click();
    const knob = await fields();
    await page.getByTestId('plugin-add').click();
    await page.locator('[data-insert=rect]').click();
    assert.deepEqual(await fields(), knob);
    assert.ok(await inspector.evaluate(el => el.scrollWidth <= el.clientWidth));
    assert.deepEqual(errors, []);
    await page.close();
  });

  it('shows inherited colours, follows local references and restores the inherited swatch', async () => {
    const { page, errors, inspector } = await narrowInspector();
    const row = (name: string) =>
      inspector.locator('.row').filter({ has: page.getByRole('combobox', { name, exact: true }) });
    const set = async (name: string, value: string) => {
      const input = row(name).locator('input[type=text]');
      await input.fill(value);
      await input.press('Enter');
    };
    const swatch = row('Accent').locator('input[type=color]');
    await set('Accent', '#abbccd');
    await page.getByTestId('plugin-add').click();
    await page.locator('[data-insert=knob]').click();
    const input = row('Accent').locator('input[type=text]');
    assert.equal(await input.inputValue(), '');
    assert.equal(await input.getAttribute('placeholder'), '#abbccd');
    assert.equal(await swatch.inputValue(), '#abbccd');
    await set('Accent', 'track');
    await set('Track', '#123456');
    assert.equal(await swatch.inputValue(), '#123456');
    await row('Accent').getByTitle('Back to the default').click();
    assert.equal(await swatch.inputValue(), '#abbccd');
    assert.deepEqual(errors, []);
    await page.close();
  });
});
