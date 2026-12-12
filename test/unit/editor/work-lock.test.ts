// One window per work (src/editor/work-lock.ts): the window holds the lock of the work
// it has open, and only that one, also when it opens works faster than the locks come.
import { afterEach, describe, expect, it, vi } from 'vite-plus/test';
import { WorkLock } from '../../../src/editor/work-lock.ts';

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
