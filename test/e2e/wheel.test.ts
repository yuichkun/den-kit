// The wheel on the plugin screen's knob and slider: a mouse notch moves a control
// by 1% of its range (rule 3 in src/behaviors/index.ts), and a trackpad's many small
// events move it by as much as it scrolls. The mouse is Playwright's (DevTools gives each
// of its events one notch in wheelDeltaY, whatever its deltaY); macOS's and the trackpads'
// events are sent in the shape Chromium gives them (see test/unit/behaviors/rules.test.ts).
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

/** Wheel events of a given deltaY and wheelDeltaY (at a device pixel ratio of 1). */
async function shaped(page: Page, selector: string, part: string, events: Array<[number, number]>) {
  await page.locator(`${selector} ${part}`).evaluate((el, list) => {
    for (const [deltaY, wheelDeltaY] of list) {
      const e = new WheelEvent('wheel', {
        deltaY,
        bubbles: true,
        cancelable: true,
        composed: true,
      });
      Object.defineProperty(e, 'wheelDeltaY', { value: wheelDeltaY });
      el.dispatchEvent(e);
    }
  }, events);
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
      // Two notches down, one up, as a mouse sends them.
      await scroll(page, selector, part, [100, 100, -100]);
      assert.ok(Math.abs((await valueOf(page, id)) - 49) < 1e-6, `${await valueOf(page, id)}`);
      // A trackpad on Windows or Linux: twenty small events, 120 px of scrolling a notch.
      await shaped(page, selector, part, Array<[number, number]>(20).fill([-6, 6]));
      assert.ok(Math.abs((await valueOf(page, id)) - 50) < 1e-6, `${await valueOf(page, id)}`);
      // macOS: a slow mouse notch is 4 px but one notch; an accelerated one too.
      await shaped(page, selector, part, [
        [-4, 120],
        [-40, 120],
      ]);
      assert.ok(Math.abs((await valueOf(page, id)) - 52) < 1e-6, `${await valueOf(page, id)}`);
      // A macOS trackpad: 40 points of scrolling, in events of 2, are one notch.
      await shaped(page, selector, part, Array<[number, number]>(20).fill([2, -6]));
      assert.ok(Math.abs((await valueOf(page, id)) - 51) < 1e-6, `${await valueOf(page, id)}`);
      assert.deepEqual(errors, []);
      await page.close();
    });
  }
});

describe('the wheel on a canvas', () => {
  it('a canvas gets the wheel in the same notches, 100 a notch: from a macOS mouse, from lines and pages', async () => {
    const { page, errors } = await openKit(h);
    await waitCompiled(page);
    const PART = `export default {
  draw(ctx, f) { ctx.clearRect(0, 0, f.w, f.h); },
  pointer(e, f) { if (e.type === 'wheel') f.set('wdy', f.value('wdy') + e.dy); },
};`;
    assert.ok(
      await page.evaluate(
        code =>
          (window as any).__kit.commit([
            {
              op: 'addNode',
              node: {
                id: 'wdy',
                type: 'ui.knob',
                label: 'dy',
                pos: { x: -300, y: 0 },
                config: { min: -1000, max: 1000, scale: 'linear', unit: '' },
                values: { value: 0 },
              },
            },
            {
              op: 'addElement',
              element: { kind: 'canvas', code, rect: { x: 40, y: 40, w: 300, h: 200 } },
            },
          ]).ok,
        PART,
      ),
    );
    await page.keyboard.press('Control+Alt+KeyE');
    await page.waitForSelector('[data-element=canvas1] .canvas-box[data-interactive]');
    const send = (deltaY: number, deltaMode: number, wheelDeltaY?: number) =>
      page.locator('[data-element=canvas1] .canvas-box canvas').evaluate(
        (el, [deltaY, deltaMode, legacy]) => {
          const e = new WheelEvent('wheel', { deltaY, deltaMode, bubbles: true, cancelable: true });
          if (legacy !== undefined) Object.defineProperty(e, 'wheelDeltaY', { value: legacy });
          el.dispatchEvent(e);
        },
        [deltaY, deltaMode, wheelDeltaY] as const,
      );
    const dy = (want: number) =>
      page.waitForFunction(
        w => Math.abs((window as any).__kit.doc.value.nodes.wdy.values.value - w) < 1e-6,
        want,
      );
    await send(4, 0, -120); // a slow macOS notch down
    await dy(100);
    await send(3, 1); // three lines (Firefox's notch)
    await dy(200);
    await send(-1, 2); // a page up
    await dy(100);
    assert.deepEqual(errors, []);
    await page.close();
  });
});
