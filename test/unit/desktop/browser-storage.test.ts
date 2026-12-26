// The Storage of the development host's page: records and the contents of work files in
// IndexedDB, records an earlier den-kit kept in localStorage moved there when they are written,
// and records in localStorage in browsers without IndexedDB. What the page keeps in
// localStorage itself stays there. What the database refuses is not reported as kept, and the
// contents kept can be listed and removed. What is saved as the page goes away is kept even
// while a write before it is still on its way.
import { afterEach, describe, expect, it, vi } from 'vite-plus/test';
import { browserStorage } from '../../../desktop/page/storage.ts';
import { hostRecords } from '../../../src/editor/records.ts';
import { sweepContents } from '../../../src/work/asset-store.ts';

/** A localStorage of its own that holds at most `quota` characters, as a browser's holds about 5 MB. */
function records(quota = Infinity): globalThis.Storage {
  const data = new Map<string, string>();
  const size = () => [...data].reduce((n, [k, v]) => n + k.length + v.length, 0);
  return {
    get length() {
      return data.size;
    },
    key: i => [...data.keys()][i] ?? null,
    getItem: key => data.get(key) ?? null,
    setItem(key, value) {
      if (size() - (data.get(key)?.length ?? 0) + key.length + value.length > quota)
        throw new DOMException('The quota has been exceeded.', 'QuotaExceededError');
      data.set(key, value);
    },
    removeItem: key => void data.delete(key),
    clear: () => data.clear(),
  };
}

type Callback = (() => void) | null;

/** A key range as IndexedDB's IDBKeyRange.bound makes one: Node has no IndexedDB. */
const KeyRange = {
  bound: (lower: string, upper: string, lowerOpen = false, upperOpen = false) => ({
    includes: (key: string) =>
      (lowerOpen ? key > lower : key >= lower) && (upperOpen ? key < upper : key <= upper),
  }),
};
type KeyRange = ReturnType<typeof KeyRange.bound>;
(globalThis as { IDBKeyRange?: unknown }).IDBKeyRange ??= KeyRange;
/** Whether `key` is `query`: a key, a range, or nothing (every key). */
const matches = (key: string, query?: string | KeyRange) =>
  query === undefined || (typeof query === 'string' ? key === query : query.includes(key));
interface Request {
  result?: unknown;
  error?: unknown;
  onsuccess: Callback;
  onerror: Callback;
}

/**
 * An IndexedDB of named databases with one object store each. In each database, transactions run
 * one at a time in the order they were made, as readwrite transactions on one store do; a
 * transaction ends once its requests, and those its callbacks made, are done. Writes fail while
 * `full()` says so. `hold(name)` keeps the next transaction of a database from ending until it is
 * let go of, as a large write takes its time. `slow(value)` does so for every transaction that puts
 * `value`, as a record or as one written as a page went away, as a large value takes its time
 * wherever it is written. A database `refuse(name)` names cannot be opened. `goAway()` is the page
 * going away: no answer to what it asked for reaches it any more, so a transaction it made and did
 * not commit never ends, and none after it in its database runs.
 */
