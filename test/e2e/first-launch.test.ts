// Drive both entry pages with fresh storage. The packaged check in scripts/check-desktop.ts
// covers which launches the native shell marks as the first one.
import { after, before, it } from 'node:test';
import assert from 'node:assert/strict';
import { nativeAPI } from '../helpers/desktop-shell.ts';
import { startHarness, type Harness } from './harness.ts';

let h: Harness;
before(async () => {
  h = await startHarness();
});
after(async () => {
  await h?.close();
});

for (const mode of ['first', 'Escape', 'Enter', 'click', 'reduced', 'returning', 'web'] as const) {
  it(`opens the start screen without starting audio (${mode})`, async t => {
    const page = await h.browser.newPage({
      reducedMotion: mode === 'reduced' ? 'reduce' : 'no-preference',
    });
    t.after(() => page.close());
    if (mode !== 'web') {
      await page.addInitScript({
        content:
          nativeAPI(h.bridge!.token, { version: '0.1.0', update: { state: 'off' } }) +
          `window.denKitShell.runtime.firstLaunch = ${mode !== 'returning'};`,
      });
    }
    // A splash that has already gone by the time the editor opens still counts.
    await page.addInitScript(() => {
      const observer = new MutationObserver(() => {
        if (document.querySelector('[data-testid=launch-splash]')) {
          performance.mark('saw-splash');
          observer.disconnect();
        }
      });
      observer.observe(document, { childList: true, subtree: true });
    });
    await page.goto(h.url + (mode === 'web' ? '' : 'desktop.html'), { waitUntil: 'commit' });
    const splash = page.getByTestId('launch-splash');
    const start = page.getByTestId('start-screen');
    const skipping = mode === 'Escape' || mode === 'Enter' || mode === 'click';
    if (skipping) {
      await splash.waitFor();
      if (mode === 'click') await page.mouse.click(300, 300);
      else await page.keyboard.press(mode);
      assert.equal(await splash.count(), 0);
    }
    await start.waitFor();
    await splash.waitFor({ state: 'detached', timeout: 3000 });
    assert.equal(
      await page.evaluate(() => performance.getEntriesByName('saw-splash').length),
      mode === 'first' || skipping ? 1 : 0,
    );
    assert.equal(await page.evaluate(() => window.__kit.engineState.value), 'off');
    assert.ok(await start.isVisible());
    if (mode !== 'web')
      assert.ok(
        await page.getByTestId('start-describe').evaluate(el => document.activeElement === el),
      );
    if (mode === 'first') {
      await page.locator('[data-card=empty]').click();
      await start.waitFor({ state: 'detached' });
      await page.getByTestId('sound-view').waitFor();
    }
  });
}
