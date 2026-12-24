import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import type { KitSession } from '../../src/editor/session.ts';
import { startHarness, openKit } from './harness.ts';

declare global {
  interface Window {
    __kit: KitSession;
  }
}

test(
  'an ordinary code part follows saved edits, terminal changes, and switching works',
  { timeout: 240_000 },
  async () => {
    const host = await startHarness({ bridge: false, pod: true });
    try {
      const { page } = await openKit(host);
      const uiTab = page.getByTestId('view-ui');
      const codeTab = page.getByTestId('view-code');
      await uiTab.click();
      await page.keyboard.press('Control+KeyE');
      await page.waitForSelector('[data-testid=plugin-edit].active');
      await page.keyboard.press('Shift+Space');
      await page.getByTestId('insert-menu').waitFor();
      await page.keyboard.type('code part');
      await page.keyboard.press('Enter');
      await page.waitForSelector('[data-code-state=ready]', { timeout: 140_000 });
      const shell = page.getByTestId('pod-command');
      const file = 'src/parts/wave.ts';
      const label = (value: string) =>
        page.getByText(value, { exact: true }).first().waitFor({ timeout: 45_000 });
      await codeTab.click();
      await page.locator('[data-file="src/parts/wave.ts"]').click();
      const editor = page.getByTestId('file-text');
      await editor.fill((await editor.inputValue()).replace('Colour', 'Tint'));
      await page.getByTestId('file-keep').click();
      await uiTab.click();
      await label('Tint');
      // A comment changes the source fingerprint but can leave the built files identical.
      const previous = await page.evaluate(() => window.__kit.codeParts!.built.value!.from);
      await codeTab.click();
      await page.locator('[data-file="src/parts/wave.ts"]').click();
      await editor.fill('// Wave colour\n' + (await editor.inputValue()));
      await page.getByTestId('file-keep').click();
      await page.waitForFunction(
        before => {
          const parts = window.__kit.codeParts!;
          const from = parts.built.value?.from;
          return from !== before && from === parts.builtFrom();
        },
        previous,
        { timeout: 45_000 },
      );
      await uiTab.click();
      await page.waitForSelector('[data-code-state=ready]');
      await label('Tint');
      await codeTab.click();
      // The pod's stand-in runs the command with this computer's sed. A Mac's takes the suffix
      // of a backup after -i, and an empty one for none.
      const inPlace = process.platform === 'darwin' ? "sed -i ''" : 'sed -i';
      await shell.fill(inPlace + " 's/Tint/Shade/' " + file);
      await shell.press('Enter');
      await uiTab.click();
      await label('Shade');
      await codeTab.click();
      await shell.fill("sed 's/Shade/Hue/' " + file + ' > wave.tmp && mv wave.tmp ' + file);
      await shell.press('Enter');
      await uiTab.click();
      await label('Hue');
      await page.keyboard.press('Control+z');
      await label('Shade');
      const first = await page.evaluate(() => window.__kit.doc.value.id);
      await page.evaluate(() => window.__kit.loadStarter('pad'));
      await page.waitForFunction(
        id => window.__kit.doc.value.id !== id && window.__kit.pod?.status.value.is === 'ready',
        first,
        { timeout: 120_000 },
      );
      await codeTab.click();
      await shell.fill("echo 'second work' > work-note.txt");
      await shell.press('Enter');
      await page.waitForFunction(
        () =>
          window.__kit.doc.value.files['work-note.txt'] &&
          'text' in window.__kit.doc.value.files['work-note.txt']!,
      );
      await page.evaluate(() => {
        window.__kit.undo();
        window.__kit.undo();
      });
      await page.waitForFunction(
        id => window.__kit.doc.value.id === id && window.__kit.pod?.status.value.is === 'ready',
        first,
        { timeout: 120_000 },
      );
      await uiTab.click();
      await page.waitForSelector('[data-code-state=ready]', { timeout: 45_000 });
      await page.waitForFunction(() =>
        Object.values(window.__kit.pod!.parts.value).some(
          report =>
            report.state === 'ready' &&
            (report.props?.color as { label?: string } | undefined)?.label === 'Shade',
        ),
      );
      assert.match(
        (await page.evaluate(() => window.__kit.pod!.readFile('src/parts/wave.ts'))) ?? '',
        /label: 'Shade'/,
      );
      assert.equal(
        await page.evaluate(() => !!window.__kit.doc.value.files['work-note.txt']),
        false,
      );
    } finally {
      await host.close();
    }
  },
);