function database(
  full: () => boolean = () => false,
  refuse: (name: string) => boolean = () => false,
) {
  const stores = new Map<string, Map<string, unknown>>();
  const queues = new Map<string, { queue: (() => void)[]; running: boolean }>();
  const held = new Map<string, Promise<void>>();
  const slowed = new Map<unknown, Promise<void>>();
  const later = (fn: () => void) => setTimeout(fn, 0);
  /** Commits by database. */
  const stats = { commits: {} as Record<string, number> };
  /** Transactions made so far, and how many of them the page made before it went away. */
  let made = 0;
  let madeBeforeGone = 0;
  const open = (name: string) => {
    const known = stores.has(name);
    if (!known) stores.set(name, new Map());
    const data = stores.get(name)!;
    if (!queues.has(name)) queues.set(name, { queue: [], running: false });
    const lane = queues.get(name)!;
    const next = () => {
      const start = lane.queue.shift();
      lane.running = !!start;
      start?.();
    };
    const db = {
      onversionchange: null as Callback,
      close() {},
      transaction() {
        const order = made++;
        const ofGonePage = () => order < madeBeforeGone;
        let committed = false;
        const tx = {
          error: null as unknown,
          oncomplete: null as Callback,
          onerror: null as Callback,
          onabort: null as Callback,
          commit: () => {
            committed = true;
            stats.commits[name] = (stats.commits[name] ?? 0) + 1;
          },
          objectStore: () => store,
        };
        const pending: (() => boolean)[] = [];
        /** The values this transaction puts. */
        const puts: unknown[] = [];
        let failed = false;
        const request = (run: (r: Request) => boolean): Request => {
          const r: Request = { onsuccess: null, onerror: null };
          pending.push(() => run(ofGonePage() ? { onsuccess: null, onerror: null } : r));
          return r;
        };
        const store = {
          get: (key: string) =>
            request(r => {
              r.result = data.get(key);
              r.onsuccess?.();
              return true;
            }),
          getAll: (query?: KeyRange) =>
            request(r => {
              r.result = [...data].filter(([key]) => matches(key, query)).map(([, value]) => value);
              r.onsuccess?.();
              return true;
            }),
          getAllKeys: (query?: KeyRange) =>
            request(r => {
              r.result = [...data.keys()].filter(key => matches(key, query));
              r.onsuccess?.();
              return true;
            }),
          put: (value: unknown, key: string) => {
            puts.push(value);
            return request(r => {
              if (full()) {
                // As Chromium raises it: a QuotaExceededError with no message.
                r.error = new DOMException('', 'QuotaExceededError');
                r.onerror?.();
                return false;
              }
              data.set(key, value);
              r.onsuccess?.();
              return true;
            });
          },
          delete: (query: string | KeyRange) =>
            request(r => {
              for (const key of data.keys()) if (matches(key, query)) data.delete(key);
              r.onsuccess?.();
              return true;
            }),
        };
        const hold = held.get(name);
        held.delete(name);
        const step = () =>
          later(async () => {
            if (hold) await hold;
            for (const [value, until] of slowed)
              if (puts.some(put => put === value || (put as { value?: unknown })?.value === value))
                await until;
            const run = pending.shift();
            if (run && !failed) {
              if (!run()) failed = true;
              step();
              return;
            }
            if (ofGonePage()) {
              if (committed) next();
              return;
            }
            if (failed) {
              tx.error = new DOMException('', 'QuotaExceededError');
              tx.onerror?.();
              tx.onabort?.();
            } else tx.oncomplete?.();
            next();
          });
        lane.queue.push(step);
        if (!lane.running) {
          lane.running = true;
          later(next);
        }
        return tx;
      },
    };
    const r = {
      result: db,
      onupgradeneeded: null as Callback,
      onsuccess: null as Callback,
      onerror: null as Callback,
      onblocked: null as Callback,
    };
    later(() => {
      if (refuse(name)) return r.onerror?.();
      if (!known) r.onupgradeneeded?.();
      r.onsuccess?.();
    });
    return r;
  };
  const factory = {
    open: (name: string) => {
      const r = open(name);
      (r.result as { createObjectStore?: () => void }).createObjectStore = () => undefined;
      return r;
    },
  } as unknown as IDBFactory;
  const hold = (name: string) => {
    let letGo = () => {};
    held.set(name, new Promise<void>(resolve => (letGo = resolve)));
    return letGo;
  };
  const slow = (value: unknown) => {
    let letGo = () => {};
    slowed.set(value, new Promise<void>(resolve => (letGo = resolve)));
    return letGo;
  };
  const goAway = () => void (madeBeforeGone = made);
  /** What a database holds now, outside any transaction. */
  const peek = (name: string, key: string) => stores.get(name)?.get(key);
  type Left = { value: unknown; at: number; by: string };
  /** The records written as pages went away for `key`, saved or let go, outside any transaction. */
  const lefts = (key: string) =>
    [LEAVING_DB, LET_GO_DB]
      .flatMap(name => [...(stores.get(name) ?? [])])
      .filter(([entry]) => entry.startsWith(`${key}\u0000`))
      .map(([, found]) => found as Left);
  /** The value of the newest of them: by when it was asked for, then by page. */
  const left = (key: string) =>
    lefts(key).reduce<Left | undefined>(
      (n, l) => (!n || n.at < l.at || (n.at === l.at && n.by < l.by) ? l : n),
      undefined,
    )?.value;
  return { factory, stats, hold, slow, goAway, peek, left, lefts };
}

