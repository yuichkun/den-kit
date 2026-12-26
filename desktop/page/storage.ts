// The Storage interface (src/host) in the page. In a browser (the dev host):
// records and the contents of work files in IndexedDB, kept in the window's own
// profile on disk, so a work may be as large as the work limits allow. A record
// an earlier den-kit kept in localStorage moves to IndexedDB when it is next
// written. Records written as the page goes away go to a database of their own,
// and copies of the writes it lets go then to another, so what it saves as it
// goes never waits for a write still on its way. Without IndexedDB, records
// stay in localStorage and contents in memory. If IndexedDB cannot open the
// records database, the page reports the failure and leaves the records alone.
// In the desktop app: the main process's files in the app's data folder (desktop/storage.ts).
import type { Storage } from '../../src/host/index.ts';
import type { DesktopAPI } from './api.ts';

const DB = 'den-kit-contents',
  STORE = 'contents';
/** Records have a database of their own: neither database waits for the other to change its version. */
const RECORDS_DB = 'den-kit-records',
  RECORDS = 'records';
/**
 * Records written as the page goes away (with the same store), each with when it was asked for: a
 * write there does not wait behind one still on its way to the records, which the page would not
 * live to finish. Each write there has an entry of its own, so none takes the place of another,
 * whichever window wrote it; the newest is read before the records, until a write asked for after
 * it is kept in the records.
 */
const LEAVING_DB = 'den-kit-records-leaving';
/**
 * Copies of the writes a page let go as it went away (as in LEAVING_DB, and read with those): in a
 * database of their own, so what the page saves as it goes never waits behind a copy as large as
 * the record it saves, which the page would not live to finish either.
 */
const LET_GO_DB = 'den-kit-records-let-go';
/**
 * Where records written as the page goes away are kept: what it saves then, and copies of the writes
 * it lets go. Where only one of their databases can be opened, that one keeps both, and what is in it
 * is still read.
 */
interface Leaving {
  saved: IDBDatabase;
  letGo: IDBDatabase;
}
/** A record in LEAVING_DB or LET_GO_DB: its value, when its write was asked for, and by which page. */
interface Left {
  value: string;
  at: number;
  by: string;
}
/** When a write was asked for, and by which page: writes asked for at the same time go in the order of their pages. */
type Asked = Pick<Left, 'at' | 'by'>;
const earlier = (a: Asked, b: Asked) => a.at < b.at || (a.at === b.at && a.by < b.by);
/** A record's entry in LEAVING_DB for one write, and the range of all its entries. */
const leftKey = (key: string, asked: Asked) => `${key}\u0000${asked.at}\u0000${asked.by}`;
const leftRange = (key: string) => IDBKeyRange.bound(`${key}\u0000`, `${key}\u0001`, false, true);

