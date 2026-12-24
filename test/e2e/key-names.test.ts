// The shortcuts den-kit shows are named as the person's keyboard names them: Ctrl, Alt and
// Shift on Windows and Linux, ⌘ ⌥ ⇧ on a Mac (the host's KeyNames, src/host/keys.ts), and
// the Ctrl shortcuts they name do what they say there.
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { Page } from 'playwright';
import { instrumentSession } from '../fakes/instrument-session.ts';
import { THEMES } from '../../src/editor/theme.ts';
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

async function editUI(page: Page) {
  await page.keyboard.press('Control+Alt+KeyE');
  await page.waitForSelector('[data-testid=ui-view]');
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
  it('does not advertise requests on the start overlay without AI', async () => {
    const { page, errors } = await openKit(h, { start: false, startScreen: true });
    await page.getByTestId('start-screen').waitFor();
    assert.equal(await page.getByTestId('start-describe').count(), 0);
    await page.keyboard.press('Escape');
    const overlay = page.getByTestId('start-overlay');
    await overlay.waitFor();
    assert.doesNotMatch(await overlay.innerText(), /type a request/);
    assert.match(await overlay.innerText(), /play/);
    assert.match(await overlay.innerText(), /Sound ⇄ UI/);
    assert.equal((await page.getByTestId('patch-menu').textContent())?.trim(), 'Patch ▾');
    assert.deepEqual(
      (await page.locator('.toolbar .tabs button').allTextContents()).map(label => label.trim()),
      ['Sound', 'UI', 'Code'],
    );
    const masks = new Set<string>();
    for (const view of ['sound', 'ui', 'code']) {
      const icon = page.getByTestId(`view-${view}`).locator(`.${view}-mark`);
      assert.ok(await icon.isVisible(), view);
      assert.equal(await icon.getAttribute('aria-hidden'), 'true');
      const mask = await icon.evaluate(el => getComputedStyle(el).maskImage);
      assert.notEqual(mask, 'none');
      masks.add(mask);
    }
    assert.equal(masks.size, 3, 'each tab has a distinct icon');
    assert.deepEqual(errors, []);
    await page.close();
  });

  for (const system of ['Windows', 'Linux'] as const) {
    it(`on ${system}, the screens name Ctrl, Alt and Shift, never a Mac's keys`, async () => {
      const { page, errors } = await openKit(h, {
        start: false,
        initScript: onSystem(system),
      });
      await page.waitForSelector('[data-testid=view-sound]');
      const start = await shown(page);
      await page.click('[data-testid=start-overlay]');
      await waitCompiled(page);
      await editUI(page);
      const all = [...start, ...(await shown(page))];
      const dock = page.getByTestId('inspector-dock');
      assert.doesNotMatch(await dock.innerText(), /Ctrl\+B/);
      await page.getByTestId('inspector-tab').hover();
      assert.match(await dock.getByRole('tooltip').innerText(), /Ctrl\+B/);
      await page.getByTestId('inspector-close').click();
      await page.keyboard.press('Tab');
      await page.getByTestId('inspector-open').focus();
      assert.match(await dock.getByRole('tooltip').innerText(), /Ctrl\+B/);
      await page.getByTestId('keyboard-close').hover();
      assert.match(
        await page.getByTestId('keyboard').getByRole('tooltip').innerText(),
        /Ctrl\+Shift\+K/,
      );
      assert.deepEqual(
        all.filter(text => /[⌘⌥⇧⌃]/.test(text)),
        [],
      );
      const text = all.join('\n');
      for (const name of [
        'Sound (Ctrl+Alt+E switches)',
        'UI (Ctrl+Alt+E switches)',
        'Ctrl+Z',
        'Shift+Space',
        'Ctrl+Shift+F',
      ])
        assert.ok(text.includes(name), `${name} is not shown`);
      assert.deepEqual(errors, []);
      await page.close();
    });
  }

  for (const ai of [false, true]) {
    it(`on Windows, the toolbar keeps to one line in every theme in a narrow window ${ai ? 'with' : 'without'} requests`, async t => {
      const fixture = ai ? await instrumentSession() : null;
      const host = fixture ? await startHarness({ runtime: fixture.host, localBrowser: true }) : h;
      if (fixture)
        t.after(async () => {
          await host.close();
          await fixture.close();
        });
      const { page, errors } = await openKit(host, {
        initScript: onSystem('Windows'),
        viewport: { width: Math.round(1366 / 1.5), height: Math.round(768 / 1.5) },
      });
      await waitCompiled(page);
      const check = async () => {
        const button = page.getByTestId('ai-open');
        if (ai) assert.match(await button.innerText(), /Ctrl\+J/);
        else assert.equal(await button.getAttribute('popovertarget'), 'ai-entrance');
        assert.ok(await page.getByTestId('desktop-settings-open').isVisible());
        const aligned = await page.locator('.toolbar').evaluate(bar => {
          const { top, height } = bar.getBoundingClientRect();
          return [...bar.querySelectorAll('button, input[type=text]')].every(e => {
            const r = e.getBoundingClientRect();
            return (
              r.width > 0 &&
              r.right <= innerWidth &&
              Math.abs(r.top + r.height / 2 - (top + height / 2)) < 2
            );
          });
        });
        assert.ok(
          aligned,
          `${page.viewportSize()?.width}px, ${await page.evaluate(() => document.documentElement.dataset.theme)}`,
        );
      };
      await check();
      await page.keyboard.press('Control+Alt+KeyN');
      await page.click('[data-work=breath]');
      await waitCompiled(page);
      for (const width of [853, 890]) {
        await page.setViewportSize({ width, height: 540 });
        for (const { id } of THEMES) {
          await page.evaluate(async theme => {
            document.documentElement.dataset.theme = theme;
            await document.fonts.ready;
          }, id);
          await check();
        }
      }
      assert.deepEqual(errors, []);
      await page.close();
    });
  }

  it("on a Mac, the screens name a Mac's keys", async () => {
    const { page, errors } = await openKit(h, { initScript: onSystem('macOS') });
    await waitCompiled(page);
    const text = (await shown(page)).join('\n');
    assert.ok(text.includes('Sound (⌥⌘E switches)'), text);
    assert.ok(text.includes('UI (⌥⌘E switches)'), text);
    assert.ok(!text.includes('Ctrl+'), text);
    await page.getByTestId('inspector-close').hover();
    assert.match(await page.getByTestId('inspector-dock').getByRole('tooltip').innerText(), /⌘B/);
    await page.getByTestId('keyboard-close').hover();
    assert.match(await page.getByTestId('keyboard').getByRole('tooltip').innerText(), /⇧⌘K/);
    assert.deepEqual(errors, []);
    await page.close();
  });

  it('Ctrl+Alt+V spreads the selection down instead of pasting', async () => {
    const { page, errors } = await openKit(h);
    await waitCompiled(page);
    await editUI(page);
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
