// The patch inspector shows a module's name as written at its top: a long name
// with no spaces, such as a file's name a Sampler takes, breaks inside the
// inspector instead of running past its edge.
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { Page } from 'playwright';
import { openKit, startHarness, waitCompiled, type Harness } from './harness.ts';

const kit = (page: Page, fn: (k: any) => unknown): Promise<any> =>
  page.evaluate(`(${fn.toString()})(window.__kit)`);
/** How far each box's content reaches past its own width, in pixels. */
const overflow = (page: Page, selectors: string[]): Promise<number[]> =>
  page.evaluate(
    list =>
      list.map(s => {
        const el = document.querySelector(s)!;
        return el.scrollWidth - el.clientWidth;
      }),
    selectors,
  );

let h: Harness;
before(async () => {
  h = await startHarness({ bridge: false });
});
after(async () => {
  await h?.close();
});

describe('long names in the patch inspector', () => {
  it('break inside the inspector, in the heading and in the line saying which part a module is in', async () => {
    const { page, errors } = await openKit(h);
    await waitCompiled(page);
    const name = 'Kick_808_Hard_Long_Sustained_Analog_Processed_01_Extra_Wide_Name';
    await kit(page, k => {
      const r = k.commit([{ op: 'setLabel', node: 'osc1', label: 'x'.repeat(80) }]);
      if (!r.ok) throw r.error;
      k.select(['osc1']);
    });
    await page.waitForSelector('[data-testid=inspector] .mname');
    assert.deepEqual(
      await overflow(page, ['[data-testid=inspector] .mname', '[data-testid=inspector]']),
      [0, 0],
    );
    // Inside a part with a long name, the module's line names the part.
    await page.evaluate(n => {
      const k = (window as any).__kit;
      const r = k.commit([{ op: 'makePart', ids: ['filter1'], name: n }]);
      if (!r.ok) throw r.error;
      const part = Object.values<any>(k.doc.value.nodes).find(x => x.type === 'kit.part');
      k.enterPart(part.id);
      k.select(['filter1']);
    }, name);
    await page.waitForSelector('[data-testid=inspector] .msub:has-text("inside")');
    assert.deepEqual(
      await overflow(page, ['[data-testid=inspector] .msub', '[data-testid=inspector]']),
      [0, 0],
    );
    assert.deepEqual(errors, []);
    await page.close();
  });
});
