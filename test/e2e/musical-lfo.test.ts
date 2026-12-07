// The Musical LFO on the patch: in tempo mode its rate knob reads in bpm and turns within
// tempos, and its tile in the module list shows the ports a new one has.
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { Page } from 'playwright';
import { openKit, startHarness, waitCompiled, type Harness } from './harness.ts';

let h: Harness;
before(async () => {
  h = await startHarness();
});
after(async () => {
  await h?.close();
});

const kit = (page: Page, fn: (k: any) => unknown): Promise<any> =>
  page.evaluate(`(${fn.toString()})(window.__kit)`);

describe('Musical LFO', () => {
  it("one wheel notch on Shape Drums' Beat changes its tempo a little, shown in bpm", async () => {
    const { page, errors } = await openKit(h);
    await waitCompiled(page);
    await page.keyboard.press('Control+Alt+KeyN');
    await page.waitForSelector('[data-testid=start-screen]');
    await page.click('[data-work=toy]');
    await page.waitForSelector('[data-testid=start-screen]', { state: 'detached' });
    await page.click('[data-testid=view-patch]');
    const knob = page.locator('.vue-flow__node[data-id="beat1"] .grid-knob').first();
    await knob.waitFor();
    const rate = () => kit(page, k => k.doc.value.nodes.beat1.values.rate);
    assert.equal(await rate(), 100);
    assert.equal(await knob.getAttribute('title'), 'Rate: 100.0 bpm');
    await knob.hover();
    await page.mouse.wheel(0, 100);
    await page.waitForFunction(
      () => (window as any).__kit.doc.value.nodes.beat1.values.rate !== 100,
    );
    const turned = await rate();
    assert.ok(turned > 90 && turned < 100, `a notch down from 100 bpm gave ${turned}`);
    assert.match((await knob.getAttribute('title'))!, /^Rate: [\d.]+ bpm$/);
    assert.deepEqual(errors, []);
    await page.close();
  });

  it('its tile in the module list shows its gate inputs', async () => {
    const { page, errors } = await openKit(h);
    await waitCompiled(page);
    await page.click('[data-testid=view-patch]');
    await page.fill('[data-testid=palette-filter]', 'Musical LFO');
    const tile = page.locator('[data-testid=grid-palette] [data-type="den.musicalLfo"]');
    await tile.waitFor();
    assert.equal(await tile.locator('.pins.l .ring').count(), 2);
    assert.deepEqual(errors, []);
    await page.close();
  });
});
