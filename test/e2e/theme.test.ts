// den-kit's theme, chosen in Settings: it changes den-kit's own screens and the cables'
// route, is kept for the next start, and leaves the work's plugin screen as it was.
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { Page } from 'playwright';
import { THEME_TOKENS } from '../../src/work/themes.ts';
import { THEMES } from '../../src/editor/theme.ts';
import {
  openKit,
  reloadKit,
  startAudio,
  startHarness,
  waitCompiled,
  type Harness,
} from './harness.ts';

let h: Harness;
before(async () => {
  h = await startHarness();
});
after(async () => {
  await h?.close();
});

const theme = (page: Page) => page.evaluate(() => document.documentElement.dataset.theme);
const canvas = (page: Page) => page.evaluate(() => getComputedStyle(document.body).backgroundColor);
/** The drawn line of every cable that is not a short arrow between neighbors. */
const cables = (page: Page) =>
  page.$$eval('.kit-edge:not(.adjacent)', edges =>
    edges.map(e => ({
      kind: e.getAttribute('data-kind'),
      d: e.querySelector('.cable')!.getAttribute('d')!,
      dashes: getComputedStyle(e.querySelector('.cable')!).strokeDasharray,
    })),
  );
async function pluginLook(page: Page) {
  await page.click('[data-testid=view-ui]');
  const look = await page
    .locator('[data-testid=plugin-window]')
    .evaluate(el => getComputedStyle(el).backgroundColor);
  await page.click('[data-testid=view-sound]');
  return look;
}

