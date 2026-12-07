// The lists for adding (Tab on the patch, Shift+Space on the plugin) fit in the area they
// open over, on small and zoomed windows, and the row the arrow keys choose stays in sight.
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { Page } from 'playwright';
import { openKit, startHarness, waitCompiled, type Harness } from './harness.ts';

let h: Harness;
before(async () => {
  h = await startHarness({ bridge: false });
});
after(async () => {
  await h?.close();
});

/** Laptop windows people bring, as the page sees them: a browser zoom divides the window by the zoom. */
const WINDOWS = [
  { name: '1366×768 at 125%', width: Math.round(1366 / 1.25), height: Math.round(768 / 1.25) },
  { name: '1280×720', width: 1280, height: 720 },
  { name: '1024×768', width: 1024, height: 768 },
  { name: '1366×768 at 150%', width: Math.round(1366 / 1.5), height: Math.round(768 / 1.5) },
  { name: '1440×900 at 150%', width: 960, height: 600 },
];

interface Seen {
  /** The list's box lies inside the area it opens over. */
  inside: boolean;
  /** Rows whose left end is on top, not under another part of the screen. */
  visible: number;
  rows: number;
  /** The row the keys chose is on top and inside the list's scrolled area. */
  chosenVisible: boolean;
}

/** What a person sees of the list `list` opened over `area`; `row` picks its rows, `chosen` the chosen one. */
function look(page: Page, s: { list: string; area: string; row: string; chosen: string }) {
  return page.evaluate(({ list, area, row, chosen }): Seen => {
    const box = document.querySelector(list)!.getBoundingClientRect();
    const a = document.querySelector(area)!.getBoundingClientRect();
    const within = (r: DOMRect, o: DOMRect) =>
      r.left >= o.left - 0.5 &&
      r.top >= o.top - 0.5 &&
      r.right <= o.right + 0.5 &&
      r.bottom <= o.bottom + 0.5;
    const onTop = (el: Element, x: number, y: number) => {
      const hit = document.elementFromPoint(x, y);
      return !!hit && el.contains(hit);
    };
    const rows = [...document.querySelectorAll(`${list} ${row}`)];
    const seen = (el: Element) => {
      const r = el.getBoundingClientRect();
      return onTop(el, r.left + 4, r.top + r.height / 2);
    };
    const c = document.querySelector(`${list} ${chosen}`);
    const cr = c?.getBoundingClientRect();
    const scroller = c?.parentElement?.getBoundingClientRect();
    return {
      inside:
        within(box, a) && box.right <= innerWidth && box.bottom <= innerHeight && box.left >= 0,
      visible: rows.filter(seen).length,
      rows: rows.length,
      chosenVisible:
        !!c &&
        seen(c) &&
        onTop(c, cr!.right - 4, cr!.top + cr!.height / 2) &&
        cr!.top >= scroller!.top - 0.5 &&
        cr!.bottom <= scroller!.bottom + 0.5,
    };
  }, s);
}

async function pluginEdit(page: Page) {
  await page.keyboard.press('Control+Alt+KeyE');
  await page.waitForSelector('[data-testid=plugin-view]');
  await page.keyboard.press('Control+KeyE');
  await page.waitForSelector('[data-testid=plugin-edit].active');
}

describe('the lists for adding on small windows', () => {
  for (const w of WINDOWS)
    it(`fit and keep the chosen row in sight at ${w.name}`, async () => {
      const { page, errors } = await openKit(h, {
        viewport: { width: w.width, height: w.height },
      });
      await waitCompiled(page);

      // Tab on the patch, then double-click near the bottom right corner of the canvas.
      const patch = {
        list: '.palette',
        area: '[data-testid=patch-view]',
        row: 'li',
        chosen: 'li.active',
      };
      const pane = (await page.locator('[data-testid=patch-view]').boundingBox())!;
      for (const open of ['tab', 'corner'] as const) {
        if (open === 'tab') {
          await page.locator('[data-testid=patch-view]').focus();
          await page.keyboard.press('Tab');
        } else {
          await page.keyboard.press('Escape');
          await page.waitForSelector('.palette', { state: 'detached' });
          await page.mouse.dblclick(pane.x + pane.width - 12, pane.y + pane.height - 12);
        }
        await page.waitForSelector('[data-testid=palette-search]');
        let seen = await look(page, patch);
        assert.ok(seen.inside, `${open}: the search lies inside the canvas`);
        assert.ok(seen.visible >= 3, `${open}: ${seen.visible} rows show`);
        for (let i = 0; i < 12; i++) {
          await page.keyboard.press('ArrowDown');
          seen = await look(page, patch);
          assert.ok(seen.chosenVisible, `${open}: row ${i + 1} chosen with ↓ shows`);
        }
        for (let i = 0; i < 12; i++) await page.keyboard.press('ArrowUp');
        assert.ok((await look(page, patch)).chosenVisible, `${open}: the first row shows again`);
      }
      await page.keyboard.press('Escape');

      // Shift+Space on the plugin, then double-click near the stage's bottom right corner.
      await pluginEdit(page);
      const plugin = {
        list: '[data-testid=insert-menu]',
        area: '.stage',
        row: '.item',
        chosen: '.item.current',
      };
      const stage = (await page.locator('.stage').boundingBox())!;
      for (const open of ['keys', 'corner'] as const) {
        if (open === 'keys') await page.keyboard.press('Shift+Space');
        else {
          await page.keyboard.press('Escape');
          await page.waitForSelector('[data-testid=insert-menu]', { state: 'detached' });
          await page.mouse.dblclick(stage.x + stage.width - 12, stage.y + stage.height - 12);
        }
        await page.waitForSelector('[data-testid=insert-menu]');
        let seen = await look(page, plugin);
        assert.ok(seen.inside, `${open}: the list lies inside the plugin's area`);
        assert.ok(seen.visible >= 3, `${open}: ${seen.visible} rows show their names`);
        for (let i = 0; i < seen.rows; i++) {
          await page.keyboard.press('ArrowDown');
          seen = await look(page, plugin);
          assert.ok(seen.chosenVisible, `${open}: row ${i + 1} chosen with ↓ shows`);
        }
      }
      assert.deepEqual(errors, []);
      await page.close();
    });
});
