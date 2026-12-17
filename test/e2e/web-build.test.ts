// Run the built browser editor in a fresh profile, without the development server.
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { it } from 'node:test';
import { chromium } from 'playwright';
import { build, preview } from 'vite';
import { buildCommit } from '../../scripts/build-commit.ts';
import { chromiumPath, kitRoot } from './harness.ts';

it('includes the version in the built index.html and shows it in Settings', async t => {
  const outDir = mkdtempSync(join(tmpdir(), 'den-kit-web-'));
  t.after(() => rmSync(outDir, { recursive: true, force: true }));
  const config = { mode: 'web', build: { outDir }, logLevel: 'error' } as const;
  await build(config);
  const server = await preview({ ...config, preview: { host: '127.0.0.1', port: 0 } });
  t.after(() => server.close());
  const browser = await chromium.launch({ executablePath: chromiumPath() });
  t.after(() => browser.close());
  const page = await browser.newPage();
  const { version } = JSON.parse(readFileSync(join(kitRoot, 'package.json'), 'utf8'));
  const commit = buildCommit(kitRoot);
  const metadata = await page.evaluate(
    html => {
      const doc = new DOMParser().parseFromString(html, 'text/html');
      const tags = doc.head.querySelectorAll<HTMLMetaElement>('meta[name="den-kit-version"]');
      return Array.from(tags, tag => ({
        version: tag.content,
        commit: tag.dataset.commit || null,
      }));
    },
    readFileSync(join(outDir, 'index.html'), 'utf8'),
  );
  assert.deepEqual(metadata, [{ version, commit }]);

  await page.goto(server.resolvedUrls!.local[0]!);
  await page.locator('[data-card=empty]').click();
  await page.getByTestId('desktop-settings-open').click();
  const label = page.getByTestId('app-version');
  await label.waitFor();
  const suffix = commit ? ` (${commit.slice(0, 8)})` : '';
  assert.equal(await label.innerText(), `den-kit ${version}${suffix}`);
  assert.equal(await label.getAttribute('title'), commit);
});
