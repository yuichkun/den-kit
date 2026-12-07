// Opening the work the editor saved: the same document as when it was saved, its
// revision included; within a session the revision only goes up.
import { describe, expect, it } from 'vite-plus/test';
import { hostRecords } from '../../../src/editor/records.ts';
import { KitSession, RECORD_PREFIX, type StorageLike } from '../../../src/editor/session.ts';
import type { Storage } from '../../../src/host/index.ts';
import { catalog } from '../../../src/sound/blocks/index.ts';
import { AssetStore } from '../../../src/work/asset-store.ts';
import { sha256 } from '../../../src/work/files.ts';
import { applyIntents } from '../../../src/work/ops.ts';
import { emptyDocument } from '../../../src/work/schema.ts';
import { starter } from '../../../src/work/starters.ts';
import { writeWorkFile } from '../../../src/work/work-file.ts';

function memoryStorage(): StorageLike {
  const data = new Map<string, string>();
  return {
    getItem: key => data.get(key) ?? null,
    setItem: (key, value) => void data.set(key, value),
    removeItem: key => void data.delete(key),
  };
}
const session = (storage: StorageLike, assets?: AssetStore) =>
  new KitSession({
    storage,
    assets,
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

describe('importing a work file', () => {
  it('opens as another work, never with the id its file brings; undo goes back to the work before', async () => {
    const storage = memoryStorage();
    const from = session(storage);
    from.restore('bass');
    from.commit([{ op: 'setName', name: 'Elsewhere' }]);
    const here = session(memoryStorage());
    here.restore('bass');
    const id = here.doc.value.id;
    // The file says it is the work open here.
    const file = (await writeWorkFile({ ...from.doc.value, id }, async () => null)).bytes;
    const claims: string[] = [];
    here.lock.claim = async (work: string) => {
      claims.push(work);
      return true;
    };
    expect(await here.importWork(file)).toBe(true);
    expect(here.doc.value.name).toBe('Elsewhere');
    const opened = here.doc.value.id;
    expect([opened === id, opened === from.doc.value.id]).toEqual([false, false]);
    // This window holds the opened work now, and the work before again when the import is undone.
    expect(claims).toEqual([opened]);
    here.undo();
    expect([here.doc.value.id, here.doc.value.name]).toEqual([id, 'Bass']);
    expect(claims).toEqual([opened, id]);
  });
  it('of a work like the open one is still one step: undo goes back to the work before', async () => {
    const here = session(memoryStorage());
    here.restore('bass');
    here.replace(emptyDocument('Untitled'), 'New patch');
    const id = here.doc.value.id;
    // The empty work's own file: alike in all but the work, so the replacement has no operations.
    const file = (await writeWorkFile(here.doc.value, async () => null)).bytes;
    expect(await here.importWork(file)).toBe(true);
    expect(here.doc.value.id).not.toBe(id);
    here.undo();
    expect(here.doc.value.id).toBe(id);
    here.undo();
    expect(here.doc.value.name).toBe('Bass');
  });
  it('undone after another window opened the work before, says so and saves nothing', async () => {
    const storage = memoryStorage();
    const here = session(storage);
    here.restore('bass');
    const file = (await writeWorkFile({ ...here.doc.value, name: 'Elsewhere' }, async () => null))
      .bytes;
    here.saveNow();
    const saved = storage.getItem(`${RECORD_PREFIX}work`);
    expect(await here.importWork(file)).toBe(true);
    // Another window holds the work before now.
    here.lock.claim = async () => false;
    here.undo();
    await new Promise(r => setTimeout(r, 0));
    expect(here.refused.value).toBe('Bass');
    here.saveNow();
    expect(storage.getItem(`${RECORD_PREFIX}work`)).toBe(saved);
  });
  it('is refused with the reason when its files cannot be kept, and the work stays as it was', async () => {
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 1, 2]);
    const hash = await sha256(png);
    const asset = { id: 'assets/dot.png', name: 'dot.png', mime: 'image/png', bytes: 14, hash };
    const doc = applyIntents(starter('bass', catalog), [{ op: 'addAsset', asset }], catalog).doc;
    const file = (await writeWorkFile(doc, async () => png)).bytes;
    const full = new AssetStore({
      readContent: async () => null,
      writeContent: async () => {
        throw new Error('the disk is full');
      },
    });
    const here = session(memoryStorage(), full);
    here.restore('pad');
    const before = here.doc.value;
    expect(await here.importWork(file)).toBe(false);
    expect(here.doc.value).toBe(before);
    expect(here.history.canUndo).toBe(false);
    expect(here.toasts.value.map(t => t.text)).toContain(
      'Import refused: its files could not be kept (the disk is full).',
    );
  });
});

describe('opening the saved work', () => {
  it('gives back the document as it was saved, its revision included', () => {
    const storage = memoryStorage();
    const first = session(storage);
    first.restore('bass');
    for (const value of [0.5, 1, 2])
      first.commit([{ op: 'setValue', node: 'filter1', port: 'resonance', value }]);
    first.saveNow();
    const saved = first.doc.value;
    expect(saved.revision).toBeGreaterThan(3);
    const again = session(storage);
    expect(again.restore('bass')).toBe(true);
    expect(again.doc.value).toEqual(saved);
    // Loading a starter over it is a later revision.
    again.replace({ ...starter('pad', catalog), id: 'other' }, 'Pad');
    expect(again.doc.value.revision).toBe(saved.revision + 1);
  });

  it('a saved work the host cannot give back at start is not saved over', async () => {
    const data = new Map<string, string>();
    let unreadable = false;
    const host: Storage = {
      read: async key => {
        if (unreadable) throw new Error('EBUSY');
        return data.get(key) ?? null;
      },
      write: async (key, value) => void data.set(key, value),
      remove: async key => void data.delete(key),
      keys: async prefix => [...data.keys()].filter(k => k.startsWith(prefix)),
      readContent: async () => null,
      writeContent: async () => undefined,
    };
    const records = await hostRecords(host, RECORD_PREFIX);
    const first = session(records);
    first.restore('bass');
    first.commit([{ op: 'setName', name: 'My song' }]);
    first.saveNow();
    await records.flush();
    const saved = [...data.values()].join();

    unreadable = true;
    const later = await hostRecords(host, RECORD_PREFIX);
    const again = session(later);
    expect(again.restore('bass')).toBe(false);
    again.saveNow();
    await expect(later.flush()).rejects.toThrow(/Not saved/);
    expect([...data.values()].join()).toBe(saved);
    expect(saved).toContain('My song');
  });
});
