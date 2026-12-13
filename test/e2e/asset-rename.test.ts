// Renaming an asset in the browser: the Name field edits the name without its
// extension, so a sound stays a sound a Sampler can play, and a name with
// another kind's extension is refused with a toast. A name keeps what a file
// name can keep, as when the file is added; one with none of it is refused,
// and the toast says what a name may hold.
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { Page } from 'playwright';
import { openKit, startHarness, waitCompiled, type Harness } from './harness.ts';

const kit = (page: Page, fn: (k: any) => unknown): Promise<any> =>
  page.evaluate(`(${fn.toString()})(window.__kit)`);
/** A 2×2 red PNG as bytes. */
const PNG =
  'iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAEUlEQVR42mP4z8DwH4QZYAwAR8oH+Rq28akAAAAASUVORK5CYII=';

let h: Harness;
before(async () => {
  h = await startHarness({ bridge: false });
});
after(async () => {
  await h?.close();
});

/** Adds a short WAV (silence) and the PNG as assets. */
async function addFiles(page: Page) {
  await page.evaluate(async png => {
    const frames = 4800;
    const view = new DataView(new ArrayBuffer(44 + frames * 2));
    const text = (at: number, s: string) =>
      [...s].forEach((c, i) => view.setUint8(at + i, c.charCodeAt(0)));
    text(0, 'RIFF');
    view.setUint32(4, 36 + frames * 2, true);
    text(8, 'WAVE');
    text(12, 'fmt ');
    view.setUint32(16, 16, true);
    view.setUint16(20, 1, true);
    view.setUint16(22, 1, true);
    view.setUint32(24, 48000, true);
    view.setUint32(28, 96000, true);
    view.setUint16(32, 2, true);
    view.setUint16(34, 16, true);
    text(36, 'data');
    view.setUint32(40, frames * 2, true);
    const k = (window as any).__kit;
    await k.addAssetFile(new File([view.buffer], 'tone.wav', { type: 'audio/wav' }));
    const bytes = Uint8Array.from(atob(png), c => c.charCodeAt(0));
    await k.addAssetFile(new File([bytes], 'pic.png', { type: 'image/png' }));
  }, PNG);
}
const assets = (page: Page): Promise<Record<string, string>> =>
  kit(page, k =>
    Object.fromEntries(
      Object.entries<any>(k.doc.value.files)
        .filter(([p]) => p.startsWith('assets/'))
        .map(([p, f]) => [p, f.type]),
    ),
  );

describe('renaming an asset', () => {
  it('keeps its extension, so the Sampler still takes the sound', async () => {
    const { page } = await openKit(h, {});
    await waitCompiled(page);
    await addFiles(page);
    await kit(page, k =>
      k.commit([
        {
          op: 'addNode',
          node: {
            id: 'smp',
            type: 'den.samplePlayer',
            config: { sound: 'assets/tone.wav' },
          },
        },
      ]),
    );
    await page.click('[data-testid=view-plugin]');
    await page.click('[data-testid=plugin-edit]');
    await page.getByTestId('assets-tab').click();
    await page.click('[data-asset="assets/tone.wav"]');
    const name = page.locator('[data-testid=asset-detail] [data-field=name]');
    assert.equal(await name.inputValue(), 'tone');
    assert.equal(await page.textContent('[data-testid=asset-detail] .ext'), '.wav');
    await name.fill('kick');
    await name.press('Enter');
    assert.deepEqual(await assets(page), {
      'assets/kick.wav': 'audio/wav',
      'assets/pic.png': 'image/png',
    });
    assert.equal(await kit(page, k => k.doc.value.nodes.smp.config.sound), 'assets/kick.wav');

    // A picture cannot be named as a sound: refused, and the toast says why.
    await page.click('[data-asset="assets/pic.png"]');
    await name.fill('pic.wav');
    await name.press('Enter');
    await page.waitForSelector('[data-testid=toast]:has-text("pic.wav")');
    assert.match(
      await page.getByTestId('toast').filter({ hasText: 'pic.wav' }).innerText(),
      /without an extension or with \.png/,
    );
    assert.deepEqual(Object.keys(await assets(page)).sort(), ['assets/kick.wav', 'assets/pic.png']);

    // The Sampler's Files list offers the renamed sound, and not the picture.
    await page.click('[data-testid=view-patch]');
    await kit(page, k => k.select(['smp']));
    await page.getByTestId('inspector-tab').click();
    const select = page.locator('[data-testid=inspector] select').first();
    assert.equal(await select.inputValue(), 'assets/kick.wav');
    assert.deepEqual(await select.locator('option').allTextContents(), ['—', 'kick.wav']);
  });

  it('keeps what a file name can keep from a name in another script, and says what a name may hold', async () => {
    const { page } = await openKit(h, {});
    await waitCompiled(page);
    await addFiles(page);
    await page.click('[data-testid=view-plugin]');
    await page.click('[data-testid=plugin-edit]');
    await page.getByTestId('assets-tab').click();
    await page.click('[data-asset="assets/tone.wav"]');
    const name = page.locator('[data-testid=asset-detail] [data-field=name]');
    // A name only in Japanese keeps nothing: refused, and the toast says what a name may hold.
    await name.fill('キック');
    await name.press('Enter');
    await page.waitForSelector('[data-testid=toast]:has-text("ASCII letters, digits, spaces")');
    assert.deepEqual(Object.keys(await assets(page)).sort(), ['assets/pic.png', 'assets/tone.wav']);
    // A name with some of it keeps that, as a file added with this name would.
    await name.fill('Kick 2 キック');
    await name.press('Enter');
    assert.deepEqual(Object.keys(await assets(page)).sort(), [
      'assets/Kick 2.wav',
      'assets/pic.png',
    ]);
    assert.equal(await name.inputValue(), 'Kick 2');
  });
});
