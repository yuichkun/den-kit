// Check Chromium's interpretation of the header on its own. With CSP in the
// fixture, a refused fetch would also pass this check if the browser ignored it.
import assert from 'node:assert/strict';
import { it } from 'node:test';
import { chromium } from 'playwright';
import { sandboxHeaders, workHeaders } from '../../sandbox/policy.ts';
import { chromiumPath } from './harness.ts';

it('limits connections to the part itself and the exact origins granted to the work', async t => {
  const browser = await chromium.launch({ executablePath: chromiumPath() });
  t.after(() => browser.close());
  const editor = 'https://editor.test';
  const part = 'https://part.test';
  const api = 'https://api.test:8443';
  for (const [headers, granted] of [
    [sandboxHeaders(['https://player.test', 'https://link.test']), false],
    [workHeaders([], editor, 'blob:'), false],
    [workHeaders(['wss://api.test:8443'], editor, 'blob:'), true],
    [workHeaders([api], editor, 'blob:', true), true],
  ] as const) {
    const page = await browser.newPage({ offline: true });
    await page.route('**/*', route => {
      if (route.request().isNavigationRequest())
        return route.fulfill({
          headers: { 'connection-allowlist': headers['connection-allowlist'] },
          contentType: 'text/html',
          body: '<!doctype html><title>Part</title>',
        });
      return route.fulfill({ headers: { 'access-control-allow-origin': '*' }, body: 'ok' });
    });
    await page.goto(part);
    const results = await page.evaluate(
      urls =>
        Promise.all(
          urls.map(url =>
            fetch(url).then(
              r => r.ok,
              () => false,
            ),
          ),
        ),
      [part + '/asset', api + '/data', 'https://api.test:7443/data', 'https://other.test/data'],
    );
    assert.deepEqual(results, [true, granted, false, false]);
    await page.close();
  }
});
