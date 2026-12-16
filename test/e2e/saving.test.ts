// What the development host's storage keeps across a reload: works with more text than
// localStorage holds, a change saved as the page goes away while a large save is on its way,
// and records an earlier den-kit kept in localStorage.
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { Page } from 'playwright';
import {
  openKit,
  reloadKit,
  savedRecord,
  startHarness,
  waitCompiled,
  type Harness,
} from './harness.ts';

let h: Harness;
before(async () => {
  h = await startHarness({ bridge: false });
});
after(async () => {
  await h?.close();
});

const kit = (page: Page, fn: (k: any) => unknown): Promise<any> =>
  page.evaluate(`(${fn.toString()})(window.__kit)`);
const WORK = 'den-kit:editor:work';

describe("the development host's storage", () => {
  it('keeps a work whose text files hold more than localStorage does, and its changes after them, across a reload', async () => {
    const { page } = await openKit(h);
    await waitCompiled(page);
    // Eight text files of about 0.9 MB each: 7 MB, past the 5 MB localStorage holds.
    for (let i = 0; i < 8; i++)
      await page.evaluate(i => {
        const text = `export const data${i} = "${String(i).repeat(900_000)}";\n`;
        (window as any).__kit.commit([
          { op: 'setProjectFiles', files: { [`src/data${i}.ts`]: text } },
        ]);
      }, i);
    await kit(page, k => k.commit([{ op: 'setName', name: 'After big text' }]));
    await kit(page, k => k.saveNow());
    const record = await savedRecord(page, WORK, 'After big text');
    assert.ok(record.length > 7_000_000, `the record holds the files (${record.length} chars)`);
    assert.deepEqual(
      await kit(page, k => k.toasts.value.map((t: { text: string }) => t.text)),
      [],
      'nothing says the work was not saved',
    );
    await page.evaluate(() => sessionStorage.setItem('kit-e2e-keep', '1'));
    await reloadKit(page);
    await page.waitForFunction(
      () => (window as any).__kit?.doc.value.name === 'After big text',
      null,
      {
        timeout: 60000,
      },
    );
    assert.deepEqual(
      await kit(page, k =>
        Object.keys(k.doc.value.files)
          .filter((p: string) => p.startsWith('src/data'))
          .sort(),
      ),
      Array.from({ length: 8 }, (_, i) => `src/data${i}.ts`),
    );
    await page.close();
  });

  it('keeps a change made just before a reload, saved as the page goes away', async () => {
    const { page } = await openKit(h);
    await waitCompiled(page);
    await page.evaluate(() => sessionStorage.setItem('kit-e2e-keep', '1'));
    // Reloaded before the autosave after the change: the page saves it as it goes (pagehide).
    await kit(page, k => k.commit([{ op: 'setName', name: 'Just before reload' }]));
    await reloadKit(page);
    await page.waitForFunction(
      () => (window as any).__kit?.doc.value.name === 'Just before reload',
      null,
      { timeout: 60000 },
    );
    await page.close();
  });

  it('keeps a change saved as the page goes away while a large save before it is still on its way', async () => {
    const { page } = await openKit(h);
    await waitCompiled(page);
    // Forty text files of about 1 MB: saving the record takes a while.
    await page.evaluate(() => {
      const files: Record<string, string> = {};
      for (let i = 0; i < 40; i++)
        files[`src/large${i}.ts`] =
          `export const large${i} = "${String(i % 10).repeat(1_000_000)}";\n`;
      (window as any).__kit.commit([{ op: 'setProjectFiles', files }]);
    });
    await page.evaluate(() => sessionStorage.setItem('kit-e2e-keep', '1'));
    // The large record goes on its way; the change after it, which takes the large files out again, is
    // saved as the page goes away. A browser does not always finish a save of tens of megabytes as a page
    // goes away (docs/usage.md), so what is saved then is small.
    await kit(page, k => {
      k.saveNow();
      const files: Record<string, null> = {};
      for (let i = 0; i < 40; i++) files[`src/large${i}.ts`] = null;
      k.commit([
        { op: 'setProjectFiles', files },
        { op: 'setName', name: 'After the large save' },
      ]);
    });
    await reloadKit(page);
    await page.waitForFunction(
      () => (window as any).__kit?.doc.value.name === 'After the large save',
      null,
      { timeout: 120000 },
    );
    assert.equal(await kit(page, k => 'src/large0.ts' in k.doc.value.files), false);
    await page.close();
  });

  it('moves a record an earlier den-kit kept in localStorage, and keeps it across a reload', async () => {
    // A record as an earlier den-kit kept it: in localStorage.
    const { page: first } = await openKit(h);
    await waitCompiled(first);
    await kit(first, k => k.commit([{ op: 'setName', name: 'From localStorage' }]));
    await kit(first, k => k.saveNow());
    const record = await savedRecord(first, WORK, 'From localStorage');
    await first.close();
    const { page } = await openKit(h, {
      initScript: `if (!sessionStorage.getItem('seeded')) {
        sessionStorage.setItem('seeded', '1');
        localStorage.setItem(${JSON.stringify(WORK)}, ${JSON.stringify(record)});
      }`,
    });
    await waitCompiled(page);
    assert.equal(await kit(page, k => k.doc.value.name), 'From localStorage');
    // Moved: the host keeps it, and localStorage no longer does.
    await savedRecord(page, WORK, 'From localStorage');
    await page.waitForFunction(key => localStorage.getItem(key) === null, WORK);
    await page.evaluate(() => sessionStorage.setItem('kit-e2e-keep', '1'));
    await reloadKit(page);
    await page.waitForFunction(
      () => (window as any).__kit?.doc.value.name === 'From localStorage',
      null,
      {
        timeout: 60000,
      },
    );
    await page.close();
  });
});