const WORK = 'den-kit:editor:work';
const PARTS = 'den-kit:editor:my-parts';
const RECORDS_DB = 'den-kit-records';
const LEAVING_DB = 'den-kit-records-leaving';
const LET_GO_DB = 'den-kit-records-let-go';
const settle = () => new Promise(resolve => setTimeout(resolve, 20));
const pageshow = () => Object.assign(new Event('pageshow'), { persisted: true });
const local = () => records();

afterEach(() => vi.restoreAllMocks());

describe("the development host's storage", () => {
  it('a content the database refuses is not reported as kept; once it is kept, another page reads it', async () => {
    let full = true;
    const { factory } = database(() => full);
    const storage = browserStorage(records(), factory);
    const bytes = new Uint8Array([1, 2, 3]);
    // Said in words a person can act on, though the browser's error has none.
    await expect(storage.writeContent('sha256-a', bytes)).rejects.toThrow(
      'There is no space left to keep this file; free some space and try again.',
    );
    expect(await browserStorage(records(), factory).readContent('sha256-a')).toBeNull();
    full = false;
    await storage.writeContent('sha256-a', bytes);
    expect(await browserStorage(records(), factory).readContent('sha256-a')).toEqual(bytes);
  });

  it('lists the contents it keeps and removes one, with IndexedDB and in memory without it; records are not among them', async () => {
    for (const factory of [database().factory, null]) {
      const storage = browserStorage(records(), factory);
      await storage.write(WORK, 'a work');
      await storage.writeContent('sha256-a', new Uint8Array([1]));
      await storage.writeContent('sha256-b', new Uint8Array([2]));
      expect((await storage.listContents()).sort()).toEqual(['sha256-a', 'sha256-b']);
      await storage.removeContent('sha256-a');
      expect(await storage.listContents()).toEqual(['sha256-b']);
      expect(await storage.readContent('sha256-a')).toBeNull();
      expect(await storage.readContent('sha256-b')).toEqual(new Uint8Array([2]));
      expect(await storage.read(WORK)).toBe('a work');
    }
  });

  it('keeps records in IndexedDB: one larger than localStorage holds is kept, and another page reads it', async () => {
    const { factory, stats } = database();
    const local = records(1000);
    const storage = browserStorage(local, factory);
    const work = JSON.stringify({ text: 'x'.repeat(10_000) });
    await storage.write('den-kit:editor:work', work);
    // Committed at once: a record saved as the page goes away is kept.
    expect(stats.commits[RECORDS_DB]).toBe(1);
    expect(local.length).toBe(0);
    const other = browserStorage(records(1000), factory);
    expect(await other.keys('den-kit:editor:')).toEqual(['den-kit:editor:work']);
    expect(await other.read('den-kit:editor:work')).toBe(work);
    await other.remove('den-kit:editor:work');
    expect(await storage.read('den-kit:editor:work')).toBeNull();
  });

  it('a record write the database refuses is not reported as kept', async () => {
    let full = true;
    const { factory } = database(() => full);
    const storage = browserStorage(records(), factory);
    await expect(storage.write('den-kit:editor:work', 'a')).rejects.toMatchObject({
      name: 'QuotaExceededError',
    });
    expect(await storage.read('den-kit:editor:work')).toBeNull();
    full = false;
    await storage.write('den-kit:editor:work', 'a');
    expect(await storage.read('den-kit:editor:work')).toBe('a');
  });

  it('reads a record an earlier den-kit kept in localStorage, and moves it when it is written', async () => {
    const { factory } = database();
    const local = records();
    local.setItem(WORK, 'from localStorage');
    local.setItem(PARTS, 'parts');
    const storage = browserStorage(local, factory);
    expect((await storage.keys('den-kit:editor:')).sort()).toEqual([PARTS, WORK]);
    expect(await storage.read(WORK)).toBe('from localStorage');
    // A write made before a read is done: the write stays.
    const read = storage.read(WORK);
    const write = storage.write(WORK, 'newer');
    expect(await read).toBe('from localStorage');
    await write;
    // Moved: the database keeps it, localStorage no longer does.
    expect(local.getItem(WORK)).toBeNull();
    expect(await browserStorage(records(), factory).read(WORK)).toBe('newer');
    expect(await storage.read(PARTS)).toBe('parts');
  });

  it('takes a removed record out of localStorage too, though the page goes away before the database answers', async () => {
    const { factory } = database();
    const local = records();
    local.setItem(WORK, 'from localStorage');
    const page = new EventTarget();
    const storage = browserStorage(local, factory, page);
    expect(await storage.read(WORK)).toBe('from localStorage');
    const removed = storage.remove(WORK);
    page.dispatchEvent(new Event('pagehide'));
    await removed;
    expect(await browserStorage(local, factory).read(WORK)).toBeNull();
  });

  it('leaves what the page keeps in localStorage itself, such as the theme, as the sweep at a start reads every record', async () => {
    const { factory } = database();
    const local = records();
    local.setItem('den-kit:theme', 'plate-dark');
    await sweepContents(browserStorage(local, factory));
    expect(local.getItem('den-kit:theme')).toBe('plate-dark');
  });

  it('keeps records in localStorage where IndexedDB cannot be opened', async () => {
    const local = records();
    const storage = browserStorage(local, null);
    expect(storage.hasTemporaryFiles()).toBe(false);
    await storage.writeContent('sha256-a', new Uint8Array([1]));
    expect(storage.hasTemporaryFiles()).toBe(true);
    await storage.removeContent('sha256-a');
    expect(storage.hasTemporaryFiles()).toBe(false);
    await storage.write('den-kit:editor:work', 'a');
    expect(local.getItem('den-kit:editor:work')).toBe('a');
    expect(await storage.keys('den-kit:editor:')).toEqual(['den-kit:editor:work']);
    expect(await storage.read('den-kit:editor:work')).toBe('a');
    await storage.remove('den-kit:editor:work');
    expect(local.length).toBe(0);
  });

  it('reports an unreadable work and refuses to save over it until IndexedDB opens again', async () => {
    let refused = false;
    const { factory } = database(undefined, () => refused);
    const store = local();
    const failed = vi.fn();
    const start = () => hostRecords(browserStorage(store, factory), 'den-kit:', failed);
    const first = await start();
    first.setItem(WORK, 'old work');
    await first.flush();

    refused = true;
    const second = await start();
    expect(second.unread()).toBe(true);
    second.setItem(WORK, 'new work');
    expect(failed).toHaveBeenCalledWith(WORK);
    expect(await second.kept(WORK)).toBe(false);
    expect(store.getItem(WORK)).toBeNull();

    refused = false;
    const third = await start();
    expect(third.getItem(WORK)).toBe('old work');
  });

  it('leaves localStorage alone when only the records database fails to open', async () => {
    const { factory } = database(undefined, name => name === RECORDS_DB);
    const store = local();
    store.setItem(PARTS, 'parts');
    const storage = browserStorage(store, factory);
    await expect(storage.keys('den-kit:')).rejects.toThrow();
    await expect(storage.read(PARTS)).rejects.toThrow();
    await expect(storage.write(WORK, 'work')).rejects.toThrow();
    await expect(storage.remove(PARTS)).rejects.toThrow();
    expect(store.getItem(WORK)).toBeNull();
    expect(store.getItem(PARTS)).toBe('parts');
  });

  it('keeps what is saved as the page goes away, though the write before it is still on its way', async () => {
    const { factory, slow, peek, left } = database();
    const page = new EventTarget();
    const records = await hostRecords(browserStorage(local(), factory, page), 'den-kit:');
    records.setItem(WORK, 'first');
    await records.flush();
    // A large record on its way when the page goes away, which takes its time wherever it is written;
    // the page saves the work as it goes.
    const letGo = slow('large');
    records.setItem(WORK, 'large');
    await settle();
    page.dispatchEvent(new Event('pagehide'));
    records.setItem(WORK, 'last');
    // Nothing waits for the large write, or for the copy of it the page lets go: what is saved last is
    // in the browser's hands at once, and kept where no write is on its way.
    await records.flush();
    await settle();
    expect(left(WORK)).toBe('last');
    expect(peek(RECORDS_DB, WORK)).toBe('first');
    // The large write ends after the page went away: the next page reads what was saved last.
    letGo();
    await settle();
    expect(peek(RECORDS_DB, WORK)).toBe('large');
    expect(await browserStorage(local(), factory).read(WORK)).toBe('last');
    expect(await browserStorage(local(), factory).keys('den-kit:')).toEqual([WORK]);
  });

  it('keeps what is saved as the page goes away, though the page is still reading or clearing out what pages saved as they went', async () => {
    // Reading it (another window changed My parts, or the editor lists what it keeps), or taking
    // out of it what a record just kept takes the place of.
    const busy = [
      (storage: ReturnType<typeof browserStorage>) => void storage.read(PARTS),
      (storage: ReturnType<typeof browserStorage>) => void storage.keys('den-kit:'),
      (storage: ReturnType<typeof browserStorage>) => void storage.write(PARTS, 'parts'),
    ];
    for (const doing of busy) {
      const { factory, hold, goAway, left } = database();
      const page = new EventTarget();
      const storage = browserStorage(local(), factory, page);
      await storage.keys('den-kit:');
      // That takes its time; the page goes away meanwhile, saves the work as it goes, and is gone.
      const letGo = hold(LEAVING_DB);
      doing(storage);
      await settle();
      page.dispatchEvent(new Event('pagehide'));
      await storage.write(WORK, 'last');
      goAway();
      letGo();
      await settle();
      expect(left(WORK)).toBe('last');
    }
  });

  it('reads what was saved as the page went away where the database for the copies it let go cannot be opened', async () => {
    let refused = false;
    const { factory } = database(undefined, name => refused && name === LET_GO_DB);
    const page = new EventTarget();
    const records = await hostRecords(browserStorage(local(), factory, page), 'den-kit:');
    records.setItem(WORK, 'old');
    await records.flush();
    page.dispatchEvent(new Event('pagehide'));
    records.setItem(WORK, 'latest');
    records.setItem(PARTS, 'parts');
    await records.flush();
    await settle();
    // The next page cannot open that database: what the page saved as it went away is still read,
    // also a record kept nowhere else.
    refused = true;
    const next = browserStorage(local(), factory);
    expect(await next.read(WORK)).toBe('latest');
    expect(await next.read(PARTS)).toBe('parts');
    expect((await next.keys('den-kit:')).sort()).toEqual([PARTS, WORK].sort());
  });

  it('a record written after the page goes away and comes back takes the place of one written as it went', async () => {
    const { factory } = database();
    const page = new EventTarget();
    const storage = browserStorage(local(), factory, page);
    await storage.write(WORK, 'before');
    page.dispatchEvent(new Event('pagehide'));
    await storage.write(WORK, 'as it went');
    await settle();
    expect(await browserStorage(local(), factory).read(WORK)).toBe('as it went');
    // Back from the back/forward cache.
    page.dispatchEvent(pageshow());
    await storage.write(WORK, 'after');
    expect(await browserStorage(local(), factory).read(WORK)).toBe('after');
    await storage.remove(WORK);
    expect(await browserStorage(local(), factory).read(WORK)).toBeNull();
    expect(await browserStorage(local(), factory).keys('den-kit:')).toEqual([]);
  });

  it('a write or removal on its way as the page goes away is not undone by a record written as a page went away before', async () => {
    const { factory, hold, left } = database();
    /** A page that went away after saving `value`: it is kept in the database for that. */
    const wentAway = async (value: string) => {
      const page = new EventTarget();
      const storage = browserStorage(local(), factory, page);
      await storage.keys('den-kit:');
      page.dispatchEvent(new Event('pagehide'));
      await storage.write(WORK, value);
      await settle();
    };
    /** The next page changes the record; it goes away while the records still have the change on its way. */
    const goesAway = async (
      change: (storage: ReturnType<typeof browserStorage>) => Promise<void>,
    ) => {
      const page = new EventTarget();
      const storage = browserStorage(local(), factory, page);
      await storage.keys('den-kit:');
      const letGo = hold(RECORDS_DB);
      const changed = change(storage);
      await settle();
      page.dispatchEvent(new Event('pagehide'));
      await changed;
      await settle();
      return letGo;
    };
    await wentAway('older');
    let letGo = await goesAway(storage => storage.write(WORK, 'newer'));
    expect(left(WORK)).toBe('newer');
    letGo();
    await settle();
    expect(await browserStorage(local(), factory).read(WORK)).toBe('newer');
    await wentAway('older');
    letGo = await goesAway(storage => storage.remove(WORK));
    expect(left(WORK)).toBeUndefined();
    letGo();
    await settle();
    expect(await browserStorage(local(), factory).read(WORK)).toBeNull();
  });

  it('a write let go as the page goes away does not bring back a removal asked for after it', async () => {
    const { factory, hold, left } = database();
    const page = new EventTarget();
    const storage = browserStorage(local(), factory, page);
    await storage.write(WORK, 'before');
    const letGo = hold(RECORDS_DB);
    const written = storage.write(WORK, 'written');
    const removed = storage.remove(WORK);
    await settle();
    page.dispatchEvent(new Event('pagehide'));
    await Promise.all([written, removed]);
    await settle();
    expect(left(WORK)).toBeUndefined();
    letGo();
    await settle();
    expect(await browserStorage(local(), factory).read(WORK)).toBeNull();
  });

  it('what a window saves as it goes away stays when an older write of another window ends', async () => {
    const { factory, hold, left } = database();
    const a = browserStorage(local(), factory, new EventTarget());
    const page = new EventTarget();
    const b = await hostRecords(browserStorage(local(), factory, page), 'den-kit:');
    // Window A saves My parts; the write takes its time.
    const letGo = hold(RECORDS_DB);
    const older = a.write(PARTS, 'older');
    await settle();
    // Window B saves its work and then newer My parts, and goes away while they wait behind A's write.
    b.setItem(WORK, 'work');
    b.setItem(PARTS, 'newer');
    await settle();
    page.dispatchEvent(new Event('pagehide'));
    await b.flush();
    await settle();
    expect(left(PARTS)).toBe('newer');
    letGo();
    await older;
    await settle();
    expect(left(PARTS)).toBe('newer');
    expect(await browserStorage(local(), factory).read(PARTS)).toBe('newer');
    expect(await browserStorage(local(), factory).read(WORK)).toBe('work');
  });

  it('a write another window let go as it went away does not hide a newer one', async () => {
    const { factory, hold, left } = database();
    const page = new EventTarget();
    const b = browserStorage(local(), factory, page);
    const a = browserStorage(local(), factory, new EventTarget());
    await Promise.all([a.keys('den-kit:'), b.keys('den-kit:')]);
    // B's write is on its way; A asks for a newer one after it; B goes away.
    const letGo = hold(RECORDS_DB);
    const older = b.write(PARTS, 'older');
    await settle();
    const newer = a.write(PARTS, 'newer');
    await settle();
    page.dispatchEvent(new Event('pagehide'));
    await older;
    await settle();
    expect(left(PARTS)).toBe('older');
    // Both end in the order they were asked for: A's newer write takes the place of B's.
    letGo();
    await newer;
    await settle();
    expect(left(PARTS)).toBeUndefined();
    expect(await browserStorage(local(), factory).read(PARTS)).toBe('newer');
  });

  it('a write one window let go as it went away does not take the place of a newer one another window saved as it went', async () => {
    const { factory, hold, left } = database();
    const pageA = new EventTarget();
    const pageB = new EventTarget();
    const a = browserStorage(local(), factory, pageA);
    const b = browserStorage(local(), factory, pageB);
    await Promise.all([a.keys('den-kit:'), b.keys('den-kit:')]);
    // A's My parts are on their way when B saves newer ones as it goes away.
    const letGo = hold(RECORDS_DB);
    const older = a.write(PARTS, 'older');
    await settle();
    pageB.dispatchEvent(new Event('pagehide'));
    await b.write(PARTS, 'newer');
    await settle();
    // A goes away too: its write, let go, is kept beside B's, not in its place.
    pageA.dispatchEvent(new Event('pagehide'));
    await older;
    await settle();
    expect(left(PARTS)).toBe('newer');
    // A's write ends after both went away: the next page reads B's My parts.
    letGo();
    await settle();
    expect(await browserStorage(local(), factory).read(PARTS)).toBe('newer');
    expect(await browserStorage(local(), factory).keys('den-kit:')).toEqual([PARTS]);
  });

  it('keeps edits made after the clock goes back across visits', async () => {
    const clock = vi.spyOn(Date, 'now').mockReturnValue(1_800_000_000_000);
    const { factory, lefts } = database();
    const visit = async (name: string) => {
      const page = new EventTarget();
      const storage = browserStorage(local(), factory, page);
      const opened = await storage.read(WORK);
      await storage.write(WORK, name);
      expect(lefts(WORK)).toHaveLength(0);
      page.dispatchEvent(new Event('pagehide'));
      await storage.write(WORK, name);
      return opened;
    };
    await visit('first');
    clock.mockReturnValue(Date.now() - 9 * 3_600_000);
    expect(await visit('second')).toBe('first');
    expect(await visit('third')).toBe('second');
    expect(await browserStorage(local(), factory).read(WORK)).toBe('third');
  });

  it('keeps a change made on leaving even after reading a work let go before the clock went back', async () => {
    const clock = vi.spyOn(Date, 'now').mockReturnValue(1_800_000_000_000);
    const { factory, hold, left } = database();
    const first = new EventTarget();
    const a = browserStorage(local(), factory, first);
    await a.keys('den-kit:');
    const release = hold(RECORDS_DB);
    const pending = a.write(WORK, 'on its way');
    await settle();
    first.dispatchEvent(new Event('pagehide'));
    await pending;
    release();

    clock.mockReturnValue(Date.now() - 9 * 3_600_000);
    const second = new EventTarget();
    const b = browserStorage(local(), factory, second);
    expect(await b.read(WORK)).toBe('on its way');
    expect(left(WORK)).toBe('on its way');
    second.dispatchEvent(new Event('pagehide'));
    await b.write(WORK, 'last edit');
    expect(await browserStorage(local(), factory).read(WORK)).toBe('last edit');
  });

  it('reading a work dated ahead does not put My parts ahead of another window’s next save', async () => {
    const clock = vi.spyOn(Date, 'now').mockReturnValue(1_800_000_000_000);
    const { factory } = database();
    const first = new EventTarget();
    const storage = browserStorage(local(), factory, first);
    await storage.keys('den-kit:');
    first.dispatchEvent(new Event('pagehide'));
    await storage.write(WORK, 'work');

    clock.mockReturnValue(Date.now() - 9 * 3_600_000);
    const page = new EventTarget();
    const a = browserStorage(local(), factory, page);
    const b = browserStorage(local(), factory);
    expect(await a.read(WORK)).toBe('work');
    page.dispatchEvent(new Event('pagehide'));
    await a.write(PARTS, 'earlier');
    clock.mockReturnValue(Date.now() + 1000);
    await b.write(PARTS, 'later');
    expect(await browserStorage(local(), factory).read(PARTS)).toBe('later');
  });

  it('writes asked for at the same time in two windows keep entries of their own, in one order everywhere', async () => {
    vi.spyOn(Date, 'now').mockReturnValue(1_000);
    const random = vi.spyOn(Math, 'random');
    const { factory, hold, left, lefts } = database();
    /** A window whose page sorts by `place` among pages that ask at the same time. */
    const windowAt = async (place: number) => {
      const page = new EventTarget();
      random.mockReturnValueOnce(place);
      const storage = browserStorage(local(), factory, page);
      await storage.keys('den-kit:');
      return { page, storage };
    };
    // The sequence of two windows going away, at one clock reading: neither entry takes the other's place.
    const a = await windowAt(0.1);
    const b = await windowAt(0.2);
    const letGo = hold(RECORDS_DB);
    const older = a.storage.write(PARTS, 'older');
    await settle();
    b.page.dispatchEvent(new Event('pagehide'));
    await b.storage.write(PARTS, 'newer');
    a.page.dispatchEvent(new Event('pagehide'));
    await older;
    await settle();
    expect(lefts(PARTS)).toHaveLength(2);
    expect(left(PARTS)).toBe('newer');
    letGo();
    await settle();
    expect(await browserStorage(local(), factory).read(PARTS)).toBe('newer');
    // A write kept in the records that comes after an entry in that order, at the same clock reading, takes
    // its place.
    const c = await windowAt(0.9);
    await c.storage.write(PARTS, 'latest');
    await settle();
    expect(lefts(PARTS)).toHaveLength(0);
    expect(await browserStorage(local(), factory).read(PARTS)).toBe('latest');
  });
});
