// The shortcuts den-kit shows are named as the person's keyboard names them: Ctrl, Alt and
// Shift on Windows and Linux, ⌘ ⌥ ⇧ on a Mac (the host's KeyNames, src/host/keys.ts), and
// the Ctrl shortcuts they name do what they say there.
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { Page } from 'playwright';
import { openKit, startHarness, waitCompiled, type Harness } from './harness.ts';

const kit = (page: Page, fn: (k: any) => unknown): Promise<any> =>
  page.evaluate(`(${fn.toString()})(window.__kit)`);

/** Makes the browser say it runs on `system`, as Chrome does there, whatever this machine is. */
const PLATFORM = { Windows: 'Win32', Linux: 'Linux x86_64', macOS: 'MacIntel' };
const onSystem = (system: keyof typeof PLATFORM) => `
  Object.defineProperty(Navigator.prototype, 'platform', { get: () => ${JSON.stringify(PLATFORM[system])} });
  Object.defineProperty(Navigator.prototype, 'userAgentData', {
    get: () => ({ platform: ${JSON.stringify(system)}, brands: [], mobile: false }),
  });
`;

/** Every tooltip and every piece of text on the page. */
const shown = (page: Page): Promise<string[]> =>
  page.evaluate(() => [
    ...[...document.querySelectorAll('[title]')].map(e => e.getAttribute('title') ?? ''),
    document.body.innerText,
  ]);

async function pluginEdit(page: Page) {
  await page.keyboard.press('Control+Alt+KeyE');
  await page.waitForSelector('[data-testid=plugin-view]');
  await page.keyboard.press('Control+KeyE');
  await page.waitForSelector('[data-testid=plugin-edit].active');
}

let h: Harness;
before(async () => {
  h = await startHarness({ bridge: false });
});
after(async () => {
  await h?.close();
});

describe('key names', () => {
  for (const system of ['Windows', 'Linux'] as const) {
    it(`on ${system}, the screens name Ctrl, Alt and Shift, never a Mac's keys`, async () => {
      const { page, errors } = await openKit(h, {
        start: false,
        initScript: onSystem(system),
      });
      await page.waitForSelector('[data-testid=view-patch]');
      const start = await shown(page);
      await page.click('[data-testid=start-overlay]');
      await waitCompiled(page);
      await pluginEdit(page);
      const all = [...start, ...(await shown(page))];
      assert.deepEqual(
        all.filter(text => /[⌘⌥⇧⌃]/.test(text)),
        [],
      );
      const text = all.join('\n');
      for (const name of ['Patch (Ctrl+Alt+E switches)', 'Ctrl+Z', 'Shift+Space', 'Ctrl+Shift+F'])
        assert.ok(text.includes(name), `${name} is not shown`);
      assert.deepEqual(errors, []);
      await page.close();
    });
  }

  it('on Windows, the toolbar keeps to one line in a 1366×768 window at 150%', async () => {
    const { page, errors } = await openKit(h, {
      initScript: onSystem('Windows'),
      viewport: { width: Math.round(1366 / 1.5), height: Math.round(768 / 1.5) },
    });
    await waitCompiled(page);
    // The AI panel folds away in this window, and its button names Ctrl+J on the toolbar.
    const bar = await page.evaluate(() => {
      const middle = (q: string) => {
        const r = document.querySelector(q)!.getBoundingClientRect();
        return (r.top + r.bottom) / 2;
      };
      return {
        ai: document.querySelector('[data-testid=ai-open]')!.textContent,
        apart: Math.abs(middle('[data-testid=patch-name]') - middle('[data-testid=ai-open]')),
      };
    });
    assert.match(bar.ai ?? '', /Ctrl\+J/);
    assert.ok(bar.apart < 2, `the AI button is ${bar.apart}px from the name's line`);
    assert.deepEqual(errors, []);
    await page.close();
  });

  it("on a Mac, the screens name a Mac's keys", async () => {
    const { page, errors } = await openKit(h, { initScript: onSystem('macOS') });
    await waitCompiled(page);
    const text = (await shown(page)).join('\n');
    assert.ok(text.includes('Patch (⌥⌘E switches)'), text);
    assert.ok(!text.includes('Ctrl+'), text);
    assert.deepEqual(errors, []);
    await page.close();
  });

  it('Ctrl+Alt+V spreads the selection down instead of pasting', async () => {
    const { page, errors } = await openKit(h);
    await waitCompiled(page);
    await pluginEdit(page);
    for (const name of ['rect', 'rect', 'rect']) {
      await page.keyboard.press('Shift+Space');
      await page.keyboard.type(name);
      await page.keyboard.press('Enter');
      await page.waitForSelector('[data-testid=insert-menu]', { state: 'detached' });
    }
    const ids: string[] = await kit(page, k => Object.keys(k.doc.value.ui.elements));
    // Set them apart unevenly, one above the other.
    await kit(page, k => {
      const els = Object.values<any>(k.doc.value.ui.elements);
      k.commit(
        els.map((e: any, i: number) => ({
          op: 'setRect',
          id: e.id,
          rect: { ...e.rect, y: [0, 20, 200][i] },
        })),
      );
    });
    await page.keyboard.press('Control+KeyA');
    await page.keyboard.press('Control+KeyC');
    await page.keyboard.press('Control+Alt+KeyV');
    const rects: Array<{ y: number; h: number }> = await kit(page, k =>
      Object.values<any>(k.doc.value.ui.elements).map((e: any) => e.rect),
    );
    assert.equal(rects.length, ids.length, 'nothing was pasted');
    const ys = rects.map(r => r.y).sort((a, b) => a - b);
    assert.equal(ys[1]! - ys[0]!, ys[2]! - ys[1]!, JSON.stringify(rects));
    assert.deepEqual(errors, []);
    await page.close();
  });
});
