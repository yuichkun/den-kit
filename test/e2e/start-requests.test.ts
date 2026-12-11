// Keyboard navigation on the first launch without an AI runtime.
import { it } from 'node:test';
import assert from 'node:assert/strict';
import { openKit, startHarness } from './harness.ts';

it('starts on the works and skips the request field when the session has no AI', async t => {
  const h = await startHarness();
  t.after(() => h.close());
  const { page, errors } = await openKit(h);
  await page.keyboard.press('Control+Alt+KeyN');
  await page.getByTestId('start-screen').waitFor();
  assert.equal(await page.getByTestId('start-describe').count(), 0);
  assert.ok(await page.locator('.work.current').evaluate(el => el === document.activeElement));
  await page.keyboard.press('Shift+Tab');
  assert.ok(await page.locator('.sounds.current').isVisible());
  await page.keyboard.press('Tab');
  await page.keyboard.press('ArrowUp');
  await page.keyboard.press('ArrowRight');
  assert.ok(await page.locator('.work.current').evaluate(el => el === document.activeElement));
  const name = await page.locator('.work.current .title').innerText();
  await page.keyboard.press('Enter');
  await page.getByTestId('start-screen').waitFor({ state: 'detached' });
  assert.equal(await page.evaluate(() => (window as any).__kit.doc.value.name), name);
  assert.deepEqual(errors, []);
});
