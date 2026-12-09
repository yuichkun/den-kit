// The first launch with the AI signed out or off, and the same request once sign-in finishes.
import { it } from 'node:test';
import assert from 'node:assert/strict';
import { openKit, startHarness } from './harness.ts';

for (const state of ['login', 'off'] as const) {
  it(`keeps the work and description on the start screen when the AI is ${state}`, async t => {
    const h = await startHarness({ codex: state === 'login' ? { signedIn: false } : false });
    t.after(() => h.close());
    const { page, errors } = await openKit(h, { startScreen: true, start: false });
    await page.waitForFunction(
      s => (window as any).__kit.bridge.status.value?.codex.state === s,
      state,
    );
    const snapshot = () => page.evaluate(() => (window as any).__kit.doc.value);
    const before = await snapshot();
    assert.ok(Object.keys(before.nodes).length > 0);
    const input = page.getByTestId('start-describe');
    const reason = page.locator('#start-request-reason');
    const request = 'a soft electric piano';
    const expectedReason = await page.evaluate(() => (window as any).__kit.llm.reason());
    assert.ok(await reason.isVisible());
    assert.equal(await reason.innerText(), expectedReason);
    await input.fill(request);
    await input.press('Enter');
    assert.ok(await page.getByTestId('start-screen').isVisible());
    assert.equal(await input.inputValue(), request);
    assert.deepEqual(await snapshot(), before);
    assert.equal(await reason.innerText(), expectedReason);

    // A description can also be sent to the inside of a new part.
    await page.locator('[data-card=part]').click();
    assert.ok(await page.getByTestId('start-screen').isVisible());
    assert.deepEqual(await snapshot(), before);
    assert.equal(await input.inputValue(), request);
    assert.equal(await page.evaluate(() => (window as any).__kit.requests.history.value.length), 0);

    if (h.codex) {
      h.codex.signIn();
      await page.waitForFunction(() => (window as any).__kit.llm.ready);
      await reason.waitFor({ state: 'detached' });
      assert.equal(h.codex.sent('turn/start').length, 0);
      await input.press('Enter');
      await page.getByTestId('start-screen').waitFor({ state: 'detached' });
      await page.waitForFunction(() => (window as any).__kit.requests.history.value.length > 0);
      assert.equal((await snapshot()).name, request);
      assert.equal(
        await page.evaluate(() => (window as any).__kit.requests.history.value[0].text),
        request,
      );
      await page.waitForFunction(() => !(window as any).__kit.llm.running);
      assert.equal(h.codex.sent('turn/start').length, 1);
    } else {
      await page.locator('[data-card=pad]').click();
      await page.getByTestId('start-screen').waitFor({ state: 'detached' });
      assert.equal((await snapshot()).name, 'Pad');
    }
    assert.deepEqual(errors, []);
  });
}

it('starts on the works and skips the request field when the session has no AI', async t => {
  const h = await startHarness({ bridge: false });
  t.after(() => h.close());
  const { page, errors } = await openKit(h);
  // A host without an AI interface supplies neither controller when the start screen opens.
  await page.evaluate(() => {
    const session = (window as any).__kit;
    session.requests = null;
    session.llm = null;
  });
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
