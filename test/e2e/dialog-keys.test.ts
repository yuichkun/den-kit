// Settings and New hold the editor keys but still let the person stop sound. In Settings the
// editor's shortcuts behind it (P for the pen, Enter into a part or to the AI
// prompt, ⌘K) do nothing, and Esc only closes it, with the pen in hand and
// while an AI request runs, which keeps running.
import { instrumentSession } from '../fakes/instrument-session.ts';
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { Page } from 'playwright';
import { openKit, outputPeak, startHarness, waitCompiled, type Harness } from './harness.ts';

const kit = (page: Page, fn: (k: any) => unknown): Promise<any> =>
  page.evaluate(`(${fn.toString()})(window.__kit)`);
const DIALOG = '[role=dialog][aria-modal=true]';

let h: Harness;
let fixture: Awaited<ReturnType<typeof instrumentSession>>;
before(async () => {
  fixture = await instrumentSession();
  h = await startHarness({ runtime: fixture.host, localBrowser: true });
});
after(async () => {
  await h?.close();
  await fixture?.close();
});

/** Opens Settings as ⌘, does; it takes the focus. */
async function openSettings(page: Page) {
  await page.evaluate(() => window.dispatchEvent(new Event('den-kit:open-settings')));
  await page.waitForSelector(DIALOG);
  await page.waitForFunction(() => document.activeElement?.matches('[role=dialog]'));
}
const editor = (page: Page) =>
  kit(page, k => ({
    inking: k.inking.value,
    path: k.partPath.value.join('/'),
    inDialog: !!document.activeElement?.closest('[role=dialog]'),
  }));
const dialogOpen = (page: Page) => page.evaluate(d => !!document.querySelector(d), DIALOG);

it('stops Rain Field in Settings and New without closing them or losing text', async () => {
  const { page, errors } = await openKit(h);
  await waitCompiled(page);
  await page.keyboard.press('Control+Alt+KeyN');
  await page.locator('[data-work=rain]').click();
  await page.getByTestId('start-screen').waitFor({ state: 'detached' });
  assert.equal((await waitCompiled(page)).status, 'ok');
  await page.waitForFunction(() => {
    const k = (window as any).__kit;
    return k.engine.currentHash === k.generated.value.hash;
  });
  const revision = await kit(page, k => k.doc.value.revision);
  async function stop(chord: string) {
    assert.ok((await outputPeak(page, 600)) > 0.01);
    await page.keyboard.press(chord);
    assert.equal(await kit(page, k => k.soundStopped.value), true);
    await page.waitForTimeout(150);
    const peak = await outputPeak(page);
    assert.ok(peak >= 0 && peak < 0.001);
    assert.equal(await kit(page, k => k.doc.value.revision), revision);
  }
  await openSettings(page);
  await page.getByTestId('settings-look').click();
  await page.getByTestId('settings-theme').locator('[aria-checked=true]').focus();
  await stop('Meta+Period');
  assert.equal((await editor(page)).inDialog, true);
  await page.keyboard.press('Escape');
  assert.equal(await dialogOpen(page), false);
  await page.keyboard.press('a');
  await page.keyboard.press('Control+Alt+KeyN');
  const prompt = page.getByTestId('start-describe');
  await prompt.fill('keep this draft');
  await stop('Control+Period');
  assert.equal(await prompt.inputValue(), 'keep this draft');
  assert.ok(await prompt.evaluate(el => el === document.activeElement));
  await page.keyboard.press('Escape');
  await page.getByTestId('start-screen').waitFor({ state: 'detached' });
  await page.keyboard.press('a');
  await stop('Control+Period');
  assert.deepEqual(errors, []);
  await page.close();
});

describe('keys while Settings is open', () => {
  it('the editor behind it takes none of them, and Esc closes it at once', async () => {
    const { page, errors } = await openKit(h);
    await waitCompiled(page);
    await kit(page, k => {
      const r = k.commit([{ op: 'makePart', ids: ['filter1'], name: 'Pair' }]);
      if (!r.ok) throw r.error;
      k.select([Object.values<any>(k.doc.value.nodes).find(n => n.type === 'kit.part').id]);
    });
    await openSettings(page);
    for (const key of ['p', 'Enter', 'ControlOrMeta+k']) await page.keyboard.press(key);
    assert.deepEqual(await editor(page), { inking: null, path: '', inDialog: true });
    assert.ok(await dialogOpen(page));
    await page.keyboard.press('Escape');
    assert.equal(await dialogOpen(page), false);
    assert.deepEqual((await editor(page)).path, '');

    // With the pen in hand, one Esc closes Settings; the pen stays in hand.
    await page.keyboard.press('p');
    assert.equal((await editor(page)).inking, 'pen');
    await openSettings(page);
    await page.keyboard.press('Escape');
    assert.equal(await dialogOpen(page), false);
    assert.equal((await editor(page)).inking, 'pen');
    assert.deepEqual(errors, []);
    await page.close();
  });

  it('Esc closes it while an AI request runs, and the request keeps running', async () => {
    const { page, errors } = await openKit(h);
    await waitCompiled(page);
    await page.waitForFunction(
      () => {
        const state = (window as any).__kit.bridge.state.value;
        return state.connection === 'online' && state.runtime.state === 'ok';
      },
      null,
      {
        timeout: 30000,
      },
    );
    await page.keyboard.press('ControlOrMeta+k');
    await page.keyboard.type('slow down please');
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => (window as any).__kit.llm.busy.value, null, {
      timeout: 20000,
    });
    await openSettings(page);
    await page.keyboard.press('Escape');
    assert.equal(await dialogOpen(page), false);
    await page.waitForTimeout(500);
    assert.equal(await kit(page, k => k.llm.busy.value), true);
    assert.notEqual(await kit(page, k => k.requests.history.value.at(-1).status), 'stopped');
    // Esc outside Settings still stops it.
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !(window as any).__kit.llm.busy.value, null, {
      timeout: 30000,
    });
    assert.deepEqual(errors, []);
    await page.close();
  });
});
