// The local bridge reconnects through Vite while manual editing remains available.
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { Page } from 'playwright';
import { openKit, startHarness, waitCompiled, type Harness } from './harness.ts';
import { createBridge } from '../../bridge/server.ts';
import { deploymentMeta } from '../../web/deployment.ts';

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
  let h: Harness;
  before(async () => {
    h = await startHarness({ bridge: false });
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
        link: { label: 'Get the app', url: 'https://github.com/yuichkun/den-kit/releases/latest' },
      },
    });
    assert.equal(await page.getByTestId('ai-open').count(), 1);
    assert.equal(await page.getByTestId('ai-input').count(), 0);
    assert.deepEqual(errors, []);
    await page.close();
  });

  it('links to the page its deployment names for the app', async () => {
    const app = 'https://site.test/#download';
    const page = await h.browser.newPage();
    await page.route(h.url, async route => {
      const response = await route.fetch();
      const meta = deploymentMeta({ work: null, account: null, share: null, app, data: null });
      const body = (await response.text()).replace('</head>', meta + '</head>');
      await route.fulfill({ response, body });
    });
    await page.goto(h.url);
    await page.waitForFunction(() => !!(window as any).__kit);
    const { says } = await kit(page, k => k.feature('ai'));
    assert.equal(says.link.url, app);
    await page.close();
  });
});
