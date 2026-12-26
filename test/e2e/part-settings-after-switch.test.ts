// The UI stays open while a saved build loads and code tools change over to its work.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { openKit, startHarness, waitCompiled } from './harness.ts';

test(
  'the inspector follows the open work’s code part through import, undo and redo',
  { timeout: 300_000 },
  async t => {
    const h = await startHarness({ bridge: false, pod: true });
    t.after(() => h.close());
    const { page, errors } = await openKit(h);
    await waitCompiled(page);
    await page.getByTestId('view-ui').click();
    await page.getByTestId('plugin-edit').click();
    await page.getByTestId('plugin-add').click();
    await page.locator('[data-insert=code]').click();
    await page.locator('[data-prop=color]').waitFor({ timeout: 120_000 });
    const file = await page.evaluateHandle(() => window.__kit.exportWork());

    // Keep the element ID and part name identical, but give the two works different settings.
    await page.evaluate(() => {
      const source = `import { part } from '../kit';
export default part({
  props: { speed: { type: 'number', label: 'Speed', default: 1 } },
  mount(root, kit) { root.textContent = 'Speed ' + kit.props.speed; },
});`;
      const result = window.__kit.commit([
        { op: 'setProjectFiles', files: { 'src/parts/wave.ts': source } },
      ]);
      if (!result.ok) throw Error(result.error.message);
    });
    await page.locator('[data-prop=speed]').waitFor({ timeout: 45_000 });

    const settingsAfter = async (open: () => Promise<void>) => {
      const previous = await page.evaluate(async () => {
        // Match the time the desktop pod gives its disk to finish writing.
        Object.assign(await window.__kit.pod!.ensure(), { settleMs: 1000 });
        return window.__kit.doc.value.id;
      });
      await open();
      await page.waitForFunction(
        id => window.__kit.doc.value.id !== id && window.__kit.pod!.status.value.is === 'ready',
        previous,
        { timeout: 120_000 },
      );
      await page.evaluate(() => window.__kit.codeParts!.beforeLook(window.__kit.doc.value));
      await page.locator('[data-element=code1] [data-code-state=ready]').waitFor();
      await page.locator('[data-layer=code1]').click();
      await page.getByTestId('code-part-state').waitFor();
      return page
        .locator('[data-prop]')
        .evaluateAll(rows => rows.map(row => row.getAttribute('data-prop')));
    };

    const imported = await settingsAfter(async () => {
      assert.ok(await page.evaluate(data => window.__kit.importWork(data), file));
    });
    const undone = await settingsAfter(() => page.keyboard.press('Control+KeyZ'));
    const redone = await settingsAfter(() => page.keyboard.press('Control+Shift+KeyZ'));
    assert.deepEqual(
      { imported, undone, redone },
      { imported: ['color'], undone: ['speed'], redone: ['color'] },
    );
    assert.deepEqual(errors, []);
  },
);
