// A code part reads the work's files under assets/ with kit.asset, in the editor:
// a text file (kept in the work as text, such as one a command in the workspace
// wrote) and a stored asset (a dropped picture) both come back as URLs the part can
// fetch. The pod is the test stand-in; the part's frame and the message protocol are
// the real ones.
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { Frame, Page } from 'playwright';
import { openKit, startHarness, waitCompiled, type Harness } from './harness.ts';

const NOTES = '{"title":"Dawn","steps":[1,2,3]}\n';
const LOGO =
  '<svg xmlns="http://www.w3.org/2000/svg" width="8" height="8"><rect width="8" height="8" fill="teal"/></svg>';
// A code part that fetches what kit.asset gives for each file and shows it.
const READER = `import { part } from '../kit';
export default part({ mount(root, kit) {
  const read = async (path: string) => {
    const url = await kit.asset(path);
    if (!url) return { url: null };
    try {
      const r = await fetch(url);
      return { url: true, type: r.headers.get('content-type'), text: await r.text() };
    } catch (error) {
      return { url: true, error: String(error) };
    }
  };
  void Promise.all(['assets/notes.json', 'assets/logo.svg', 'assets/none.txt', 'src/parts/reader.ts'].map(read)).then(
    all => { root.dataset.read = JSON.stringify(all); },
    error => { root.dataset.read = String(error); },
  );
} });
`;

async function partFrame(page: Page, part: string, timeout = 60000): Promise<Frame> {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    const f = page.frames().find(fr => fr.url().includes(`part=${part}`));
    if (f) return f;
    await page.waitForTimeout(200);
  }
  throw new Error(`No frame for part ${part}`);
}

let h: Harness;
before(async () => {
  h = await startHarness({ pod: true });
});
after(async () => {
  await h?.close();
});

describe("a code part reads the work's assets", () => {
  it(
    'gets a URL for a text file under assets/ and for a stored asset, and null for anything else',
    { timeout: 300000 },
    async () => {
      const { page, errors } = await openKit(h);
      await waitCompiled(page);
      const placed = await page.evaluate(
        async ([reader, notes, logo]) => {
          const k = (window as any).__kit;
          await k.addAssetFile(new File([logo], 'logo.svg', { type: 'image/svg+xml' }));
          const files = Object.fromEntries(
            [...k.pod.wanted()].filter(
              ([p]: [string]) => !p.startsWith('src/kit/behaviors/') && p !== 'src/kit/controls.ts',
            ),
          );
          const result = k.commit([
            {
              op: 'setProjectFiles',
              files: { ...files, 'src/parts/reader.ts': reader, 'assets/notes.json': notes },
            },
            {
              op: 'addElement',
              element: {
                id: 'reader1',
                kind: 'code',
                part: 'reader',
                rect: { x: 20, y: 20, w: 120, h: 80 },
                props: {},
              },
            },
          ]);
          return { ok: result.ok, error: result.error?.message };
        },
        [READER, NOTES, LOGO] as const,
      );
      assert.equal(placed.ok, true, placed.error);
      await page.click('[data-testid=view-plugin]');
      await page.waitForSelector('[data-element=reader1] [data-code-state=ready]', {
        timeout: 120000,
      });
      const frame = await partFrame(page, 'reader');
      await frame.waitForFunction(() => !!document.getElementById('root')?.dataset.read, null, {
        timeout: 20000,
      });
      const read = JSON.parse(
        await frame.evaluate(() => document.getElementById('root')!.dataset.read!),
      );
      assert.deepEqual(read, [
        { url: true, type: 'application/json;charset=utf-8', text: NOTES },
        { url: true, type: 'image/svg+xml', text: LOGO },
        { url: null },
        { url: null },
      ]);
      assert.deepEqual(errors, []);
      await page.close();
    },
  );
});
