// A sketch belongs to one patch. Adding its picture's file and laying it
// under are one undo step, and undoing that step brings back the marks the
// picture was drawn from (redoing rubs them out again).
import { afterEach, describe, expect, it, vi } from 'vite-plus/test';
import { KitSession } from '../../../src/editor/session.ts';

afterEach(() => vi.unstubAllGlobals());

const session = () =>
  new KitSession({
    storage: null,
    createWorker: () =>
      ({
        postMessage() {},
        terminate() {},
        onmessage: null,
        onerror: null,
        onmessageerror: null,
      }) as never,
    engine: { setParam() {}, setAssets() {}, unload() {}, running: false } as never,
  });

/** A 1×1 PNG. */
const png = () =>
  new Blob(
    [
      Buffer.from(
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
        'base64',
      ),
    ],
    { type: 'image/png' },
  );

it('keeps notes through edits but leaves them behind when undo or redo switches patches', () => {
  const k = session();
  k.restore('bass');
  k.loadStarter('percussion');
  const note = {
    kind: 'note' as const,
    text: 'This sound',
    color: '#ffff00',
    rect: { x: 20, y: 20, w: 100, h: 50 },
  };
  const mark = k.addMark('plugin', note);
  k.commit([{ op: 'setName', name: 'Drums' }]);
  k.undo();
  expect(k.unsentMarks('plugin')).toEqual([mark]);
  k.undo();
  expect(k.doc.value.name).toBe('Bass');
  expect(k.unsentMarks('plugin')).toEqual([]);
  k.addMark('patch', note);
  k.redo();
  expect(k.doc.value.name).toBe('Percussion');
  expect(k.unsentMarks('patch')).toEqual([]);
  expect(k.unsentMarks('plugin')).toEqual([]);
});

describe('the sketch laid under the plugin', () => {
  it('is one undo step with its file; undoing it brings the marks back, redoing rubs them out again', async () => {
    const k = session();
    const before = { files: Object.keys(k.doc.value.files), steps: k.history.size };
    const mark = k.addMark('plugin', {
      kind: 'rect',
      color: '#ff4d6d',
      rect: { x: 0, y: 0, w: 50, h: 50 },
    });
    // Node reads no pictures: the page's reading, stubbed.
    vi.stubGlobal('createImageBitmap', async () => ({ width: 1, height: 1, close() {} }));
    expect(await k.laySketchUnder(png())).toBe(true);
    const asset = k.doc.value.ui.underlay!.asset;
    expect([k.history.size, k.doc.value.files[asset] !== undefined, k.sketch.value.plugin]).toEqual(
      [before.steps + 1, true, []],
    );
    k.undo();
    expect([k.doc.value.ui.underlay, Object.keys(k.doc.value.files)]).toEqual([
      undefined,
      before.files,
    ]);
    expect(k.sketch.value.plugin).toEqual([mark]);
    k.redo();
    expect([k.doc.value.ui.underlay?.asset, k.sketch.value.plugin]).toEqual([asset, []]);
  });
  it('keeps the marks with its own step when another edit lands while the file is still being kept', async () => {
    const k = session();
    k.addMark('plugin', { kind: 'rect', color: '#ff4d6d', rect: { x: 0, y: 0, w: 50, h: 50 } });
    vi.stubGlobal('createImageBitmap', async () => ({ width: 1, height: 1, close() {} }));
    // A request's edit, the moment the sketch is laid under.
    k.onTransaction(tx => {
      if (tx.label === 'Sketch under the plugin') k.commit([{ op: 'setName', name: 'Later' }]);
    });
    expect(await k.laySketchUnder(png())).toBe(true);
    k.undo(); // the other edit: the marks stay rubbed out
    expect([k.doc.value.name, k.sketch.value.plugin.length]).toEqual(['Untitled', 0]);
    k.undo();
    expect([k.doc.value.ui.underlay, k.sketch.value.plugin.length]).toEqual([undefined, 1]);
  });
  it('gives a mark brought back the next number when one drawn since took its number', async () => {
    const k = session();
    const rect = (x: number) => ({
      kind: 'rect' as const,
      color: '#ff4d6d',
      rect: { x, y: 0, w: 50, h: 50 },
    });
    k.addMark('plugin', rect(0));
    vi.stubGlobal('createImageBitmap', async () => ({ width: 1, height: 1, close() {} }));
    expect(await k.laySketchUnder(png())).toBe(true);
    k.addMark('plugin', rect(1));
    k.undo();
    expect(k.sketch.value.plugin.map(m => [m.rect!.x, m.n])).toEqual([
      [1, 1],
      [0, 2],
    ]);
  });
});
