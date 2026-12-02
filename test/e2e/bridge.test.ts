// The AI bridge in a real browser: the page connects to the bridge through the
// Vite proxy, shows the AI status, survives the bridge going away and coming
// back, and the editor keeps working when there is no bridge at all.
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { Page } from 'playwright';
import { openKit, startHarness, waitCompiled, type Harness } from './harness.ts';
import { createBridge } from '../../bridge/server.ts';

type K = { __kit: any };
const kit = (page: Page, fn: (k: any) => unknown): Promise<any> =>
  page.evaluate(`(${fn.toString()})(window.__kit)`);
const bridgeState = (page: Page) => kit(page, k => k.bridge.state.value);
const waitBridge = (page: Page, state: string, timeout = 15000) =>
  page.waitForFunction(s => (window as unknown as K).__kit.bridge.state.value === s, state, {
    timeout,
  });

describe('AI bridge in the browser', () => {
  let h: Harness;
  before(async () => {
    h = await startHarness({ codex: true });
  });
  after(async () => {
    await h?.close();
  });

  it('connects through the dev server, shows AI ready, and sends even a short edit to Codex', async () => {
    const { page, errors } = await openKit(h);
    await waitBridge(page, 'online');
    await page.waitForFunction(() => (window as unknown as K).__kit.bridge.codexReady);
    assert.match((await page.textContent('[data-testid=ai-status-codex]')) ?? '', /● AI$/);
    assert.equal(await page.locator('[data-testid=ai-status-jev]').count(), 0);
    const sent = h.codex!.sent('turn/start').length;
    await page.fill('[data-testid=ai-input]', 'brighter');
    await page.press('[data-testid=ai-input]', 'Enter');
    await page.waitForFunction(
      () => (window as unknown as K).__kit.requests.history.value.at(-1)?.status === 'applied',
    );
    assert.equal(h.codex!.sent('turn/start').length, sent + 1);
    assert.equal(await kit(page, k => k.requests.history.value.at(-1).route), 'llm');
    assert.equal(await kit(page, k => k.doc.value.nodes.cut1.values.hz), 2400);
    assert.deepEqual(errors, []);
    await page.close();
  });

  it('Settings chooses the model, effort and speed through the bridge, and the next request uses them', async () => {
    const { page, errors } = await openKit(h);
    await page.waitForFunction(() => (window as unknown as K).__kit.bridge.codexReady);
    await page.click('[data-testid=desktop-settings-open]');
    const dialog = page.locator('[data-testid=desktop-settings]');
    await page.locator('[data-testid=desktop-model] option[value="gpt-6.1-sol"]').waitFor({
      state: 'attached',
    });
    // Signing in stays outside den-kit here; what the host says about a choice is shown.
    assert.equal(await page.locator('[data-testid=desktop-account]').count(), 0);
    assert.match(
      await page.locator('[data-testid=settings-note]').innerText(),
      /lasts until the test ends/,
    );
    await page.selectOption('[data-testid=desktop-model]', 'gpt-6.1-sol');
    await page.selectOption('[data-testid=desktop-effort]', 'medium');
    await page.selectOption('[data-testid=desktop-speed]', 'priority');
    await page.click('[data-testid=desktop-settings-save]');
    await dialog.getByText('Saved. Your next AI request will use these settings.').waitFor();
    assert.deepEqual(h.codex!.client.settings, {
      model: 'gpt-6.1-sol',
      effort: 'medium',
      speed: 'priority',
    });
    await page.keyboard.press('Escape');
    // Codex starts again with the new settings before the next request.
    await page.waitForFunction(() => (window as unknown as K).__kit.bridge.codexReady);
    const sent = h.codex!.sent('turn/start').length;
    await page.fill('[data-testid=ai-input]', 'brighter');
    await page.press('[data-testid=ai-input]', 'Enter');
    await page.waitForFunction(
      () => (window as unknown as K).__kit.requests.history.value.at(-1)?.status === 'applied',
    );
    assert.equal(h.codex!.sent('turn/start').length, sent + 1);
    const params = h.codex!.sent('turn/start').at(-1)!.params as Record<string, unknown>;
    assert.deepEqual(
      { effort: params.effort, serviceTier: params.serviceTier },
      { effort: 'medium', serviceTier: 'priority' },
    );
    assert.deepEqual(errors, []);
    await page.close();
  });

  it('a bridge restart (new token, same port) reconnects without a reload; editing never stops', async () => {
    const { page, errors } = await openKit(h);
    await waitBridge(page, 'online');
    await waitCompiled(page);
    const port = h.bridge!.port;
    await h.bridge!.close();
    await waitBridge(page, 'offline');
    await page.waitForFunction(() =>
      /AI offline/.test(document.querySelector('[data-testid=ai-status]')?.textContent ?? ''),
    );
    // Editing and compiling are unaffected while the bridge is gone.
    const edit = await kit(page, k =>
      k.commit([{ op: 'setConfig', node: 'osc1', key: 'waveform', value: 'sine' }]),
    );
    assert.equal(edit.ok, true, JSON.stringify(edit));
    assert.equal((await waitCompiled(page)).status, 'ok');
    const before = await kit(page, k => JSON.stringify(k.doc.value));
    const offline = await kit(page, k => k.requests.run('brighter'));
    assert.equal(offline.status, 'failed');
    assert.equal(offline.route, 'llm');
    assert.equal(await kit(page, k => JSON.stringify(k.doc.value)), before);
    h.bridge = await createBridge({ port, origins: [new URL(h.url).origin] });
    await waitBridge(page, 'online', 30000);
    assert.notEqual(await kit(page, k => (k.bridge as any).token), process.env.KIT_BRIDGE_TOKEN);
    assert.deepEqual(
      errors.filter(e => !/WebSocket|ERR_CONNECTION_REFUSED|502|Failed to load resource/.test(e)),
      [],
    );
    await page.close();
  });
});

describe('without a bridge', () => {
  let h: Harness;
  before(async () => {
    h = await startHarness({ bridge: false });
  });
  after(async () => {
    await h?.close();
  });

  it('the editor works without the AI and says AI offline', async () => {
    const { page, errors } = await openKit(h);
    assert.equal((await waitCompiled(page)).status, 'ok');
    assert.equal(await bridgeState(page), 'disabled');
    assert.match((await page.textContent('[data-testid=ai-status]')) ?? '', /AI offline/);
    assert.match(await kit(page, k => k.bridge.detail.value), /dev/);
    assert.deepEqual(errors, []);
    await page.close();
  });
});
