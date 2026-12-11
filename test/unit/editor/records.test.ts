// The editor's records live in the host's storage: read once when the editor
// starts, written through after each change, flushed before the app quits, and
// read again when another window may have changed one.
import { describe, expect, it } from 'vite-plus/test';
import { hostRecords } from '../../../src/editor/records.ts';
import type { Storage } from '../../../src/host/index.ts';

function storage(initial: Record<string, string> = {}) {
  const data = new Map(Object.entries(initial));
  const writes: string[] = [];
  let gate: Promise<void> = Promise.resolve();
  let readGate: Promise<void> = Promise.resolve();
  const s: Storage & {
    data: Map<string, string>;
    writes: string[];
    hold(p: Promise<void>): void;
    holdReads(p: Promise<void>): void;
  } = {
    data,
    writes,
    hold: p => (gate = p),
    holdReads: p => (readGate = p),
    // What the storage holds when the read starts.
    read: async key => {
      const value = data.get(key) ?? null;
      await readGate;
      return value;
    },
    write: async (key, value) => {
      await gate;
      writes.push(key);
      data.set(key, value);
    },
    remove: async key => {
      await gate;
      data.delete(key);
    },
    keys: async prefix => [...data.keys()].filter(k => k.startsWith(prefix)),
    readContent: async () => null,
    writeContent: async () => undefined,
    listContents: async () => [],
    removeContent: async () => undefined,
  };
  return s;
}

