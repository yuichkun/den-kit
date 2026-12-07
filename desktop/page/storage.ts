// The Storage interface (src/host) in the page. In a browser (the dev host):
// records and the contents of work files in IndexedDB, kept in the window's own
// profile on disk, so a work may be as large as the work limits allow. A record
// an earlier den-kit kept in localStorage moves to IndexedDB when it is first
// read. Without IndexedDB (a private window) records stay in localStorage and
// contents in memory. In the desktop app: the main process's files in the app's
// data folder (desktop/storage.ts).
import type { Storage } from '../../src/host/index.ts';
import type { DesktopAPI } from './api.ts';

const DB = 'den-kit-contents',
  STORE = 'contents';
/** Records have a database of their own: neither database waits for the other to change its version. */
const RECORDS_DB = 'den-kit-records',
  RECORDS = 'records';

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
 * record saved as the page goes away (pagehide, a reload) is kept. A record found only in
 * localStorage moves here when it is read, in the transaction that reads it, so a write that
 * comes later always wins.
 */
function idbRecords(
  db: IDBDatabase,
  store: globalThis.Storage,
): Pick<Storage, 'read' | 'write' | 'remove' | 'keys'> {
  const forget = (key: string) => {
    try {
      store.removeItem(key);
    } catch {
      /* the copy in localStorage is older than the one here, which is read first */
    }
  };
  const records = (mode: IDBTransactionMode) => {
    const tx = db.transaction(RECORDS, mode);
    return { tx, records: tx.objectStore(RECORDS) };
  };
  return {
    async read(key) {
      const { tx, records: s } = records('readwrite');
      const done = kept(tx);
      let value: string | null = null;
      const get = s.get(key);
      get.onsuccess = () => {
        if (typeof get.result === 'string') value = get.result;
        else {
          value = store.getItem(key);
          if (value !== null) s.put(value, key);
        }
      };
      await done;
      forget(key);
      return value;
    },
    async write(key, value) {
      const { tx, records: s } = records('readwrite');
      const done = kept(tx);
      s.put(value, key);
      tx.commit?.();
      await done;
      forget(key);
    },
    async remove(key) {
      const { tx, records: s } = records('readwrite');
      const done = kept(tx);
      s.delete(key);
      tx.commit?.();
      await done;
      forget(key);
    },
    async keys(prefix) {
      const { tx, records: s } = records('readonly');
      const done = kept(tx);
      const all = s.getAllKeys();
      await done;
      const found = new Set(
        all.result.filter(
          (key): key is string => typeof key === 'string' && key.startsWith(prefix),
        ),
      );
      // Records not moved yet.
      for (let i = 0; i < store.length; i++) {
        const key = store.key(i);
        if (key?.startsWith(prefix)) found.add(key);
      }
      return [...found];
    },
  };
}

/** Records in localStorage, where IndexedDB cannot be opened. */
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
): Storage {
  const db = openDatabase(factory, DB, STORE);
  const records = openDatabase(factory, RECORDS_DB, RECORDS).then(d =>
    d ? idbRecords(d, store) : localRecords(store),
  );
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
      // Without IndexedDB (a private window) contents stay in memory, as the header says.
      if (d)
        await new Promise<void>((resolve, reject) => {
          const failed = (error: unknown) =>
            reject(error instanceof Error ? error : new Error('The file could not be kept.'));
          try {
            const tx = d.transaction(STORE, 'readwrite');
            tx.objectStore(STORE).put(new Blob([bytes as BlobPart]), hash);
            // Kept once the transaction completes; a full disk aborts it.
            tx.oncomplete = () => resolve();
            tx.onerror = () => failed(tx.error);
            tx.onabort = () => failed(tx.error);
          } catch (error) {
            failed(error);
          }
        });
      memory.set(hash, bytes);
    },
  };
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
  };
}
