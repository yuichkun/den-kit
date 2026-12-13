// The editor's font selectors change both ordinary plugin text and the running code part.
// Only the pod is substituted. The part renders with its own document and the work's sandbox.
import { after, before, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import type { Frame, Page } from 'playwright';
import { assetFontFamily } from '../../src/work/ui.ts';
import { kitRoot, openKit, startHarness, waitCompiled, type Harness } from './harness.ts';

const sample = 'Midnight Melody';
const specimen = `import { part } from '../kit';
export default part({ mount(root) {
  root.style.font = '32px var(--dk-font)';
  root.textContent = 'Midnight Melody';
} });`;

let h: Harness;
before(async () => {
  h = await startHarness({ pod: true });
});
after(async () => {
  await h?.close();
});

async function metrics(context: Page | Frame, selector: string, family: string) {
  return context.evaluate(
    async ({ selector, family, sample }) => {
      const element = document.querySelector(selector)!;
      const stack = getComputedStyle(element).fontFamily;
      const faces = await document.fonts.load('32px ' + stack, sample);
      const g = document.createElement('canvas').getContext('2d')!;
      g.font = '32px ' + stack;
      return {
        used: faces.some(
          f =>
            f.family.replace(/["']/g, '').toLowerCase() === family.toLowerCase() &&
            f.status === 'loaded',
        ),
        width: g.measureText(sample).width,
      };
    },
    { selector, family, sample },
  );
}

it(
  "uses the work's fonts at mount and after a change in the plugin inspector",
  { timeout: 300000 },
  async () => {
    const { page, errors } = await openKit(h);
    await waitCompiled(page);
    const ok = await page.evaluate(
      ({ specimen, sample }) => {
        const k = (window as any).__kit;
        const files = Object.fromEntries(
          [...k.pod.wanted()].filter(
            ([p]: [string]) => p !== 'src/kit/controls.ts' && !p.startsWith('src/kit/behaviors/'),
          ),
        );
        return k.commit([
          { op: 'setProjectFiles', files: { ...files, 'src/parts/specimen.ts': specimen } },
          {
            op: 'addElement',
            element: {
              kind: 'text',
              id: 'reference',
              text: sample,
              rect: { x: 20, y: 20, w: 400, h: 54 },
              textStyle: { size: 32 },
            },
          },
          {
            op: 'addElement',
            element: {
              kind: 'code',
              id: 'specimen',
              part: 'specimen',
              rect: { x: 20, y: 84, w: 400, h: 54 },
              props: {},
            },
          },
        ]).ok;
      },
      { specimen, sample },
    );
    assert.equal(ok, true);
    await page.getByTestId('view-plugin').click();
    await page.getByTestId('plugin-edit').click();
    const cell = page.locator('[data-element=specimen] [data-code-state=ready] iframe');
    const check = async (family: string) => {
      await cell.waitFor({ timeout: 120000 });
      const frame = await (await cell.elementHandle())!.contentFrame();
      assert.ok(frame);
      assert.notEqual(new URL(frame.url()).origin, new URL(page.url()).origin);
      await frame.waitForFunction(
        ({ family, sample }) => {
          const root = document.getElementById('root');
          return (
            root?.textContent === sample &&
            getComputedStyle(root).fontFamily.toLowerCase().includes(family.toLowerCase())
          );
        },
        { family, sample },
      );
      const host = await metrics(page, '[data-element=reference] .text', family);
      const part = await metrics(frame, '#root', family);
      assert.ok(host.used, family + ' is loaded in the plugin');
      assert.ok(part.used, family + ' is loaded in the code part');
      assert.equal(part.width, host.width, family);
      return frame;
    };
    await check('Lato');
    const font = page.locator('select[data-token=font]');
    await font.selectOption('caveat');
    const frame = await check('Caveat');
    const before = await frame.evaluate(() => document.fonts.size);
    await page.locator('select[data-token=labelFont]').selectOption('caveat');
    await frame.waitForFunction(() =>
      getComputedStyle(document.documentElement)
        .getPropertyValue('--dk-label-font')
        .includes('Caveat'),
    );
    assert.equal(await frame.evaluate(() => document.fonts.size), before);

    const oldWindow = await cell.evaluateHandle(el => (el as HTMLIFrameElement).contentWindow);
    const path = 'assets/Display.woff2';
    await page.getByTestId('assets-tab').click();
    await page.getByTestId('asset-input').setInputFiles({
      name: 'Display.woff2',
      mimeType: 'font/woff2',
      buffer: await readFile(
        kitRoot + '/node_modules/@fontsource/bebas-neue/files/bebas-neue-latin-400-normal.woff2',
      ),
    });
    await page.locator('[data-asset="assets/Display.woff2"]').waitFor();
    await page.getByTestId('inspector-tab').click();
    await font.selectOption(path);
    // Asset changes reach the same page. A different build still has to
    // retire it and ignore messages from its window, even on the same origin.
    assert.equal(await check(assetFontFamily(path)), frame);
    const retired = page.waitForEvent('framedetached', f => f === frame);
    assert.equal(
      await page.evaluate(
        source =>
          (window as any).__kit.commit([
            { op: 'setProjectFiles', files: { 'src/parts/specimen.ts': source } },
          ]).ok,
        specimen.replace('root.style.font', "root.dataset.updated = 'yes'; root.style.font"),
      ),
      true,
    );
    await retired;
    const current = await check(assetFontFamily(path));
    assert.equal(await current.locator('#root').getAttribute('data-updated'), 'yes');
    assert.ok(frame.isDetached(), 'A new publication must retire the old frame.');
    // Even with the correct work origin, a late message from the old window
    // must not mark the freshly mounted part as broken.
    await page.evaluate(
      ({ previous, origin }) => {
        window.dispatchEvent(
          new MessageEvent('message', {
            origin,
            source: previous,
            data: { denkit: 1, type: 'error', message: 'stale' },
          }),
        );
      },
      { previous: oldWindow, origin: new URL(current.url()).origin },
    );
    await oldWindow.dispose();
    assert.equal(await cell.count(), 1);
    await font.selectOption('');
    await check('Lato');
    assert.deepEqual(errors, []);
    await page.close();
  },
);
