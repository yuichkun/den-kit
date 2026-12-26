// Autosave keeps a moving work periodically and coalesces edits that settle sooner.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vite-plus/test';
import { KitSession, RECORD_PREFIX } from '../../../src/editor/session.ts';
import type { Host } from '../../../src/host/index.ts';
import * as persistence from '../../../src/work/persistence.ts';
import { starter } from '../../../src/work/starters.ts';

function session(deferAutosave = false, host?: Host) {
  const setItem = vi.fn<(key: string, value: string) => void>();
  const flush = vi.fn(async () => {});
  const kit = new KitSession({
    host,
    deferAutosave,
    storage: { getItem: () => null, setItem, removeItem() {}, flush },
    createWorker: () =>
      ({ postMessage() {}, terminate() {}, onmessage: null, onerror: null }) as never,
    engine: { setParam() {}, setAssets() {}, unload() {}, running: false } as never,
  });
  const save = vi.spyOn(kit, 'saveNow');
  const edit = (name: string) => {
    const result = kit.commit([{ op: 'setName', name }]);
    if (!result.ok) throw result.error;
  };
  const savedName = () => {
    const [key, value] = setItem.mock.lastCall!;
    expect(key).toBe(`${RECORD_PREFIX}work`);
    return JSON.parse(JSON.parse(value).text).name;
  };
  return { kit, save, setItem, edit, savedName, flush };
}