describe("den-kit's theme", () => {
  it('Settings changes the theme in any host, keeps it, and leaves the plugin screen alone', async () => {
    const { page, errors } = await openKit(h);
    await waitCompiled(page);
    assert.equal(await theme(page), 'tile-light');
    const before = { canvas: await canvas(page), plugin: await pluginLook(page) };
    let drawn = await cables(page);
    assert.ok(drawn.some(c => c.kind === 'audio') && drawn.some(c => c.kind === 'control'));
    // What a cable carries is in its line: audio solid, control dashed.
    for (const c of drawn) assert.equal(c.dashes === 'none', c.kind === 'audio', c.kind!);
    assert.ok(
      drawn.every(c => c.d.includes('C')),
      'Tile cables curve',
    );

    // Appearance and sound are available in every host.
    await page.click('[data-testid=desktop-settings-open]');
    await page.getByTestId('settings-sound').click();
    const mute = page.getByRole('checkbox', { name: 'Mute runaway sound' });
    assert.equal(await mute.isChecked(), true);
    await mute.uncheck();
    await page.getByTestId('settings-look').click();
    await page.click('[data-testid=settings-theme] [data-value=plate-dark]');
    assert.equal(await theme(page), 'plate-dark');
    await page.keyboard.press('Escape');
    assert.notEqual(await canvas(page), before.canvas);
    drawn = await cables(page);
    assert.ok(drawn.length > 0 && drawn.every(c => !c.d.includes('C')), 'Plate cables are angled');
    for (const c of drawn) assert.equal(c.dashes === 'none', c.kind === 'audio', c.kind!);
    assert.equal(await pluginLook(page), before.plugin);

    await page.evaluate(() => sessionStorage.setItem('kit-e2e-keep', '1'));
    await reloadKit(page);
    await page.waitForFunction(() => document.documentElement.dataset.theme === 'plate-dark');
    await startAudio(page);
    await page.evaluate(() => (window as any).__kit.loadStarter('pad'));
    await page.click('[data-testid=desktop-settings-open]');
    await page.getByTestId('settings-sound').click();
    assert.equal(await mute.isChecked(), false);
    assert.equal(
      await page.getByRole('checkbox', { name: 'Clip output at ±0.98' }).isChecked(),
      true,
    );
    assert.deepEqual(errors, []);
    await page.close();
  });

  it('keeps the search prompt, typed text and pressed key names legible in every theme', async () => {
    const { page, errors } = await openKit(h);
    await waitCompiled(page);
    await page.keyboard.down('KeyW');
    await page.keyboard.down('KeyA');
    const keys = page.getByTestId('keyboard').locator('.on .k');
    await keys.first().waitFor();
    for (const { id } of THEMES) {
      await page.evaluate(theme => (document.documentElement.dataset.theme = theme), id);
      const search = await page.getByTestId('palette-filter').evaluate(input => {
        const style = getComputedStyle(input);
        // A transparent field shows the palette behind it.
        const fill =
          style.backgroundColor === 'rgba(0, 0, 0, 0)'
            ? getComputedStyle(input.closest('[data-testid=grid-palette]')!).backgroundColor
            : style.backgroundColor;
        return [getComputedStyle(input, '::placeholder').color, style.color].map(text => ({
          text,
          fill,
        }));
      });
      const labels = await keys.evaluateAll(names =>
        names.map(name => ({
          text: getComputedStyle(name).color,
          fill: getComputedStyle(name.parentElement!).backgroundColor,
        })),
      );
      assert.equal(labels.length, 2);
      for (const { text, fill } of [...search, ...labels]) {
        const ratio = contrast(rgba(text), rgba(fill));
        assert.ok(ratio >= 4.5, `${id}: ${text} on ${fill} is ${ratio.toFixed(2)}:1`);
      }
    }
    await page.keyboard.up('KeyA');
    await page.keyboard.up('KeyW');
    assert.deepEqual(errors, []);
    await page.close();
  });

  it('shows the work’s colours and makes room for text effects in the UI inspector', async () => {
    const { page, errors } = await openKit(h, { viewport: { width: 1366, height: 768 } });
    await waitCompiled(page);
    await page.getByTestId('view-ui').click();
    await page.getByTestId('plugin-edit').click();
    const field = (name: string) =>
      page
        .getByTestId('plugin-inspector')
        .locator('.row')
        .filter({ has: page.locator(`label:text-is("${name}")`) });
    const set = async (name: string, color: string) => {
      const input = field(name).locator('input[type=text]');
      await input.fill(color);
      await input.press('Enter');
    };
    const swatch = field('Foreground').locator('input[type=color]');
    assert.equal(await swatch.inputValue(), THEME_TOKENS.graphite.fg);
    for (const color of ['red', 'rgb(255, 0, 0)', 'hsl(0, 100%, 50%)', '#f00', '#ff0000']) {
      await set('Foreground', color);
      assert.equal(await swatch.inputValue(), '#ff0000', color);
    }
    await set('Foreground', 'accent');
    assert.equal(await swatch.inputValue(), THEME_TOKENS.graphite.accent);
    await set('Accent', '#12abcd');
    assert.equal(await swatch.inputValue(), '#12abcd');
    await page.getByTestId('plugin-add').click();
    await page.getByTestId('insert-search').fill('text');
    await page.keyboard.press('Enter');
    await page.waitForSelector('.text-edit');
    await page.keyboard.press('Control+Enter');
    const style = page.locator('.text-style');
    for (const name of ['Glow', 'Outline']) {
      await style.getByRole('button', { name: 'Add text effect' }).click();
      await style.getByRole('menuitem', { name, exact: true }).click();
    }
    for (const value of ['glow', 'accent']) {
      const input = style.locator(`input[data-committed="${value}"]`);
      for (const color of [value, '#ffffff']) {
        await input.fill(color);
        assert.ok(await input.evaluate(e => e.scrollWidth <= e.clientWidth), color);
      }
    }
    assert.deepEqual(errors, []);
    await page.close();
  });

  it('keeps the text of a button with its own fill readable under the mouse, in every theme', async () => {
    const { page, errors } = await openKit(h);
    await waitCompiled(page);
    await page.keyboard.press('Control+Shift+KeyF');
    await page.waitForSelector('[data-testid=leave-focus]');
    // The toolbar's "Update ready" shows only in the desktop app when an update is staged; its rule is global.
    await page.evaluate(() => {
      const b = document.createElement('button');
      b.className = 'update-ready';
      b.textContent = 'Update ready';
      b.style.cssText = 'position:fixed;left:10px;top:10px;z-index:99';
      document.body.append(b);
    });
    for (const t of THEMES) {
      await page.evaluate(id => (document.documentElement.dataset.theme = id), t.id);
      for (const sel of ['[data-testid=leave-focus]', '.update-ready']) {
        await page.hover(sel);
        const [text, fill, hint] = await page.locator(sel).evaluate(e => {
          const c = getComputedStyle(e);
          const k = e.querySelector('.kbd-hint');
          return [c.color, c.backgroundColor, k ? getComputedStyle(k).color : c.color];
        });
        // An opaque fill, so the text does not depend on what is under the button (the work, in full screen).
        assert.equal(
          rgba(fill)[3],
          1,
          `${t.id} ${sel}: the fill under the mouse is opaque (${fill})`,
        );
        const ratio = contrast(rgba(text), rgba(fill));
        assert.ok(ratio >= 4.5, `${t.id} ${sel}: ${text} on ${fill} is ${ratio.toFixed(2)}:1`);
        const key = contrast(rgba(hint), rgba(fill));
        assert.ok(key >= 4.5, `${t.id} ${sel}: the key's hint is ${key.toFixed(2)}:1`);
      }
    }
    assert.deepEqual(errors, []);
    await page.close();
  });
});

/** A computed color, `rgb()`, `rgba()` or `color(srgb …)`, as 0–1 channels and alpha. */
function rgba(css: string): [number, number, number, number] {
  const n = css.match(/[\d.]+/g)!.map(Number);
  const srgb = css.startsWith('color(');
  const [r, g, b] = n.slice(0, 3).map(v => (srgb ? v : v / 255)) as [number, number, number];
  return [r, g, b, n[3] ?? 1];
}
function contrast(a: number[], b: number[]) {
  const lum = ([r, g, b]: number[]) => {
    const lin = (v: number) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
    return 0.2126 * lin(r!) + 0.7152 * lin(g!) + 0.0722 * lin(b!);
  };
  const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
}
