// The local bridge reconnects through Vite while manual editing remains available.
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { Page } from 'playwright';
import { openKit, startHarness, waitCompiled, type Harness } from './harness.ts';
import { createBridge } from '../../bridge/server.ts';

const kit = (page: Page, fn: (k: any) => unknown): Promise<any> =>
  page.evaluate(`(${fn.toString()})(window.__kit)`);

async function waitForTab(h: Harness) {
  const deadline = Date.now() + 30000;
  while (!h.bridge?.tabs().length) {
    if (Date.now() > deadline) throw new Error('Page did not connect to the bridge');
    await new Promise(resolve => setTimeout(resolve, 50));
  }
}

describe('the local bridge', () => {
  let h: Harness;
  before(async () => {
    h = await startHarness();
  });
  after(async () => {
    await h?.close();
  });

  it('a bridge restart (new token, same port) reconnects without a reload; editing never stops', async () => {
    const { page, errors } = await openKit(h);
    await page.waitForFunction(() => !!(window as any).__kit);
    await waitForTab(h);
    await waitCompiled(page);
    const port = h.bridge!.port;
    await h.bridge!.close();
    // Editing and compiling are unaffected while the bridge is gone.
    const edit = await kit(page, k =>
      k.commit([{ op: 'setConfig', node: 'osc1', key: 'waveform', value: 'sine' }]),
    );
    assert.equal(edit.ok, true, JSON.stringify(edit));
    assert.equal((await waitCompiled(page)).status, 'ok');
    h.bridge = await createBridge({ port, origins: [new URL(h.url).origin] });
    await waitForTab(h);
    assert.deepEqual(
      errors.filter(e => !/WebSocket|ERR_CONNECTION_REFUSED|502|Failed to load resource/.test(e)),
      [],
    );
    await page.close();
  });
});

describe('without a bridge', () => {
  const app = 'https://site.test/#download';
  let h: Harness;
  before(async () => {
    h = await startHarness({ bridge: false, env: { KIT_APP_PAGE: app } });
  });
  after(async () => {
    await h?.close();
  });

  it('opens the editor without a bridge or AI', async () => {
    const { page, errors } = await openKit(h);
    assert.equal((await waitCompiled(page)).status, 'ok');
    assert.deepEqual(await kit(page, k => k.feature('ai')), {
      is: 'unavailable',
      says: {
        reason: 'Use the den-kit app to make music with AI.',
        link: { label: 'Get the app', url: app },
      },
    });
    assert.equal(await page.getByTestId('ai-open').count(), 1);
    assert.equal(await page.getByTestId('ai-input').count(), 0);
    assert.deepEqual(errors, []);
    await page.close();
  });

  it('links to no app when its deployment names no page for one', async () => {
    delete process.env.KIT_APP_PAGE;
    const { page } = await openKit(h);
    await page.waitForFunction(() => !!(window as any).__kit);
    assert.deepEqual((await kit(page, k => k.feature('ai'))).says, {
      reason: 'Use the den-kit app to make music with AI.',
    });
    await page.close();
  });
});
