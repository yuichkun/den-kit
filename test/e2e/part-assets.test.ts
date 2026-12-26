// A code part fetches a text file and a dropped picture and seeks in a sound
// through kit.asset in the editor. Only the pod is a test stand-in.
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { Frame, Page } from 'playwright';
import { FILES_PATH } from '../../sandbox/policy.ts';
import { toneWav } from '../../src/editor/story-tone.ts';
import { openKit, startHarness, waitCompiled, type Harness } from './harness.ts';

const NOTES = '{"title":"Dawn","steps":[1,2,3]}\n';
const LOGO =
  '<svg xmlns="http://www.w3.org/2000/svg" width="8" height="8"><rect width="8" height="8" fill="teal"/></svg>';
// A code part that fetches what kit.asset gives for each file and shows it.
const READER = `import { part } from '../kit';
export default part({ mount(root, kit) {
  void kit.asset('assets/tone.wav').then(async url => {
    if (!url) return;
    const sound = new Audio(url);
    sound.muted = true;
    await sound.play();
    sound.pause();
    sound.onseeked = () => {
      root.dataset.source = sound.currentSrc;
      root.dataset.time = String(sound.currentTime);
    };
    sound.currentTime = 1.5;
  });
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
  const refresh = async () => {
    const list = await kit.assets.list();
    const images = await kit.assets.list({ type: 'image' });
    const first = list.find(file => file.path === 'assets/notes.json');
    const url = await kit.asset('assets/notes.json');
    const notes = url ? await (await fetch(url)).text() : null;
    const added = await read('assets/none.txt');
    root.dataset.list = JSON.stringify({ first, notes, url, added, paths: list.map(a => a.path), images: images.map(a => a.path) });
  };
  void refresh();
  const stop = kit.assets.onChange(refresh);
  const cancel = kit.assets.onChange(() => { root.dataset.called = 'yes'; });
  cancel();
  void Promise.all(['assets/notes.json', 'assets/logo.svg', 'assets/none.txt', 'src/parts/reader.ts'].map(read)).then(
    all => { root.dataset.read = JSON.stringify(all); },
    error => { root.dataset.read = String(error); },
  );
  return stop;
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
    'fetches text and a picture, seeks in a sound and gets null for missing or private files',
    { timeout: 300000 },
    async () => {
      const { page, errors } = await openKit(h);
      await waitCompiled(page);
      const placed = await page.evaluate(
        async ([reader, notes, logo, wav]) => {
          const k = (window as any).__kit;
          await k.addAssetFile(new File([logo], 'logo.svg', { type: 'image/svg+xml' }));
          await k.addAssetFile(new File([new Uint8Array(wav)], 'tone.wav', { type: 'audio/wav' }));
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
        [READER, NOTES, LOGO, new Uint8Array(toneWav(0.2, 3 * 48000))] as const,
      );
      assert.equal(placed.ok, true, placed.error);
      await page.click('[data-testid=view-ui]');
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
      const listed = async (notes: string | null) => {
        await frame.waitForFunction(
          expected =>
            JSON.parse(document.getElementById('root')?.dataset.list ?? '{}').notes === expected,
          notes,
        );
        return frame.evaluate(() => {
          const { list, called } = document.getElementById('root')!.dataset;
          return { ...JSON.parse(list!), called };
        });
      };
      const initial = await listed(NOTES);
      assert.deepEqual(initial.first, {
        path: 'assets/notes.json',
        name: 'notes.json',
        type: 'other',
        mime: 'application/json',
        bytes: Buffer.byteLength(NOTES),
        duration: null,
        available: true,
      });
      assert.deepEqual(initial.images, ['assets/logo.svg']);
      assert.deepEqual(initial.paths, ['assets/logo.svg', 'assets/notes.json', 'assets/tone.wav']);
      assert.equal(initial.added.url, null);
      const player = frame.locator('#root[data-time]');
      const source = new URL(FILES_PATH + 'assets/tone.wav', frame.url());
      assert.equal(await player.getAttribute('data-source'), source.href);
      assert.equal(await player.getAttribute('data-time'), '1.5');
      const change = async (files: Record<string, string | null>) =>
        assert.equal(
          await page.evaluate(
            files => (window as any).__kit.commit([{ op: 'setProjectFiles', files }]).ok,
            files,
          ),
          true,
        );
      // Same path and byte length, another formerly absent file, and a new
      // source outside assets/. Only the two asset URLs should change.
      await frame.evaluate(() => {
        const revoke = URL.revokeObjectURL;
        URL.revokeObjectURL = url => {
          document.getElementById('root')!.dataset.revoked = url;
          revoke.call(URL, url);
        };
      });
      const dusk = NOTES.replace('Dawn', 'Dusk');
      await change({
        'assets/notes.json': dusk,
        'assets/none.txt': 'hello',
        'src/private.ts': 'export const x = 1;',
      });
      const updated = await listed(dusk);
      assert.equal(updated.called, undefined);
      assert.equal(updated.added.text, 'hello');
      assert.deepEqual(updated.paths, [
        'assets/logo.svg',
        'assets/none.txt',
        'assets/notes.json',
        'assets/tone.wav',
      ]);
      assert.notEqual(updated.url, initial.url);
      assert.equal(await frame.locator('#root').getAttribute('data-revoked'), initial.url);
      await change({ 'assets/notes.json': null, 'assets/sub/notes.json': dusk });
      const moved = await listed(null);
      assert.deepEqual(moved.paths, [
        'assets/logo.svg',
        'assets/none.txt',
        'assets/sub/notes.json',
        'assets/tone.wav',
      ]);
      assert.equal(moved.called, undefined);
      assert.equal(frame.isDetached(), false);
      assert.deepEqual(errors, []);
      await page.close();
    },
  );
});
