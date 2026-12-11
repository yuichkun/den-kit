// Settings keeps editor shortcuts inside the dialog until it closes.
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { Page } from 'playwright';
import { openKit, startHarness, waitCompiled, type Harness } from './harness.ts';

const kit = (page: Page, fn: (k: any) => unknown): Promise<any> =>
  page.evaluate(`(${fn.toString()})(window.__kit)`);
const DIALOG = '[role=dialog][aria-modal=true]';

let h: Harness;
before(async () => {
  h = await startHarness();
});
after(async () => {
  await h?.close();
});

/** Opens Settings as ⌘, does; it takes the focus. */
async function openSettings(page: Page) {
  await page.evaluate(() => window.dispatchEvent(new Event('den-kit:open-settings')));
  await page.waitForSelector(DIALOG);
  await page.waitForFunction(() => document.activeElement?.matches('[role=dialog]'));
}
const editor = (page: Page) =>
  kit(page, k => ({
    inking: k.inking.value,
    path: k.partPath.value.join('/'),
    inDialog: !!document.activeElement?.closest('[role=dialog]'),
  }));
const dialogOpen = (page: Page) => page.evaluate(d => !!document.querySelector(d), DIALOG);

describe('keys while Settings is open', () => {
  it('the editor behind it takes none of them, and Esc closes it at once', async () => {
    const { page, errors } = await openKit(h);
    await waitCompiled(page);
    await kit(page, k => {
      const r = k.commit([{ op: 'makePart', ids: ['filter1'], name: 'Pair' }]);
      if (!r.ok) throw r.error;
      k.select([Object.values<any>(k.doc.value.nodes).find(n => n.type === 'kit.part').id]);
    });
    await openSettings(page);
    for (const key of ['p', 'Enter', 'ControlOrMeta+k']) await page.keyboard.press(key);
    assert.deepEqual(await editor(page), { inking: null, path: '', inDialog: true });
    assert.ok(await dialogOpen(page));
    await page.keyboard.press('Escape');
    assert.equal(await dialogOpen(page), false);
    assert.deepEqual((await editor(page)).path, '');

    // With the pen in hand, one Esc closes Settings; the pen stays in hand.
    await page.keyboard.press('p');
    assert.equal((await editor(page)).inking, 'pen');
    await openSettings(page);
    await page.keyboard.press('Escape');
    assert.equal(await dialogOpen(page), false);
    assert.equal((await editor(page)).inking, 'pen');
    assert.deepEqual(errors, []);
    await page.close();
  });
});
