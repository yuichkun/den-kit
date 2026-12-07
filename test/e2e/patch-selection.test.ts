// What the patch's selection holds after something is added: only what was added. A cable selected before is let
// go, so a Delete right after an add takes only the new module.
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { Page } from 'playwright';
import { openKit, startHarness, waitCompiled, type Harness } from './harness.ts';

const kit = (page: Page, fn: (k: any) => unknown): Promise<any> =>
  page.evaluate(`(${fn.toString()})(window.__kit)`);
const edgeIds = (page: Page): Promise<string[]> =>
  kit(page, k => Object.keys(k.doc.value.edges).sort());

let h: Harness;
before(async () => {
  h = await startHarness({ bridge: false });
});
after(async () => {
  await h?.close();
});

describe('the patch selection after an add', () => {
  it('a module added from the palette or Tab search is all that is selected: Delete keeps the cable selected before', async () => {
    const { page, errors } = await openKit(h);
    await waitCompiled(page);
    const before = await edgeIds(page);
    const cable = await kit(
      page,
      k =>
        Object.values<any>(k.doc.value.edges).find(
          (e: any) => e.from.node === 'aenv1' && e.to.node === 'mix1',
        ).id,
    );
    // A cable selected as a click on it selects it; then a module from the palette.
    await page.evaluate(id => (window as any).__kit.selectEdges([id]), cable);
    await page.waitForSelector('.vue-flow__edge.selected');
    await page.click('.grid-palette .catgrid button:has-text("FX")');
    await page.click('.grid-palette .tile[data-type="den.algorithmicReverb"]');
    const added = await kit(page, k => k.selection.value);
    assert.equal(added.length, 1);
    assert.deepEqual(await kit(page, k => k.edgeSelection.value), []);
    assert.equal(await page.locator('.vue-flow__edge.selected').count(), 0);
    await page.keyboard.press('Delete');
    assert.equal(
      await page.evaluate(id => !!(window as any).__kit.doc.value.nodes[id], added[0]),
      false,
      'the added module is gone',
    );
    assert.deepEqual(await edgeIds(page), before, 'the cable selected before is still there');
    // The same with Tab search.
    await page.evaluate(id => (window as any).__kit.selectEdges([id]), cable);
    await page.locator('[data-testid=patch-view] .vue-flow__pane').hover();
    await page.keyboard.press('Tab');
    await page.fill('[data-testid=palette-search]', 'reverb');
    await page.keyboard.press('Enter');
    assert.deepEqual(await kit(page, k => k.edgeSelection.value), []);
    await page.keyboard.press('Delete');
    assert.deepEqual(await edgeIds(page), before);
    assert.deepEqual(errors, []);
    await page.close();
  });
});