function withProject() {
  const s = session();
  const sync = vi.fn(async () => {});
  s.kit.pod = { flush: sync } as unknown as KitSession['pod'];
  return { ...s, sync };
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('autosave', () => {
  it('keeps an AI edit made during project sync without waiting for the debounce', async () => {
    const { kit, edit, savedName, sync } = withProject();
    edit('First');
    sync.mockImplementationOnce(async () => {
      expect(savedName()).toBe('First');
      const result = kit.commit([{ op: 'setName', name: 'Last' }], {
        author: { kind: 'ai-llm', take: 'test' },
      });
      expect(result.ok).toBe(true);
    });
    await kit.flush();
    expect(savedName()).toBe('Last');
  });

  it('reports a write refused during project sync and allows a retry', async () => {
    const { kit, edit, savedName, sync, flush } = withProject();
    edit('First');
    sync.mockImplementationOnce(async () => {
      edit('Last');
      await vi.advanceTimersByTimeAsync(250);
      expect(savedName()).toBe('Last');
      flush.mockRejectedValueOnce(new Error('Not saved'));
    });
    await expect(kit.flush()).rejects.toThrow('Not saved');
    await kit.flush();
    expect(savedName()).toBe('Last');
  });

  it('does not claim success if the work changes again during the final write', async () => {
    const { kit, edit, savedName, sync, flush } = withProject();
    sync.mockImplementationOnce(async () => {
      edit('During project sync');
      flush.mockImplementationOnce(async () => edit('During the write'));
    });
    await expect(kit.flush()).rejects.toThrow('The work changed while saving');
    await kit.flush();
    expect(savedName()).toBe('During the write');
  });

  it('reports a serialization failure even though no write reached storage', async () => {
    const { kit, edit, setItem, savedName, sync } = withProject();
    edit('First');
    await kit.flush();
    edit('Last');
    vi.spyOn(persistence, 'makeSaveRecord').mockImplementationOnce(() => {
      throw new RangeError('Invalid string length');
    });
    await expect(kit.flush()).rejects.toThrow('Not saved');
    expect(sync).toHaveBeenCalledTimes(2);
    expect(setItem).toHaveBeenCalledTimes(1);
    expect(savedName()).toBe('First');
    await kit.flush();
    expect(savedName()).toBe('Last');
  });

  it('isolates independent copies of a starter and refuses a conflicting hosted work', async () => {
    const request = vi.fn(async (_name: string, _options: unknown, grant: (lock: null) => void) =>
      grant(null),
    );
    vi.stubGlobal('navigator', { locks: { request } });
    const a = session(),
      b = session();
    const shared = session(false, { storage: { read: async () => null } } as unknown as Host);
    const work = starter('bass', a.kit.catalog);
    for (const { kit } of [a, b, shared]) kit.replace(work, 'Bass', false);
    await vi.advanceTimersByTimeAsync(250);
    expect(request).toHaveBeenCalledTimes(1);
    expect(request.mock.calls[0]![0]).toBe(`den-kit:work:${work.id}`);
    expect(shared.kit.refused.value).toBe('“Bass” is open in another den-kit window.');
    expect(shared.setItem).not.toHaveBeenCalled();
    for (const copy of [a, b]) {
      expect(copy.kit.refused.value).toBeNull();
      expect(copy.savedName()).toBe('Bass');
    }
  });

  it('keeps the first choice immediately and still coalesces later edits', () => {
    const { kit, edit, setItem, savedName } = session(true);
    edit('Bass');
    vi.advanceTimersByTime(2000);
    kit.saveNow();
    expect(setItem).not.toHaveBeenCalled();
    edit('Pad');
    kit.beginAutosave({ immediate: true });
    expect(setItem).toHaveBeenCalledTimes(1);
    expect(savedName()).toBe('Pad');
    edit('My Pad');
    vi.advanceTimersByTime(249);
    expect(setItem).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(1);
    expect(savedName()).toBe('My Pad');
    vi.advanceTimersByTime(2000);
    expect(setItem).toHaveBeenCalledTimes(2);
  });

  it('saves every two seconds while edits arrive every 100 ms, then keeps the final edit', () => {
    const { save, setItem, edit, savedName } = session();
    for (let window = 0; window < 2; window++) {
      for (let i = 0; i < 20; i++) {
        edit(`Edit ${window * 20 + i}`);
        vi.advanceTimersByTime(i === 19 ? 99 : 100);
        expect(save).toHaveBeenCalledTimes(window);
      }
      vi.advanceTimersByTime(1);
      expect(save).toHaveBeenCalledTimes(window + 1);
      expect(setItem).toHaveBeenCalledTimes(window + 1);
      expect(savedName()).toBe(`Edit ${window * 20 + 19}`);
    }
    edit('Final edit');
    vi.advanceTimersByTime(249);
    expect(save).toHaveBeenCalledTimes(2);
    vi.advanceTimersByTime(1);
    expect(save).toHaveBeenCalledTimes(3);
    expect(savedName()).toBe('Final edit');
    vi.advanceTimersByTime(2000);
    expect(save).toHaveBeenCalledTimes(3);
  });

  it('saves one edit once after 250 ms', () => {
    const { save, setItem, edit, savedName } = session();
    edit('One edit');
    vi.advanceTimersByTime(249);
    expect(save).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(save).toHaveBeenCalledTimes(1);
    expect(setItem).toHaveBeenCalledTimes(1);
    expect(savedName()).toBe('One edit');
    vi.advanceTimersByTime(4000);
    expect(save).toHaveBeenCalledTimes(1);
  });

  it('waits 250 ms from the last edit when a short burst settles', () => {
    const { save, edit, savedName } = session();
    edit('First edit');
    vi.advanceTimersByTime(200);
    edit('Second edit');
    vi.advanceTimersByTime(249);
    expect(save).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(save).toHaveBeenCalledTimes(1);
    expect(savedName()).toBe('Second edit');
    vi.advanceTimersByTime(2000);
    expect(save).toHaveBeenCalledTimes(1);
  });

  it('an immediate save cancels both deadlines and gives later edits their own two seconds', () => {
    const { kit, save, edit, savedName } = session();
    for (let i = 0; i < 18; i++) {
      edit(`Before save ${i}`);
      vi.advanceTimersByTime(100);
    }
    kit.saveNow();
    expect(save).toHaveBeenCalledTimes(1);
    expect(savedName()).toBe('Before save 17');
    for (let i = 0; i < 20; i++) {
      edit(`After save ${i}`);
      vi.advanceTimersByTime(i === 19 ? 99 : 100);
      expect(save).toHaveBeenCalledTimes(1);
    }
    vi.advanceTimersByTime(1);
    expect(save).toHaveBeenCalledTimes(2);
    expect(savedName()).toBe('After save 19');
    vi.advanceTimersByTime(2000);
    expect(save).toHaveBeenCalledTimes(2);
  });

  it('does not write a pending edit after the window is refused', () => {
    const { kit, setItem, edit } = session();
    edit('Pending edit');
    kit.refused.value = 'Already open in another window';
    vi.advanceTimersByTime(4000);
    expect(setItem).not.toHaveBeenCalled();
  });
});
