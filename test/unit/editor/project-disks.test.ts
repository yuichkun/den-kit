// BrowserPod owns its database names. The page can remove only names seen for a single work.
import { afterEach, describe, expect, it, vi } from 'vite-plus/test';
import { pruneDisk, recordedDisks, rememberDisk } from '../../../web/project-disks.ts';

afterEach(() => vi.unstubAllGlobals());

function storage(names: string[]) {
  const deleted: string[] = [];
  const local: Record<string, string> = {};
  Object.assign(local, {
    getItem: (key: string) => local[key] ?? null,
    setItem: (key: string, value: string) => (local[key] = value),
    removeItem: (key: string) => delete local[key],
  });
  vi.stubGlobal('localStorage', local);
  const indexed = {
    databases: async () => names.map(name => ({ name })),
    deleteDatabase(name: string) {
      const request = { onsuccess() {}, onblocked() {} };
      queueMicrotask(() => {
        if (busy.has(name)) request.onblocked();
        else {
          deleted.push(name);
          request.onsuccess();
        }
      });
      return request;
    },
  };
  const busy = new Set<string>();
  vi.stubGlobal('indexedDB', indexed);
  return { local, deleted, busy };
}

describe('recorded project disks', () => {
  it('collects only a recorded full storage key, even when another work ends with it', async () => {
    const other = 'den-kit-work-x-den-kit-work-old';
    const own = [
      'den-kit-work-old',
      'pod:den-kit-work-old',
      'pod/den-kit-work-old',
      'pod-den-kit-work-old',
    ];
    const { deleted } = storage([...own, other, 'den-kit-work-older', 'den-kit-records']);
    await rememberDisk('old');
    await rememberDisk('x-den-kit-work-old');
    await rememberDisk('missing');
    expect(recordedDisks()).toEqual(['old', 'x-den-kit-work-old']);
    await pruneDisk('old');
    expect(deleted).toEqual(own);
    expect(recordedDisks()).toEqual(['x-den-kit-work-old']);
  });

  it('does not remove unrecorded or mismatched databases, and retries a blocked disk later', async () => {
    const db = 'den-kit-work-old';
    const { deleted, busy, local } = storage([db]);
    await pruneDisk('old');
    local['den-kit:project-disk:old'] = JSON.stringify([db, 'den-kit-work-keep']);
    await pruneDisk('old');
    await rememberDisk('old');
    busy.add(db);
    await expect(pruneDisk('old')).rejects.toThrow('in use');
    expect(recordedDisks()).toEqual(['old']);
    expect(deleted).toEqual([]);
    busy.clear();
    await pruneDisk('old');
    expect(deleted).toEqual([db]);
    expect(recordedDisks()).toEqual([]);
  });
});