function openDatabase(
  factory: IDBFactory | null,
  name: string,
  store: string,
): Promise<IDBDatabase | null> {
  if (!factory) return Promise.resolve(null);
  return new Promise(resolve => {
    try {
      const open = factory.open(name, 1);
      open.onupgradeneeded = () => {
        open.result.createObjectStore(store);
      };
      open.onsuccess = () => {
        // A page that deletes or upgrades the database does not wait for this one to close.
        open.result.onversionchange = () => open.result.close();
        resolve(open.result);
      };
      open.onerror = () => resolve(null);
      open.onblocked = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

/** Settles when the transaction is kept, or fails when it is not (a full disk aborts it). */
function kept(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    const failed = () =>
      reject(tx.error instanceof Error ? tx.error : new Error('den-kit could not keep this.'));
    tx.oncomplete = () => resolve();
    tx.onerror = failed;
    tx.onabort = failed;
  });
}

/**
 * Records in IndexedDB. A write is committed at once rather than when the page's task ends, so a
 * record saved as the page goes away (pagehide, a reload) is kept. Once the page goes away, the
 * writes on their way are no longer waited for, so that what is saved after them is written at
 * once: what is written then goes to `leaving.saved`, and a copy of each write let go to
 * `leaving.letGo`. Each transaction on those, a read too, is committed as it is made: one waiting
 * for the page to answer would hold back what the page saves as it goes, and the browser drops both
 * once the page is gone. A record found only in localStorage is read there and left there: the
 * page keeps values of its own there too, such as the theme, and the sweep at a start
 * (`sweepContents`) reads them all.
 */
function idbRecords(
  db: IDBDatabase,
  leaving: Leaving | null,
  store: globalThis.Storage,
  page: EventTarget | null,
): Pick<Storage, 'read' | 'write' | 'remove' | 'keys'> {
  const forget = (key: string) => {
    try {
      store.removeItem(key);
    } catch {
      /* the copy in localStorage is older than the one here, which is read first */
    }
  };
  const records = (mode: IDBTransactionMode, where = db) => {
    const tx = where.transaction(RECORDS, mode);
    return { tx, records: tx.objectStore(RECORDS) };
  };
  /** The databases records written as a page went away are kept in. */
  const leftIn = leaving ? [...new Set([leaving.saved, leaving.letGo])] : [];
  let gone = false;
  /** Lets go of each write on its way: committed, it is the browser's to finish. */
  const waiting = new Set<() => void>();
  page?.addEventListener('pagehide', () => {
    gone = true;
    for (const letGo of waiting) letGo();
    waiting.clear();
  });
  page?.addEventListener('pageshow', event => {
    if ((event as PageTransitionEvent).persisted) gone = false;
  });
  /** True once `tx` is kept; false when the page went away first. */
  const keptHere = async (tx: IDBTransaction): Promise<boolean> => {
    const done = kept(tx);
    if (gone) {
      void done.catch(() => undefined);
      return false;
    }
    let letGo = () => {};
    const away = new Promise<boolean>(resolve => (letGo = () => resolve(false)));
    waiting.add(letGo);
    try {
      return await Promise.race([done.then(() => true), away]);
    } finally {
      waiting.delete(letGo);
    }
  };
  /** The last write or removal asked for, by key: an older write let go does not undo it in `leaving`. */
  const last = new Map<string, number>();
  let asked = 0;
  /** This page among the windows that write records (`Asked`). */
  const by = Math.random().toString(36).slice(2);
  /** A write follows every write of this key the page has read or asked for, even if the clock goes back. */
  const next = new Map<string, number>();
  const advance = (key: string, at: number) => {
    if (at >= (next.get(key) ?? 0)) next.set(key, at + 1);
  };
  /** Keeps `left` in `where` (`leaving.saved` or `leaving.letGo`) as an entry of its own (committed at once). */
  const leave = (where: IDBDatabase, key: string, left: Left): IDBTransaction => {
    const { tx, records: s } = records('readwrite', where);
    s.put(left, leftKey(key, left));
    tx.commit?.();
    return tx;
  };
  /**
   * Takes out of `where` the entries of `key` asked for before `since`; those asked for later stay.
   * Their keys sort as `earlier` orders them (a clock's milliseconds keep 13 digits until 2286), so
   * they are one range.
   */
  const outdate = (where: IDBDatabase, key: string, since: Asked): IDBTransaction => {
    const { tx, records: s } = records('readwrite', where);
    s.delete(IDBKeyRange.bound(`${key}\u0000`, leftKey(key, since), false, true));
    tx.commit?.();
    return tx;
  };
  /** The newest record written as a page went away, saved or let go, or null. */
  const left = async (key: string): Promise<string | null> => {
    const lists = leftIn.map(where => {
      const { tx, records: s } = records('readonly', where);
      const lefts = s.getAll(leftRange(key));
      tx.commit?.();
      return kept(tx).then(() => lefts.result as Left[]);
    });
    let newest: Left | undefined;
    for (const found of (await Promise.all(lists)).flat())
      if (!newest || earlier(newest, found)) newest = found;
    if (typeof newest?.value !== 'string') return null;
    advance(key, newest.at);
    return newest.value;
  };
  return {
    async read(key) {
      // Both transactions start now: a write made after this read comes after it in the records too.
      const newer = left(key);
      const { tx, records: s } = records('readonly');
      const done = kept(tx);
      let value: string | null = null;
      const get = s.get(key);
      get.onsuccess = () => {
        value = typeof get.result === 'string' ? get.result : store.getItem(key);
      };
      await done;
      return (await newer) ?? value;
    },
    async write(key, value) {
      const turn = ++asked;
      const when = { at: Math.max(Date.now(), next.get(key) ?? 0), by };
      advance(key, when.at);
      last.set(key, turn);
      // Once the page went away, in `leaving.saved`, where no write is on its way to wait for.
      if (gone && leaving) {
        leave(leaving.saved, key, { value, ...when });
        return;
      }
      const { tx, records: s } = records('readwrite');
      s.put(value, key);
      tx.commit?.();
      if (!(await keptHere(tx))) {
        // The page went away first: a copy goes to `leaving.letGo`, so that no older record written as a page
        // went away is read instead, unless the key was written or removed since.
        if (leaving && last.get(key) === turn) leave(leaving.letGo, key, { value, ...when });
        return;
      }
      forget(key);
      // Newer than a record written as a page went away before it was asked for (this one, back from the
      // back/forward cache, or another), but not than one another page wrote there since.
      await Promise.all(leftIn.map(where => keptHere(outdate(where, key, when))));
    },
    async remove(key) {
      last.set(key, ++asked);
      // From all of them at once: the page may go away before any is kept.
      forget(key);
      const done = [db, ...leftIn].map(where => {
        const { tx, records: s } = records('readwrite', where);
        s.delete(where === db ? key : leftRange(key));
        tx.commit?.();
        return keptHere(tx);
      });
      await Promise.all(done);
    },
    async keys(prefix) {
      const found = new Set<string>();
      const lists = [db, ...leftIn].map(where => {
        const { tx, records: s } = records('readonly', where);
        const all = s.getAllKeys();
        tx.commit?.();
        // An entry written as a page went away is a record's key, then when its write was asked for.
        return kept(tx).then(() =>
          all.result.map(key =>
            where !== db && typeof key === 'string' ? key.split('\u0000')[0] : key,
          ),
        );
      });
      for (const list of await Promise.all(lists))
        for (const key of list)
          if (typeof key === 'string' && key.startsWith(prefix)) found.add(key);
      // Records not moved yet.
      for (let i = 0; i < store.length; i++) {
        const key = store.key(i);
        if (key?.startsWith(prefix)) found.add(key);
      }
      return [...found];
    },
  };
}

function localRecords(
  store: globalThis.Storage,
): Pick<Storage, 'read' | 'write' | 'remove' | 'keys'> {
  return {
    read: async key => store.getItem(key),
    write: async (key, value) => store.setItem(key, value),
    remove: async key => store.removeItem(key),
    keys: async prefix =>
      Array.from({ length: store.length }, (_, i) => store.key(i)).filter(
        (key): key is string => key !== null && key.startsWith(prefix),
      ),
  };
}

export function browserStorage(
  store: globalThis.Storage = localStorage,
  factory: IDBFactory | null = globalThis.indexedDB ?? null,
  page: EventTarget | null = typeof window === 'undefined' ? null : window,
): Storage & { hasTemporaryFiles(): boolean } {
  const db = openDatabase(factory, DB, STORE);
  const records = Promise.all([
    openDatabase(factory, RECORDS_DB, RECORDS),
    openDatabase(factory, LEAVING_DB, RECORDS),
    openDatabase(factory, LET_GO_DB, RECORDS),
  ]).then(([d, saved, letGo]) => {
    if (!factory) return localRecords(store);
    if (!d) {
      // A record saved in localStorage here would be hidden when the database opens again.
      const unavailable = async () => {
        throw new Error('The saved records could not be opened.');
      };
      return { read: unavailable, write: unavailable, remove: unavailable, keys: unavailable };
    }
    const opened = saved ?? letGo;
    return idbRecords(d, opened && { saved: saved ?? opened, letGo: letGo ?? opened }, store, page);
  });
  const memory = new Map<string, Uint8Array>();
  const run = async <T>(
    mode: IDBTransactionMode,
    request: (s: IDBObjectStore) => IDBRequest<T>,
  ): Promise<T | undefined> => {
    const d = await db;
    if (!d) return undefined;
    return new Promise(resolve => {
      try {
        const r = request(d.transaction(STORE, mode).objectStore(STORE));
        r.onsuccess = () => resolve(r.result);
        r.onerror = () => resolve(undefined);
      } catch {
        resolve(undefined);
      }
    });
  };
  return {
    hasTemporaryFiles: () => memory.size > 0,
    read: async key => (await records).read(key),
    write: async (key, value) => (await records).write(key, value),
    remove: async key => (await records).remove(key),
    keys: async prefix => (await records).keys(prefix),
    async readContent(hash) {
      const known = memory.get(hash);
      if (known) return known;
      const blob = await run<Blob>('readonly', s => s.get(hash) as IDBRequest<Blob>);
      return blob ? new Uint8Array(await blob.arrayBuffer()) : null;
    },
    async writeContent(hash, bytes) {
      const d = await db;
      // Keep files available for export even when the contents database cannot open.
      if (!d) {
        memory.set(hash, bytes);
        return;
      }
      await change(d, s => s.put(new Blob([bytes as BlobPart]), hash));
    },
    async listContents() {
      const d = await db;
      if (!d) return [...memory.keys()];
      const keys = await run<IDBValidKey[]>('readonly', s => s.getAllKeys());
      // A list the storage could not give is not an empty one.
      if (!keys) throw new Error('The kept files could not be listed.');
      return keys.filter((key): key is string => typeof key === 'string');
    },
    async removeContent(hash) {
      memory.delete(hash);
      const d = await db;
      if (d) await change(d, s => s.delete(hash));
    },
  };
}

/** Change the contents in one transaction: settles once it completes (a full disk aborts it). */
function change(d: IDBDatabase, request: (s: IDBObjectStore) => void): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    // The browser's errors may have no message (a full storage's QuotaExceededError): each says what happened.
    const failed = (error: unknown) =>
      reject(
        (error as { name?: unknown } | null)?.name === 'QuotaExceededError'
          ? new Error('There is no space left to keep this file; free some space and try again.')
          : error instanceof Error && error.message
            ? error
            : new Error('This file could not be kept.'),
      );
    try {
      const tx = d.transaction(STORE, 'readwrite');
      request(tx.objectStore(STORE));
      tx.oncomplete = () => resolve();
      tx.onerror = () => failed(tx.error);
      tx.onabort = () => failed(tx.error);
    } catch (error) {
      failed(error);
    }
  });
}

/** The host's storage in the desktop app: the main process keeps it in the app's data folder. */
export function desktopStorage(shell: Pick<DesktopAPI, 'storage'>): Storage {
  return {
    read: async key => (await shell.storage({ op: 'read', key })) as string | null,
    write: async (key, value) => void (await shell.storage({ op: 'write', key, value })),
    remove: async key => void (await shell.storage({ op: 'remove', key })),
    keys: async prefix => (await shell.storage({ op: 'keys', prefix })) as string[],
    readContent: async hash =>
      (await shell.storage({ op: 'readContent', hash })) as Uint8Array | null,
    writeContent: async (hash, bytes) =>
      void (await shell.storage({ op: 'writeContent', hash, bytes })),
    listContents: async () => (await shell.storage({ op: 'listContents' })) as string[],
    removeContent: async hash => void (await shell.storage({ op: 'removeContent', hash })),
  };
}