describe("the editor's records", () => {
  it('a write the host refuses is said at once, and flush fails until the record is kept', async () => {
    const s = storage();
    let full = true;
    const write = s.write;
    s.write = async (key, value) => {
      if (full) throw new Error('QuotaExceededError');
      return write(key, value);
    };
    const failed: string[] = [];
    const records = await hostRecords(s, 'den-kit:', key => failed.push(key));
    records.setItem('den-kit:work', 'newer');
    await expect(records.flush()).rejects.toThrow(/den-kit:work/);
    expect(failed).toEqual(['den-kit:work']);
    full = false;
    records.setItem('den-kit:work', 'newest');
    await records.flush();
    expect(s.data.get('den-kit:work')).toBe('newest');
  });

  it('says whether the last change to one key is kept, once it has reached the host', async () => {
    const s = storage();
    const write = s.write;
    s.write = async (key, value) => {
      if (key === 'den-kit:copy') throw new Error('QuotaExceededError');
      return write(key, value);
    };
    const records = await hostRecords(s, 'den-kit:');
    records.setItem('den-kit:copy', 'record');
    records.setItem('den-kit:work', 'work');
    expect(await records.kept('den-kit:copy')).toBe(false);
    expect(await records.kept('den-kit:work')).toBe(true);
    expect(s.data.get('den-kit:work')).toBe('work');
  });

  it('reads the pending value until a write is refused, then the last value the host kept', async () => {
    const key = 'den-kit:my-parts';
    const s = storage();
    const records = await hostRecords(s, 'den-kit:');
    records.setItem(key, 'first');
    expect(await records.kept(key)).toBe(true);
    let reject!: (reason: Error) => void;
    s.hold(new Promise<void>((_, fail) => (reject = fail)));
    s.read = async () => {
      throw new Error('Cannot read');
    };

    records.setItem(key, 'second');
    expect(records.getItem(key)).toBe('second');
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(records.getItem(key)).toBe('second');
    reject(new Error('Cannot write'));
    expect(await records.kept(key)).toBe(false);
    expect(records.getItem(key)).toBe('first');
    await records.refresh(key);
    expect(records.getItem(key)).toBe('first');
  });

  it('reads what the host keeps, and writes each change through', async () => {
    const s = storage({ 'den-kit:autosave': 'saved', 'other:key': 'not ours' });
    const records = await hostRecords(s, 'den-kit:');
    expect(records.getItem('den-kit:autosave')).toBe('saved');
    expect(records.getItem('other:key')).toBeNull();
    records.setItem('den-kit:autosave', 'newer');
    expect(records.getItem('den-kit:autosave')).toBe('newer');
    await records.flush();
    expect(s.data.get('den-kit:autosave')).toBe('newer');
    records.removeItem('den-kit:autosave');
    await records.flush();
    expect(s.data.has('den-kit:autosave')).toBe(false);
  });

  it('a slow storage gets the newest value of each key, and flush waits for it', async () => {
    const s = storage();
    let open!: () => void;
    s.hold(new Promise<void>(r => (open = r)));
    const records = await hostRecords(s, 'den-kit:');
    records.setItem('den-kit:autosave', 'one');
    records.setItem('den-kit:autosave', 'two');
    records.setItem('den-kit:autosave', 'three');
    const flushed = records.flush();
    open();
    await flushed;
    expect(s.data.get('den-kit:autosave')).toBe('three');
    expect(s.writes.length).toBeLessThanOrEqual(2);
  });

  it('a record the host cannot give back is left as it was, and a change to it is said as not kept', async () => {
    const s = storage({ 'den-kit:work': 'my work', 'den-kit:my-parts': 'parts' });
    const read = s.read;
    s.read = async key => {
      if (key === 'den-kit:work') throw new Error('EBUSY');
      return read(key);
    };
    const failed: string[] = [];
    const records = await hostRecords(s, 'den-kit:', key => failed.push(key));
    expect(records.unread()).toBe(true);
    // The other records read and write as usual.
    expect(records.getItem('den-kit:my-parts')).toBe('parts');
    records.setItem('den-kit:my-parts', 'more parts');
    // The editor finds no work and saves a starter: the work the host keeps stays.
    expect(records.getItem('den-kit:work')).toBeNull();
    records.setItem('den-kit:work', 'a starter');
    records.removeItem('den-kit:work');
    await expect(records.flush()).rejects.toThrow(/den-kit:work/);
    expect(failed).toEqual(['den-kit:work', 'den-kit:work']);
    expect(s.data.get('den-kit:work')).toBe('my work');
    expect(s.data.get('den-kit:my-parts')).toBe('more parts');
  });

  it('no record is written over when the host cannot say which it has', async () => {
    const s = storage({ 'den-kit:work': 'my work' });
    s.keys = async () => {
      throw new URIError('URI malformed');
    };
    const failed: string[] = [];
    const records = await hostRecords(s, 'den-kit:', key => failed.push(key));
    expect(records.unread()).toBe(true);
    records.setItem('den-kit:work', 'a starter');
    await expect(records.flush()).rejects.toThrow(/den-kit:work/);
    expect(failed).toEqual(['den-kit:work']);
    expect(s.data.get('den-kit:work')).toBe('my work');
  });

  it('a refresh whose read fails keeps what was read; one that reads lets the record be written again', async () => {
    const s = storage({ 'den-kit:my-parts': 'parts' });
    let broken = true;
    const read = s.read;
    s.read = async key => {
      if (broken) throw new Error('EMFILE');
      return read(key);
    };
    const records = await hostRecords(s, 'den-kit:');
    expect(records.getItem('den-kit:my-parts')).toBeNull();
    await records.refresh('den-kit:my-parts');
    expect(records.unread()).toBe(true);
    broken = false;
    await records.refresh('den-kit:my-parts');
    expect(records.unread()).toBe(false);
    expect(records.getItem('den-kit:my-parts')).toBe('parts');
    broken = true;
    await records.refresh('den-kit:my-parts');
    expect(records.getItem('den-kit:my-parts')).toBe('parts');
    records.setItem('den-kit:my-parts', 'more parts');
    await records.flush();
    expect(s.data.get('den-kit:my-parts')).toBe('more parts');
  });

  it("reading a record again brings another window's change, never an older value over one made here", async () => {
    const s = storage({ 'den-kit:parts': 'old' });
    const records = await hostRecords(s, 'den-kit:');
    s.data.set('den-kit:parts', 'from another window');
    await records.refresh('den-kit:parts');
    expect(records.getItem('den-kit:parts')).toBe('from another window');
    // A change made while the read is on its way.
    let read!: () => void;
    s.holdReads(new Promise<void>(r => (read = r)));
    const refreshed = records.refresh('den-kit:parts');
    records.setItem('den-kit:parts', 'new');
    read();
    await refreshed;
    expect(records.getItem('den-kit:parts')).toBe('new');
    // A read that starts while a change is still being written.
    let write!: () => void;
    s.hold(new Promise<void>(r => (write = r)));
    records.setItem('den-kit:parts', 'newer');
    await new Promise(r => setTimeout(r, 0)); // the write has started
    await records.refresh('den-kit:parts');
    expect(records.getItem('den-kit:parts')).toBe('newer');
    write();
    await records.flush();
    expect(s.data.get('den-kit:parts')).toBe('newer');
  });
});
