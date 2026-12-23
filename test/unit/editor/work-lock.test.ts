// One window per work (src/editor/work-lock.ts): the window holds the lock of the work
// it has open, and only that one, also when it opens works faster than the locks come.
import { afterEach, describe, expect, it, vi } from 'vite-plus/test';
import { ref, shallowRef } from 'vue';
import { availability, type Feature } from '../../../src/host/availability.ts';
import type { Host } from '../../../src/host/index.ts';
import { emptyDocument } from '../../../src/work/schema.ts';
import { pruneWorkState, WorkLock } from '../../../src/editor/work-lock.ts';

/** Web Locks that grant each request when the test says so; `held` is what this window holds. */
function locks() {
  const held = new Set<string>();
  const pending: Array<{ name: string; grant: () => void }> = [];
  vi.stubGlobal('navigator', {
    locks: {
      request(name: string, _options: unknown, callback: (lock: unknown) => Promise<void> | null) {
        return new Promise<void>(done => {
          pending.push({
            name,
            grant: () => {
              held.add(name);
              const kept = callback({ name });
              void Promise.resolve(kept).then(() => {
                held.delete(name);
                done();
              });
            },
          });
        });
      },
    },
  });
  return { held, pending };
}
const tick = () => new Promise(r => setTimeout(r, 0));

afterEach(() => vi.unstubAllGlobals());

describe('the lock of the open work', () => {
  it('is the only one held when the window goes back to a work before the other work’s lock came', async () => {
    const l = locks();
    const lock = new WorkLock();
    const a = lock.claim('a');
    l.pending.shift()!.grant();
    expect(await a).toBe(true);
    const b = lock.claim('b'); // another work opens…
    expect(await lock.claim('a')).toBe(true); // …and undo goes back before b's lock came
    l.pending.shift()!.grant();
    await b;
    await tick();
    expect([...l.held]).toEqual(['den-kit:work:a']);
  });

  it('moves to the work opened last', async () => {
    const l = locks();
    const lock = new WorkLock();
    const a = lock.claim('a');
    l.pending.shift()!.grant();
    await a;
    const b = lock.claim('b');
    const c = lock.claim('c');
    for (const p of l.pending.splice(0)) p.grant();
    await Promise.all([b, c]);
    await tick();
    expect([...l.held]).toEqual(['den-kit:work:c']);
  });
});

it('releases a work lock granted after startup timed out', async () => {
  const l = locks();
  const lock = new WorkLock();
  const pending = lock.claim('late');
  lock.release();
  l.pending.shift()!.grant();
  await pending;
  await tick();
  expect(l.held.size).toBe(0);
});

function startup() {
  const records = new Map<string, string>();
  const disks = new Set<string>();
  const busy = new Set<string>();
  const forgotten: string[] = [];
  const state = ref({ connection: 'online' });
  const session = {
    loadEpoch: ref(1),
    doc: shallowRef({ ...emptyDocument(), id: 'saved' }),
    feature: <F extends Feature>(feature: F) =>
      availability(feature, {
        host,
        browser: { videoFile: 'unknown', elementCapture: false },
        account: [],
      }),
  };
  const ai = {
    state,
    llmForget: async (thread: string) => {
      forgotten.push(thread);
    },
  };
  const host = {
    ai,
    storage: {
      keys: async (prefix: string) => [...records.keys()].filter(k => k.startsWith(prefix)),
      read: async (key: string) => records.get(key) ?? null,
      remove: async (key: string) => {
        records.delete(key);
      },
    },
    workspace: {
      kind: 'fake',
      staleDisks: () => [...disks],
      removeDisk: async (id: string) => {
        if (busy.has('disk:' + id)) throw Error('Disk in use');
        disks.delete(id);
      },
    },
  } as unknown as Host;
  vi.stubGlobal('navigator', {
    locks: {
      request: async (name: string, _options: unknown, run: (lock: unknown) => Promise<void>) =>
        run(busy.has(name) ? null : { name }),
    },
  });
  const add = (id: string, thread = id) => {
    disks.add(id);
    records.set('den-kit:allowed:' + id, 'allowed');
    records.set('den-kit:built-parts:' + id, 'built');
    records.set('den-kit:conversation:' + id, thread);
  };
  add('saved');
  add('old');
  const prune = (saved: string | null = 'saved') => pruneWorkState(host, session, saved);
  return { records, disks, busy, forgotten, add, prune, ai, session };
}

describe('collecting abandoned work state at startup', () => {
  it('keeps the autosave and both kinds of locks, and removes only stale state', async () => {
    const { add, disks, records, busy, forgotten, prune } = startup();
    add('editor');
    add('pod');
    add('SAVED');
    add('invalid/key');
    add('blocked');
    busy.add('disk:blocked');
    busy.add('den-kit:work:editor');
    busy.add('den-kit:browserpod:pod');
    disks.add('disk-only');
    records.set('den-kit:built-parts:build-only', 'built');
    records.set('den-kit:conversation:chat-only', 'alone');
    records.set('den-kit:editor:my-parts', 'kept');
    const kept = [...records].filter(([k]) => !/:(old|build-only|chat-only)$/.test(k));
    await prune();
    expect([...records]).toEqual(kept);
    expect([...disks]).toEqual(['saved', 'editor', 'pod', 'SAVED', 'invalid/key', 'blocked']);
    expect(forgotten).toEqual(['old', 'alone']);
  });

  it('does nothing without a valid saved work or Web Locks', async () => {
    const { records, disks, forgotten, prune } = startup();
    const before = [...records];
    await prune(null);
    vi.stubGlobal('navigator', {});
    await prune();
    expect([...records]).toEqual(before);
    expect([...disks]).toEqual(['saved', 'old']);
    expect(forgotten).toEqual([]);
  });

  it('stops on a switch even after undo returns to the saved ID during the scan', async () => {
    const { records, disks, forgotten, prune, session } = startup();
    const before = [...records];
    const sweep = prune();
    session.loadEpoch.value += 2;
    await sweep;
    expect([...records]).toEqual(before);
    expect([...disks]).toEqual(['saved', 'old']);
    expect(forgotten).toEqual([]);
  });

  it('preserves shared conversations and retains a failed deletion for a later startup', async () => {
    const { add, records, ai, forgotten, prune } = startup();
    add('duplicate', 'saved');
    const forget = ai.llmForget;
    ai.llmForget = async () => {
      throw Error('Conversation is busy');
    };
    await prune();
    expect(records.get('den-kit:conversation:old')).toBe('old');
    ai.llmForget = forget;
    await prune();
    expect(forgotten).toEqual(['old']);
    expect(records.get('den-kit:conversation:saved')).toBe('saved');
    expect(records.get('den-kit:conversation:duplicate')).toBe('saved');
    expect(records.has('den-kit:conversation:old')).toBe(false);
  });

  it('waits for the local connection and the runtime before unlinking a thread', async () => {
    const { records, ai, prune } = startup();
    ai.state.value.connection = 'connecting';
    let finish!: () => void;
    ai.llmForget = vi.fn(() => new Promise<void>(resolve => (finish = resolve)));
    const sweep = prune();
    await tick();
    expect(ai.llmForget).not.toHaveBeenCalled();
    ai.state.value.connection = 'online';
    await tick();
    expect(ai.llmForget).toHaveBeenCalledWith('old');
    expect(records.get('den-kit:conversation:old')).toBe('old');
    finish();
    await sweep;
    expect(records.has('den-kit:conversation:old')).toBe(false);
  });
});
