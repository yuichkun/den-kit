// Patch canvas selection, panning, zooming and insertion.
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { Page } from 'playwright';
import { openKit, startHarness, waitCompiled, type Harness } from './harness.ts';

const kit = (page: Page, fn: (k: any) => unknown): Promise<any> =>
  page.evaluate(`(${fn.toString()})(window.__kit)`);
const transform = (page: Page) =>
  page.evaluate(() => {
    const t = (document.querySelector('.vue-flow__transformationpane') as HTMLElement).style
      .transform;
    const m = /translate\(([-\d.]+)px,\s*([-\d.]+)px\)\s*scale\(([\d.]+)\)/.exec(t);
    return m ? { x: Number(m[1]), y: Number(m[2]), k: Number(m[3]) } : { x: 0, y: 0, k: 1 };
  });
/** A point on empty canvas near a node (nothing but the pane under it). */
async function emptyPointNear(
  page: Page,
  id: string,
): Promise<{ x: number; y: number; box: { x: number; y: number; width: number; height: number } }> {
  const box = (await page.locator(`.vue-flow__node[data-id="${id}"]`).boundingBox())!;
  for (const [dx, dy] of [
    [-40, -40],
    [-60, -20],
    [-20, -60],
    [-80, -80],
    [-40, 40],
  ]) {
    const p = { x: box.x + dx, y: box.y + dy };
    const empty = await page.evaluate(
      ({ x, y }) =>
        !!document.elementFromPoint(x, y)?.closest('.vue-flow__pane') &&
        !document.elementFromPoint(x, y)?.closest('.vue-flow__node, .vue-flow__edge'),
      p,
    );
    if (empty) return { ...p, box };
  }
  throw new Error(`no empty canvas near ${id}`);
}

let h: Harness;
before(async () => {
  h = await startHarness();
});
after(async () => {
  await h?.close();
});

describe('the patch canvas', () => {
  it('dragging on empty canvas selects what the box touches; the wheel pans; Ctrl + wheel zooms; double click still adds', async () => {
    // Keep the oscillator in view after panning and zooming on a canvas without the AI dock.
    const { page, errors } = await openKit(h, { viewport: { width: 1040, height: 900 } });
    await waitCompiled(page);
    const start = await emptyPointNear(page, 'osc1');
    await page.mouse.move(start.x, start.y);
    await page.mouse.down();
    await page.mouse.move(start.box.x + start.box.width / 2, start.box.y + start.box.height / 2, {
      steps: 6,
    });
    await page.mouse.up();
    assert.ok(
      (await kit(page, k => k.selection.value)).includes('osc1'),
      'the box selected osc1 without any key held',
    );
    // Scrolling pans (it does not zoom).
    const t0 = await transform(page);
    await page.mouse.move(start.x, start.y);
    await page.mouse.wheel(0, 240);
    await page.waitForTimeout(250);
    const t1 = await transform(page);
    assert.ok(Math.abs(t1.y - t0.y) > 50, `the view moved up (${t0.y} → ${t1.y})`);
    assert.equal(t1.k, t0.k);
    // Ctrl (⌘ on a Mac) + wheel zooms, the way a pinch does.
    await page.keyboard.down('Control');
    await page.mouse.wheel(0, -300);
    await page.keyboard.up('Control');
    await page.waitForTimeout(250);
    assert.ok((await transform(page)).k > t1.k, 'zoomed in');
    // Double click on empty canvas still opens the module search there.
    const empty = await emptyPointNear(page, 'osc1');
    await page.mouse.dblclick(empty.x, empty.y);
    await page.waitForSelector('[data-testid=palette-search]');
    assert.deepEqual(errors, []);
    await page.close();
  });
});
