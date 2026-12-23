// The editor's records (the open work's record, the person's saved parts) live in
// the host's storage. The editor reads them all when it starts, so the session can
// open the last work before anything is drawn, and writes each change through at
// once; `flush` waits until every write has reached the host (before the app
// quits or restarts). A write the host refuses is said at once (`failed`), and
// `flush` fails while a record is not kept. A record the host has but could not
// give back is never written over, and no record is when the host could not say
// which it has: it stays as it was for the next start, and a change to it is said
// as not kept.
import type { Storage } from '../host/index.ts';
import type { StorageLike } from './session.ts';

export interface HostRecords extends StorageLike {
  /** Settles when every change so far has reached the host's storage; rejects while a record could not be kept. */
  flush(): Promise<void>;
  /** Read a key again (another window changed it); a change made here that is still on its way, or made during the read, stays. */
  refresh(key: string): Promise<void>;
  /** Settles once the changes to a key so far have reached the host's storage: true when its last change is kept. */
  kept(key: string): Promise<boolean>;
  /** Whether a record the host keeps could not be read, so it is left as it was. */
  unread(): boolean;
}

export async function hostRecords(
  storage: Storage,
  prefix: string,
  failed: (key: string) => void = () => undefined,
  signal?: AbortSignal,
): Promise<HostRecords> {
  const keptValues = new Map<string, string>();
  // Keys whose record the host has but could not give back; when it could not list them, every key.
  const unread = new Set<string>();
  let listed = true;
  let keys: string[] = [];
  try {
    keys = await storage.keys(prefix);
  } catch {
    listed = false;
  }
  for (const key of keys) {
    signal?.throwIfAborted();
    try {
      const value = await storage.read(key);
      if (value !== null) keptValues.set(key, value);
    } catch {
      unread.add(key);
    }
  }
  const held = (key: string) => !listed || unread.has(key);
  // The newest value of each key waits here until it is written; null removes it.
  const pending = new Map<string, string | null>();
  /** The key being written now. */
  let inFlight: { key: string; value: string | null } | undefined;
  /** How many times each key was changed here: a read that started before a change is older. */
  const changes = new Map<string, number>();
  /** Keys whose last change is not kept: the host refused it, or the key is held. */
  const unkept = new Set<string>();
  let writing: Promise<void> = Promise.resolve();
  const drain = () => {
    writing = writing.then(async () => {
      for (const [key, value] of pending) {
        pending.delete(key);
        inFlight = { key, value };
        try {
          if (value === null) {
            await storage.remove(key);
            keptValues.delete(key);
          } else {
            await storage.write(key, value);
            keptValues.set(key, value);
          }
          unkept.delete(key);
        } catch {
          unkept.add(key);
          failed(key);
        } finally {
          inFlight = undefined;
        }
      }
    });
    return writing;
  };
  const change = (key: string, value: string | null) => {
    changes.set(key, (changes.get(key) ?? 0) + 1);
    if (held(key)) {
      unkept.add(key);
      failed(key);
      return;
    }
    pending.set(key, value);
    void drain();
  };
  return {
    recordKeys: () => [...keptValues.keys()],
    getItem(key) {
      if (pending.has(key)) return pending.get(key)!;
      if (inFlight?.key === key) return inFlight.value;
      return keptValues.get(key) ?? null;
    },
    setItem(key, value) {
      change(key, value);
    },
    removeItem(key) {
      change(key, null);
    },
    flush: async () => {
      while (pending.size) await drain();
      await writing;
      if (unkept.size) throw new Error(`Not saved: ${[...unkept].join(', ')}.`);
    },
    async kept(key) {
      while (pending.has(key)) await drain();
      await writing;
      return !unkept.has(key);
    },
    async refresh(key) {
      if (pending.has(key) || inFlight?.key === key) return;
      const before = changes.get(key);
      let value: string | null;
      try {
        value = await storage.read(key);
      } catch {
        return; // a read that fails says nothing about the record: what was read before stays
      }
      if (changes.get(key) !== before) return; // changed here while it was read: that change stays
      if (value === null) keptValues.delete(key);
      else keptValues.set(key, value);
      // Read now: what is in memory is what the host keeps.
      if (listed && unread.delete(key)) unkept.delete(key);
    },
    unread: () => !listed || unread.size > 0,
  };
}
