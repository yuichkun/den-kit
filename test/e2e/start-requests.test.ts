// Keyboard navigation on the first launch without an AI runtime.
import { it } from 'node:test';
import assert from 'node:assert/strict';
import { instrumentSession } from '../fakes/instrument-session.ts';
import { openKit, startHarness } from './harness.ts';

it('starts on the works and skips the request field when the session has no AI', async t => {
  const h = await startHarness({ bridge: false, localBrowser: true });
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

it('keeps a description while the local connection is being set up and sends it once when ready', async t => {
  const fixture = await instrumentSession();
  await fixture.host.access.remove('ollama');
  const h = await startHarness({ runtime: fixture.host, localBrowser: true });
  t.after(async () => {
    await h.close();
    await fixture.close();
  });
  const { page, errors } = await openKit(h, { startScreen: true, start: false });
  await page.waitForFunction(
    () => (window as any).__kit.bridge.state.value.runtime?.state === 'setup',
  );
  const input = page.getByTestId('start-describe');
  const reason = page.locator('#start-request-reason');
  const snapshot = () => page.evaluate(() => (window as any).__kit.doc.value);
  const before = await snapshot();
  const request = 'a soft electric piano';
  await input.fill(request);
  await input.press('Enter');
  assert.ok(await page.getByTestId('start-screen').isVisible());
  assert.equal(await input.inputValue(), request);
  assert.deepEqual(await snapshot(), before);
  assert.equal(
    await reason.innerText(),
    await page.evaluate(() => (window as any).__kit.llm.reason()),
  );
  await page.locator('[data-card=part]').click();
  assert.equal(await input.inputValue(), request);
  assert.equal(fixture.requests.length, 0);
  await fixture.host.access.turnOn('ollama');
  await reason.waitFor({ state: 'detached' });
  await input.press('Enter');
  await page.getByTestId('start-screen').waitFor({ state: 'detached' });
  await page.waitForFunction(
    () => (window as any).__kit.requests.history.value.at(-1)?.live === false,
  );
  assert.equal((await snapshot()).name, request);
  assert.equal(fixture.requests.length, 1);
  assert.ok(fixture.requests[0]!.endsWith(request));
  assert.deepEqual(errors, []);
});
