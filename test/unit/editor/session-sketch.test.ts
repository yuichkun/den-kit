// Sketch marks belong to the open patch and have their own undo history.
import { afterEach, expect, it, vi } from 'vite-plus/test';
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

it('keeps plugin marks independent of undoing or redoing a background picture and its file', async () => {
  const k = session();
  const before = { files: Object.keys(k.doc.value.files), steps: k.history.size };
  const mark = k.addMark('plugin', {
    kind: 'rect',
    color: '#ff4d6d',
    rect: { x: 0, y: 0, w: 50, h: 50 },
  });
  vi.stubGlobal('createImageBitmap', async () => ({ width: 1, height: 1, close() {} }));
  const asset = await k.addAssetFile(new File([png()], 'background.png', { type: 'image/png' }), {
    label: 'Background',
    intents: a => [
      { op: 'setLook', look: { background: [{ kind: 'image', asset: a.id, fit: 'cover' }] } },
    ],
  });
  expect(asset).not.toBeNull();
  const background = [{ kind: 'image', asset: asset!.id, fit: 'cover' }];
  expect(k.history.size).toBe(before.steps + 1);
  expect(k.doc.value.ui.look.background).toEqual(background);
  expect(k.doc.value.files[asset!.id]).toBeDefined();
  expect(k.unsentMarks('plugin')).toEqual([mark]);

  k.undo();
  expect(k.doc.value.ui.look.background).toBeUndefined();
  expect(Object.keys(k.doc.value.files)).toEqual(before.files);
  expect(k.unsentMarks('plugin')).toEqual([mark]);
  expect(k.undoMark('plugin')).toBe(true);
  expect(k.unsentMarks('plugin')).toEqual([]);

  k.redo();
  expect(k.doc.value.ui.look.background).toEqual(background);
  expect(k.doc.value.files[asset!.id]).toBeDefined();
  expect(k.unsentMarks('plugin')).toEqual([]);
  expect(k.redoMark('plugin')).toBe(true);
  expect(k.unsentMarks('plugin')).toEqual([mark]);
});
