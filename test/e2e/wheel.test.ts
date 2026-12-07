// The wheel on the plugin screen's knob and slider, as Chromium sends it: a mouse
// notch moves a control by 1% of its range (rule 3 in src/behaviors/index.ts), and
// a trackpad's many small events move it by as much as it scrolls.
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { Page } from 'playwright';
import { openKit, startHarness, waitCompiled, type Harness } from './harness.ts';

const kit = (page: Page, fn: (k: any) => unknown): Promise<any> =>
  page.evaluate(`(${fn.toString()})(window.__kit)`);
const valueOf = (page: Page, id: string): Promise<number> =>
  page.evaluate(`window.__kit.doc.value.nodes[${JSON.stringify(id)}].values.value`);

let h: Harness;
before(async () => {
  h = await startHarness({ bridge: false });
});
after(async () => {
  await h?.close();
});

async function withControls(page: Page) {
  await waitCompiled(page);
  assert.ok(
    await kit(page, k =>
      ['knob', 'slider'].every(
        (type, i) =>
          k.commit([
            {
              op: 'addNode',
              node: {
                id: `w${type}`,
                type: `ui.${type}`,
                label: type,
                pos: { x: -300, y: i * 200 },
                panel: { x: 40 + i * 160, y: 40, w: type === 'knob' ? 120 : 60, h: 200 },
                config: { min: 0, max: 100, scale: 'linear', unit: '' },
                values: { value: 50 },
              },
            },
          ]).ok,
      ),
    ),
  );
  await page.keyboard.press('Control+Alt+KeyE');
  await page.waitForSelector('[data-testid=plugin-view]');
}

/** Scroll over a control's part that takes the pointer, one wheel event per entry of `deltas`. */
async function scroll(page: Page, selector: string, part: string, deltas: number[]) {
  const target = page.locator(`${selector} ${part}`);
  await target.waitFor({ state: 'visible' });
  await target.hover();
  for (const dy of deltas) await page.mouse.wheel(0, dy);
  // Wheel events are delivered after the call returns.
  await page.waitForTimeout(200);
}

describe('the wheel on the plugin screen', () => {
  for (const [type, part] of [
    ['knob', '.dial'],
    ['slider', '.track'],
  ] as const) {
    it(`a mouse notch moves a ${type} by 1% of its range; a trackpad by as much as it scrolls`, async () => {
      const { page, errors } = await openKit(h);
      await withControls(page);
      const selector = `[data-widget=w${type}] dk-${type}`;
      const id = `w${type}`;
      // Two notches down, one up, as a mouse sends them (100 px each).
      await scroll(page, selector, part, [100, 100, -100]);
      assert.ok(Math.abs((await valueOf(page, id)) - 49) < 1e-6, `${await valueOf(page, id)}`);
      // A trackpad: twenty small events that add up to one notch's worth of scrolling.
      await scroll(page, selector, part, Array<number>(20).fill(-5));
      assert.ok(Math.abs((await valueOf(page, id)) - 50) < 1e-6, `${await valueOf(page, id)}`);
      assert.deepEqual(errors, []);
      await page.close();
    });
  }
});
