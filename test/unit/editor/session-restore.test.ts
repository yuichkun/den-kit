// Opening the work the editor saved: the same document as when it was saved, its
// revision included; within a session the revision only goes up.
import { describe, expect, it } from 'vite-plus/test';
import { hostRecords } from '../../../src/editor/records.ts';
import { KitSession, RECORD_PREFIX, type StorageLike } from '../../../src/editor/session.ts';
import type { Storage } from '../../../src/host/index.ts';
import { catalog } from '../../../src/sound/blocks/index.ts';
import { AssetStore } from '../../../src/work/asset-store.ts';
import { sha256 } from '../../../src/work/files.ts';
import { hashString } from '../../../src/work/hash.ts';
import { applyIntents } from '../../../src/work/ops.ts';
import { emptyDocument } from '../../../src/work/schema.ts';
import { starter } from '../../../src/work/starters.ts';
import {
  readWorkFile,
  WORK_FILE_FORMAT,
  WORK_FILE_VERSION,
  writeWorkFile,
} from '../../../src/work/work-file.ts';
import { writeZip } from '../../../src/work/zip.ts';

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
    here.keepConversation('original');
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
    expect(here.conversation.value).toBeNull();
    here.keepConversation('imported');
    // This window holds the opened work now, and the work before again when the import is undone.
    expect(claims).toEqual([opened]);
    here.undo();
    expect([here.doc.value.id, here.doc.value.name]).toEqual([id, 'Bass']);
    expect(here.conversation.value).toBe('original');
    expect(claims).toEqual([opened, id]);
    here.redo();
    expect([here.doc.value.id, here.doc.value.name]).toEqual([opened, 'Elsewhere']);
    expect(here.conversation.value).toBe('imported');
    expect(claims).toEqual([opened, id, opened]);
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
    expect(here.refused.value).toBe('“Bass” is open in another den-kit window.');
    here.saveNow();
    expect(storage.getItem(`${RECORD_PREFIX}work`)).toBe(saved);
  });
  it('holds the import from the file read and keeps a work restored by undo', async () => {
    const here = session(memoryStorage());
    here.restore('bass');
    here.loadStarter('pad');
    const { bytes } = await writeWorkFile(emptyDocument('From file'), async () => null);
    const file = new File([new Uint8Array(bytes)], 'work.denkit');
    let finishRead!: (buffer: ArrayBuffer) => void;
    file.arrayBuffer = () => new Promise(resolve => (finishRead = resolve));
    const pending = here.importWork(file);
    expect(here.importing.value).toBe(true);
    expect(await here.importWork(bytes)).toBe(false);
    here.undo();
    finishRead(new Uint8Array(bytes).buffer);
    expect(await pending).toBe(false);
    expect(here.doc.value.name).toBe('Bass');
    expect(here.history.canUndo).toBe(false);
    expect(here.history.canRedo).toBe(true);
    expect(here.importing.value).toBe(false);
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
    expect(here.importing.value).toBe(false);
    expect(here.history.canUndo).toBe(false);
    expect(here.toasts.value.map(t => t.text)).toContain(
      'Import refused: its files could not be kept (the disk is full).',
    );
  });
});

describe.each(['work file', 'patch text'] as const)('importing %s', source => {
  function open(here: KitSession, document: unknown) {
    if (source === 'patch text') return here.importText(JSON.stringify(document));
    const record = JSON.stringify({
      format: WORK_FILE_FORMAT,
      version: WORK_FILE_VERSION,
      document,
    });
    return here.importWork(
      writeZip([{ path: 'work.json', data: new TextEncoder().encode(record) }]),
    );
  }

  it.each(['nodes', 'edges', 'ui', 'files'])(
    'keeps the open work when %s is missing or malformed',
    async key => {
      const storage = memoryStorage();
      const here = session(storage);
      here.restore('bass');
      here.saveNow();
      const before = here.doc.value;
      for (const value of [undefined, 'x', null, []]) {
        expect(await open(here, { ...emptyDocument(), [key]: value })).toBe(false);
        expect(here.toasts.value.at(-1)).toMatchObject({
          kind: 'error',
          text: 'Import refused: The work file is damaged (its patch could not be read).',
        });
        expect(here.doc.value).toBe(before);
        expect(here.history.canUndo).toBe(false);
      }
      here.saveNow();
      const again = session(storage);
      expect(again.restore()).toBe(true);
      expect(again.doc.value).toEqual(before);
    },
  );

  it('opens an intentionally empty work', async () => {
    const here = session(memoryStorage());
    here.restore('bass');
    expect(await open(here, emptyDocument('Blank canvas'))).toBe(true);
    expect(here.doc.value).toMatchObject({ name: 'Blank canvas', nodes: {} });
    expect(Object.keys(here.doc.value.nodes)).toHaveLength(0);
  });

  it('keeps readable modules and reports a dropped module and cable', async () => {
    const here = session(memoryStorage());
    const doc = starter('bass', catalog);
    expect(
      await open(here, {
        ...doc,
        nodes: { ...doc.nodes, incomplete: {} },
        edges: { ...doc.edges, incomplete: {} },
      }),
    ).toBe(true);
    expect(here.doc.value.nodes).toEqual(doc.nodes);
    expect(here.doc.value.edges).toEqual(doc.edges);
    expect(here.toasts.value.map(t => t.text)).toEqual([
      'Dropped node "incomplete": missing type.',
      'Dropped a malformed cable.',
    ]);
  });
});

describe('opening the saved work', () => {
  it('saves only the current steps but keeps the full pattern in the editor', async () => {
    const storage = memoryStorage();
    const here = session(storage);
    here.restore('bass');
    const edit = here.commit([
      {
        op: 'addNode',
        node: { id: 'seq1', type: 'kit.stepSequencer', values: { a1: true, a9: true } },
      },
      { op: 'setConfig', node: 'seq1', key: 'steps', value: 8 },
    ]);
    if (!edit.ok) throw edit.error;
    here.saveNow();
    const again = session(storage);
    expect(again.restore('bass')).toBe(true);
    expect(again.toasts.value).toEqual([]);
    const seq = again.doc.value.nodes.seq1;
    expect(seq.config.steps).toBe(8);
    expect(seq.values.a1).toBe(true);
    expect(seq.values).not.toHaveProperty('a9');
    expect(JSON.parse(here.exportText()).nodes.seq1.values).toEqual(seq.values);

    here.compileApart = async () => {
      throw new Error('No compiler');
    };
    const file = await readWorkFile(await here.exportWork(), catalog);
    if (!file.ok) throw new Error(file.error);
    expect(file.report).toEqual([]);
    expect(file.doc.nodes.seq1.values).toEqual(seq.values);

    expect(here.commit([{ op: 'setConfig', node: 'seq1', key: 'steps', value: 16 }]).ok).toBe(true);
    expect(here.doc.value.nodes.seq1.values.a9).toBe(true);
  });

  it('recovers readable modules from an autosave with a malformed file tree', () => {
    const storage = memoryStorage();
    const doc = starter('pad', catalog);
    const text = JSON.stringify({ ...doc, files: 'x' });
    storage.setItem(
      `${RECORD_PREFIX}work`,
      JSON.stringify({ savedAt: 1, checksum: hashString(text), text }),
    );
    const here = session(storage);
    expect(here.restore('bass')).toBe(true);
    expect(here.doc.value.name).toBe(doc.name);
    expect(here.doc.value.nodes).toEqual(doc.nodes);
    expect(here.doc.value.files).toEqual({});
  });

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
      listContents: async () => [],
      removeContent: async () => undefined,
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
