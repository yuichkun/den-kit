// The plugin inspector reads the same work as the patch, including assets,
// controls added after a readout, and colour references.
import { after, before, it } from 'node:test';
import assert from 'node:assert/strict';
import type { Page } from 'playwright';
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
  assert.equal((await choices('fg')).includes('fg'), false);
  assert.ok((await choices('fg')).includes('accent'));
  await field('fg').fill('accent');
  await field('fg').blur();
  assert.equal((await choices('accent')).includes('fg'), false);
  assert.ok((await choices('accent')).includes('bg'));
  await field('fg').fill('fg');
  await field('fg').blur();
  await page.getByTestId('toast').filter({ hasText: 'refers to itself' }).waitFor();
  assert.equal(await field('fg').inputValue(), 'accent');
  assert.deepEqual(errors, []);
  await page.close();
});
