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
