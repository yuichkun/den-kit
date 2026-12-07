// The Storage of the development host's page: records in localStorage, the contents
// of work files in IndexedDB. A content the database refuses is not reported as kept,
// and the contents kept can be listed and removed.
import { describe, expect, it } from 'vite-plus/test';
import { browserStorage } from '../../../desktop/page/storage.ts';

/** A localStorage of its own. */
function records(): globalThis.Storage {
  const data = new Map<string, string>();
  return {
    get length() {
      return data.size;
    },
    key: i => [...data.keys()][i] ?? null,
    getItem: key => data.get(key) ?? null,
    setItem: (key, value) => void data.set(key, value),
    removeItem: key => void data.delete(key),
    clear: () => data.clear(),
  };
}

/** An IndexedDB with one object store whose writes fail while `full()` says so. */
function database(full: () => boolean) {
  const data = new Map<string, unknown>();
  type Handlers = Record<string, ((...args: unknown[]) => void) | null | unknown>;
  const later = (fn: () => void) => setTimeout(fn, 0);
  const db = {
    transaction() {
      const tx: Handlers = { error: null };
      const end = (ok: boolean) =>
        later(() => {
          if (ok) (tx.oncomplete as (() => void) | undefined)?.();
          else {
            // As Chromium raises it: a QuotaExceededError with no message.
            tx.error = new DOMException('', 'QuotaExceededError');
            (tx.onerror as (() => void) | undefined)?.();
            (tx.onabort as (() => void) | undefined)?.();
          }
        });
      tx.objectStore = () => ({
        get(key: string) {
          const r: Handlers = {};
          later(() => {
            r.result = data.get(key);
            (r.onsuccess as (() => void) | undefined)?.();
            end(true);
          });
          return r;
        },
        getAllKeys() {
          const r: Handlers = {};
          later(() => {
            r.result = [...data.keys()];
            (r.onsuccess as (() => void) | undefined)?.();
            end(true);
          });
          return r;
        },
        delete(key: string) {
          const r: Handlers = {};
          later(() => {
            data.delete(key);
            (r.onsuccess as (() => void) | undefined)?.();
            end(true);
          });
          return r;
        },
        put(value: unknown, key: string) {
          const r: Handlers = {};
          const ok = !full();
          later(() => {
            if (ok) {
              data.set(key, value);
              (r.onsuccess as (() => void) | undefined)?.();
            } else {
              r.error = new DOMException('', 'QuotaExceededError');
              (r.onerror as (() => void) | undefined)?.();
            }
            end(ok);
          });
          return r;
        },
      });
      return tx;
    },
  };
  return {
    open() {
      const r: Handlers = { result: db };
      later(() => (r.onsuccess as (() => void) | undefined)?.());
      return r;
    },
  } as unknown as IDBFactory;
}

describe("the development host's storage", () => {
  it('a content the database refuses is not reported as kept; once it is kept, another page reads it', async () => {
    let full = true;
    const factory = database(() => full);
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

  it('lists the contents it keeps and removes one, with IndexedDB and in memory without it', async () => {
    for (const factory of [database(() => false), null]) {
      const storage = browserStorage(records(), factory);
      await storage.writeContent('sha256-a', new Uint8Array([1]));
      await storage.writeContent('sha256-b', new Uint8Array([2]));
      expect((await storage.listContents()).sort()).toEqual(['sha256-a', 'sha256-b']);
      await storage.removeContent('sha256-a');
      expect(await storage.listContents()).toEqual(['sha256-b']);
      expect(await storage.readContent('sha256-a')).toBeNull();
      expect(await storage.readContent('sha256-b')).toEqual(new Uint8Array([2]));
    }
  });
});
