// Cancelling a new work keeps the editor where it was; starting one opens Patch.
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { openKit, startHarness, waitCompiled, type Harness } from './harness.ts';

let h: Harness;
before(async () => {
  h = await startHarness();
});
after(async () => {
  await h?.close();
});

describe('dismissing the start screen', () => {
  for (const view of ['patch', 'play', 'edit'] as const) {
    it(`keeps the work in ${view}`, async () => {
      const { page, errors } = await openKit(h);
      try {
        await waitCompiled(page);
        if (view !== 'patch') await page.keyboard.press('Control+Alt+KeyE');
        if (view === 'edit') await page.keyboard.press('Control+KeyE');
        const selector =
          view === 'patch' ? '[data-testid=patch-view]' : `[data-testid=plugin-${view}].active`;
        await page.locator(selector).waitFor();
        const before = await page.evaluate(() => {
          const k = (window as any).__kit;
          return { doc: k.doc.value, history: k.history.size };
        });
        await page.keyboard.press('Control+Alt+KeyN');
        await page.locator('[data-testid=start-screen]').waitFor();
        await page.keyboard.press('Escape');
        await page.locator('[data-testid=start-screen]').waitFor({ state: 'detached' });
        assert.ok(await page.locator(selector).isVisible(), `kept ${view}`);
        assert.equal(await page.locator('[data-testid=ai-dock]').isVisible(), false);
        assert.deepEqual(
          await page.evaluate(() => {
            const k = (window as any).__kit;
            return { doc: k.doc.value, history: k.history.size };
          }),
          before,
        );
        assert.deepEqual(errors, []);
      } finally {
        await page.close();
      }
    });
  }

  it('starts a work in Patch', async () => {
    const { page, errors } = await openKit(h);
    try {
      await waitCompiled(page);
      await page.keyboard.press('Control+KeyE');
      await page.locator('[data-testid=plugin-edit].active').waitFor();
      await page.keyboard.press('Control+Alt+KeyN');
      await page.locator('[data-testid=start-screen]').waitFor();
      await page.locator('[data-card=empty]').click();
      assert.deepEqual(
        await page.evaluate(() => Object.keys((window as any).__kit.doc.value.nodes).sort()),
        ['in1', 'out1'],
      );
      await page.locator('[data-testid=start-screen]').waitFor({ state: 'detached' });
      assert.ok(await page.locator('[data-testid=patch-view]').isVisible());
      assert.deepEqual(errors, []);
    } finally {
      await page.close();
    }
  });
});
