// A saved work the editor cannot read when it opens is kept: a copy of it is made, and
// nothing is saved over it until that copy is kept, or ever when it cannot be.
import { describe, expect, it } from 'vite-plus/test';
import { hostRecords } from '../../../src/editor/records.ts';
import { KitSession, RECORD_PREFIX, type StorageLike } from '../../../src/editor/session.ts';
import type { Storage } from '../../../src/host/index.ts';

const WORK = `${RECORD_PREFIX}work`;
/** A saved record whose checksum does not match its text. */
const UNREADABLE = JSON.stringify({ text: '{"name":"Precious work"}', checksum: 'x' });

/** The host's storage, holding the unreadable record; `full` refuses writes of new keys. */
function host(full: boolean) {
  const data = new Map<string, string>([[WORK, UNREADABLE]]);
  const s: Storage & { data: Map<string, string> } = {
    data,
    read: async key => data.get(key) ?? null,
    write: async (key, value) => {
      if (full && !data.has(key)) throw new Error('QuotaExceededError');
      data.set(key, value);
    },
    remove: async key => void data.delete(key),
    keys: async prefix => [...data.keys()].filter(k => k.startsWith(prefix)),
    readContent: async () => null,
    writeContent: async () => undefined,
    listContents: async () => [],
    removeContent: async () => undefined,
  };
  return s;
}
const session = (storage: StorageLike) =>
  new KitSession({
    storage,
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
const settle = () => new Promise(resolve => setTimeout(resolve, 0));

describe('a saved work that cannot be read when the editor opens', () => {
  it('saves a new edit if the recovery copy finishes while flushing', async () => {
    const s = host(false);
    const write = s.write;
    let release!: () => void;
    const copy = new Promise<void>(resolve => {
      release = resolve;
    });
    s.write = async (key, value) => {
      if (key !== WORK) await copy;
      await write(key, value);
    };
    const records = await hostRecords(s, RECORD_PREFIX);
    const kit = session(records);
    kit.restore('bass');
    kit.commit([{ op: 'setName', name: 'New work' }]);
    const saving = kit.flush();
    await settle();
    expect(s.data.get(WORK)).toBe(UNREADABLE);
    release();
    await saving;
    expect(JSON.parse(s.data.get(WORK)!).text).toContain('"name": "New work"');
  });

  it('is copied, and the starter is saved in its place only once the copy is kept', async () => {
    const s = host(false);
    const records = await hostRecords(s, RECORD_PREFIX);
    const kit = session(records);
    expect(kit.restore('bass')).toBe(false);
    kit.saveNow();
    await records.flush();
    // Not before the copy is known to be kept.
    expect(s.data.get(WORK)).toBe(UNREADABLE);
    await settle();
    kit.saveNow();
    await records.flush();
    const copies = [...s.data].filter(([key]) => key.startsWith(`${WORK}:broken:`));
    expect(copies.map(([, value]) => value)).toEqual([UNREADABLE]);
    expect(JSON.parse(s.data.get(WORK)!).text).toContain('"name": "Bass"');
    expect(kit.toasts.value.map(t => t.text)).toEqual([
      'Autosave could not be read. A starter patch was loaded. Use Patch → Export autosave copy to save the original. Autosave checksum mismatch (corrupted write).',
    ]);
  });

  it('is never saved over when its copy cannot be kept, and the person is told to export', async () => {
    const s = host(true);
    const records = await hostRecords(s, RECORD_PREFIX);
    const kit = session(records);
    expect(kit.restore('bass')).toBe(false);
    await settle();
    kit.commit([{ op: 'setName', name: 'New work' }]);
    kit.saveNow();
    await records.flush().catch(() => undefined);
    expect(s.data.get(WORK)).toBe(UNREADABLE);
    expect([...s.data.keys()]).toEqual([WORK]);
    expect(kit.toasts.value.map(t => t.text)).toEqual([
      'Autosave could not be read (Autosave checksum mismatch (corrupted write).), and den-kit could not keep a copy of it, so it saves nothing over it. Export this work to keep it. Use Patch → Export autosave copy to save the original.',
    ]);
    expect(kit.autosaveCopies.value.map(copy => copy.raw)).toEqual([UNREADABLE]);
    expect(await kit.exportAutosaveCopy(UNREADABLE)).toBeNull();
    expect(kit.toasts.value.at(-1)?.text).toContain('as text');
  });
});
