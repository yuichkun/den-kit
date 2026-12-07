// The URLs the editor shows a work's assets with, in Chromium: an SVG, even one that
// holds a script, shows as a picture from a data: URL, never from a blob: URL of
// den-kit's own origin; a file den-kit does not show itself is served as plain bytes,
// whatever type the work file gives it; and a font still loads under its path's family.
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Page } from 'playwright';
import { kitRoot, openKit, startHarness, type Harness } from './harness.ts';

const kit = (page: Page, fn: (k: any) => unknown): Promise<any> =>
  page.evaluate(`(${fn.toString()})(window.__kit)`);

let h: Harness;
before(async () => {
  h = await startHarness({ bridge: false });
});
after(async () => {
  await h?.close();
});

describe("the URLs of a work's assets", () => {
  it("shows an opened work's SVG from a data: URL, not den-kit's origin, and its other files as plain bytes", async () => {
    const { page, errors } = await openKit(h);
    const opened = await page.evaluate(async () => {
      const { emptyDocument } = await import('/src/work/schema.ts' as string);
      const { sha256 } = await import('/src/work/files.ts' as string);
      const { writeWorkFile } = await import('/src/work/work-file.ts' as string);
      const text = (s: string) => new TextEncoder().encode(s);
      const files: Record<string, { data: Uint8Array; type: string }> = {
        'assets/logo.svg': {
          data: text(
            '<svg xmlns="http://www.w3.org/2000/svg" width="8" height="8"><script>document.title = "logo"</script><rect width="8" height="8" fill="red"/></svg>',
          ),
          type: 'image/svg+xml',
        },
        'assets/data.bin': {
          data: text('<!doctype html><script>document.title = "data"</script>'),
          type: 'text/html',
        },
      };
      const doc = emptyDocument();
      const contents = new Map<string, Uint8Array>();
      for (const [path, { data, type }] of Object.entries(files)) {
        const hash = await sha256(data);
        contents.set(hash, data);
        doc.files[path] = { hash, bytes: data.length, type };
      }
      const work = await writeWorkFile(doc, async (hash: string) => contents.get(hash) ?? null);
      return (window as any).__kit.importWork(work);
    });
    assert.equal(opened, true);
    await page.click('[data-testid=view-plugin]');
    await page.click('[data-testid=plugin-edit]');
    // The asset panel shows the SVG as a picture, from a data: URL.
    await page.waitForFunction(
      () =>
        (document.querySelector('[data-asset="assets/logo.svg"] img') as HTMLImageElement | null)
          ?.naturalWidth === 8,
      null,
      { timeout: 10000 },
    );
    assert.match(
      (await page.getAttribute('[data-asset="assets/logo.svg"] img', 'src')) ?? '',
      /^data:image\/svg\+xml;base64,/,
    );
    // The file the work calls text/html is served as plain bytes.
    const data = await kit(page, async k => {
      const url = k.assetUrls.value['assets/data.bin'];
      return { url, type: (await fetch(url)).headers.get('content-type') };
    });
    assert.match(data.url, /^blob:/);
    assert.equal(data.type, 'application/octet-stream');
    assert.deepEqual(errors, []);
    await page.close();
  });

  it("loads a font asset under its path's family", async () => {
    const { page, errors } = await openKit(h);
    const font = Array.from(
      readFileSync(
        join(kitRoot, 'node_modules/@fontsource/caveat/files/caveat-latin-400-normal.woff2'),
      ),
    );
    const added = await page.evaluate(
      async font =>
        (
          await (window as any).__kit.addAssetFile(
            new File([new Uint8Array(font)], 'title.woff2', { type: 'font/woff2' }),
          )
        )?.id,
      font,
    );
    assert.equal(added, 'assets/title.woff2');
    await page.waitForFunction(
      async () => {
        const { assetFontFamily } = await import('/src/work/ui.ts' as string);
        return [...document.fonts].some(
          f =>
            f.family.replace(/"/g, '') === assetFontFamily('assets/title.woff2') &&
            f.status === 'loaded',
        );
      },
      null,
      { timeout: 10000 },
    );
    assert.deepEqual(errors, []);
    await page.close();
  });
});
