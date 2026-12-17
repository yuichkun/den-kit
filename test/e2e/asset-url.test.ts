// Asset imports are explicit. Use a public-looking address intercepted inside Chromium.
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { openKit, startHarness, waitCompiled, type Harness } from './harness.ts';

const files = 'https://assets.example/';
const image = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAEUlEQVR42mP4z8DwH4QZYAwAR8oH+Rq28akAAAAASUVORK5CYII=',
  'base64',
);
const png = {
  contentType: 'image/png',
  headers: { 'access-control-allow-origin': '*' },
  body: image,
};

let h: Harness;
before(async () => {
  h = await startHarness({ bridge: false });
});
after(async () => {
  await h?.close();
});

async function openAssets() {
  const { page, errors } = await openKit(h);
  await waitCompiled(page);
  await page.getByTestId('view-ui').click();
  await page.getByTestId('plugin-edit').click();
  await page.getByTestId('assets-tab').click();
  const panel = page.getByTestId('asset-panel');
  const address = panel.getByRole('textbox', { name: 'Asset URL' });
  assert.equal(await address.isVisible(), false);
  await panel.getByRole('button', { name: 'From URL' }).click();
  const submit = panel.getByRole('button', { name: 'Import URL' });
  return { page, errors, panel, address, submit };
}

describe('importing an asset from a URL', () => {
  it('keeps the file in one undo step without saving a signed address', async () => {
    const { page, errors, panel, address, submit } = await openAssets();
    try {
      const requests: string[] = [];
      await page.route(files + '**', async route => {
        requests.push(route.request().url());
        await route.fulfill(png);
      });
      const url = files + 'panel.png?token=private-download';
      await address.fill(url);
      assert.deepEqual(requests, []);
      await submit.click();
      const thumb = panel.locator('[data-asset="assets/panel.png"] img');
      await thumb.waitFor();
      assert.deepEqual(requests, [url]);
      assert.equal(await address.inputValue(), '');
      await panel.getByText('Source and licence', { exact: true }).click();
      assert.equal(await panel.getByLabel('Link', { exact: true }).inputValue(), '');
      assert.doesNotMatch(
        await page.evaluate(() => JSON.stringify(window.__kit.doc.value)),
        /private-download/,
      );
      await page.keyboard.press('Control+z');
      await thumb.waitFor({ state: 'detached' });
      assert.deepEqual(errors, []);
    } finally {
      await page.close();
    }
  });

  it('offers a local file fallback when the site does not allow the download', async () => {
    const { page, panel, address } = await openAssets();
    try {
      await page.route(files + '**', route =>
        route.fulfill({
          ...png,
          headers: { 'access-control-allow-origin': 'https://other.example' },
        }),
      );
      await address.fill(files + 'blocked.png');
      await address.press('Enter');
      await page.getByTestId('toast').filter({ hasText: 'drop the file here' }).waitFor();
      assert.equal(await panel.locator('[data-asset]').count(), 0);
    } finally {
      await page.close();
    }
  });

  it('discards an import that finishes after a new work opens', async () => {
    const { page, errors, panel, address, submit } = await openAssets();
    let release!: () => void;
    const held = new Promise<void>(resolve => {
      release = resolve;
    });
    try {
      const url = files + 'late.png';
      await page.route(url, async route => {
        await held;
        await route.fulfill(png);
      });
      const requested = page.waitForRequest(url);
      await address.fill(url);
      await submit.click();
      await requested;
      await page.evaluate(() => window.__kit.loadStarter('pad'));
      release();
      const fromUrl = panel.getByRole('button', { name: 'From URL' });
      assert.equal(await fromUrl.getAttribute('aria-expanded'), 'false');
      await fromUrl.click();
      await submit.waitFor();
      assert.equal(await address.inputValue(), '');
      assert.equal(await panel.locator('[data-asset]').count(), 0);
      assert.deepEqual(errors, []);
    } finally {
      release();
      await page.close();
    }
  });
});
