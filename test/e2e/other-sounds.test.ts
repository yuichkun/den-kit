// A sound file den-kit does not play (AIFF and the like), in the browser: dropped on the
// plugin or added in the asset panel, it is kept as a file, the person is told once that
// a Sampler cannot play it, and a Sampler's Files do not list it.
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { Page } from 'playwright';
import { openKit, startHarness, waitCompiled, type Harness } from './harness.ts';

const kit = (page: Page, fn: (k: any) => unknown): Promise<any> =>
  page.evaluate(`(${fn.toString()})(window.__kit)`);
const toasts = (page: Page) => page.locator('[data-testid=toast]').allInnerTexts();
const notice = (name: string) =>
  `"${name}" was added to the work's files. A Sampler can't play it (WAV, MP3, OGG, FLAC, M4A only).`;

let h: Harness;
before(async () => {
  h = await startHarness({ bridge: false });
});
after(async () => {
  await h?.close();
});

describe('a sound file den-kit does not play', () => {
  it('dropped on the plugin, is kept and said once; added as a file, the same; no Sampler lists it', async () => {
    const { page, errors } = await openKit(h);
    await waitCompiled(page);
    await page.keyboard.press('Control+Alt+KeyE');
    await page.waitForSelector('[data-testid=plugin-view]');
    await page.keyboard.press('Control+KeyE');
    await page.waitForSelector('[data-testid=plugin-edit].active');
    for (const [selector, name, type] of [
      ['[data-testid=plugin-view] .stage', 'kick.aif', 'audio/aiff'],
      ['[data-testid=asset-panel]', 'snare.aiff', ''],
    ] as const) {
      if (selector === '[data-testid=asset-panel]') await page.getByTestId('assets-tab').click();
      await page.locator(selector).evaluate(
        (target, { name, type }) => {
          const transfer = new DataTransfer();
          transfer.items.add(new File(['FORM\0\0\0\0AIFF'], name, { type }));
          target.dispatchEvent(
            new DragEvent('drop', { dataTransfer: transfer, bubbles: true, cancelable: true }),
          );
        },
        { name, type },
      );
      await page.getByTestId('toast').filter({ hasText: name }).waitFor();
      assert.deepEqual(
        (await toasts(page)).filter(text => text.includes(name)),
        [notice(name)],
      );
    }
    assert.deepEqual(
      await kit(page, k =>
        Object.keys(k.doc.value.files).filter((p: string) => p.startsWith('assets/')),
      ),
      ['assets/kick.aif', 'assets/snare.aiff'],
    );

    // A Sampler's Files offer neither.
    const sampler = await kit(page, k => {
      const r = k.commit([{ op: 'addNode', node: { type: 'den.samplePlayer' } }]);
      k.select(r.created);
      return r.created[0];
    });
    assert.ok(sampler);
    await page.keyboard.press('Control+Alt+KeyE');
    await page.getByTestId('inspector-tab').click();
    await page.waitForSelector('[data-config=sound]');
    assert.deepEqual(await page.locator('[data-config=sound] option').allInnerTexts(), [
      'No audio assets yet',
    ]);
    assert.deepEqual(errors, []);
    await page.close();
  });
});
