// The page can remove only BrowserPod files and databases seen for a single work.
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

function opfs(files: string[], directories: string[] = []) {
  const entries = new Map([
    ...files.map(name => [name, 'file'] as const),
    ...directories.map(name => [name, 'directory'] as const),
  ]);
  const busy = new Set<string>();
  const missing = () => new DOMException('File not found', 'NotFoundError');
  const removeEntry = vi.fn(async (name: string, options?: FileSystemRemoveOptions) => {
    if (!entries.has(name)) throw missing();
    if (options?.recursive || entries.get(name) !== 'file') throw Error('Unsafe deletion');
    if (busy.has(name)) throw new DOMException('File in use', 'NoModificationAllowedError');
    entries.delete(name);
  });
  const root = {
    async getDirectoryHandle(name: string, options?: FileSystemGetDirectoryOptions) {
      if (name !== 'cheerpos' || options?.create) throw Error('Unexpected directory');
      return {
        async *values() {
          for (const [name, kind] of entries) yield { name, kind };
        },
        async getFileHandle(name: string) {
          if (!entries.has(name)) throw missing();
          if (entries.get(name) !== 'file')
            throw new DOMException('Not a file', 'TypeMismatchError');
          return { name, kind: 'file' };
        },
        removeEntry,
      };
    },
  };
  vi.stubGlobal('navigator', { storage: { getDirectory: async () => root } });
  return { entries, busy, removeEntry };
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

  it('recognizes the four BrowserPod disk files without claiming a related work or directory', async () => {
    const { local } = storage([]);
    const own = ['user', 'user-meta', 'node22_4.3.1', 'node22_4.3.1-meta'].map(
      suffix => 'den-kit-work-old-' + suffix,
    );
    const other = [
      'den-kit-work-older-user',
      'den-kit-work-old-user-user',
      'den-kit-work-x-den-kit-work-old-user',
      'den-kit-work-old-node22_4x3x1',
      'den-kit-work-old-user-meta-backup',
      'den-kit-work-old-unknown',
      'den-kit-records',
    ];
    const directory = 'den-kit-work-dir-user';
    const { entries, removeEntry } = opfs([...own, ...other], [directory]);
    await rememberDisk('old');
    await rememberDisk('old-user');
    await rememberDisk('dir');
    expect(recordedDisks()).toEqual(['old', 'old-user']);
    expect(JSON.parse(local['den-kit:project-disk:old'])).toEqual({
      databases: [],
      files: expect.arrayContaining(own),
    });
    const late = 'den-kit-work-old-node22_4.3.2';
    entries.set(late, 'file');
    await pruneDisk('old');
    expect(removeEntry).toHaveBeenCalledTimes(own.length);
    expect([...entries.keys()]).toEqual([...other, directory, late]);
    expect(recordedDisks()).toEqual(['old-user']);
  });

  it('retries a busy OPFS disk when some of its files have already gone', async () => {
    storage([]);
    const file = 'den-kit-work-old-user';
    const meta = file + '-meta';
    const { entries, busy } = opfs([file, meta]);
    await rememberDisk('old');
    entries.delete(meta);
    busy.add(file);
    await expect(pruneDisk('old')).rejects.toMatchObject({ name: 'NoModificationAllowedError' });
    expect(recordedDisks()).toEqual(['old']);
    expect(entries.has(file)).toBe(true);
    busy.clear();
    await pruneDisk('old');
    expect(entries.size).toBe(0);
    expect(recordedDisks()).toEqual([]);
  });

  it('does not delete a directory replacing a recorded file, or forget an inaccessible disk', async () => {
    storage([]);
    const name = 'den-kit-work-old-user';
    const { entries, removeEntry } = opfs([name]);
    await rememberDisk('old');
    entries.set(name, 'directory');
    await expect(pruneDisk('old')).rejects.toMatchObject({ name: 'TypeMismatchError' });
    expect(removeEntry).not.toHaveBeenCalled();
    expect(recordedDisks()).toEqual(['old']);
    vi.stubGlobal('navigator', {});
    await expect(pruneDisk('old')).rejects.toThrow('unavailable');
    expect(recordedDisks()).toEqual(['old']);
  });

  it('validates the entire record before deleting a file or database and accepts database-only arrays', async () => {
    const db = 'den-kit-work-old';
    const key = 'den-kit:project-disk:old';
    const { local, deleted } = storage([db]);
    const file = db + '-user';
    const { removeEntry } = opfs([file, 'den-kit-work-keep-user']);
    for (const record of [
      { databases: [db], files: [file, 'den-kit-work-keep-user'] },
      { databases: [db], files: [file, '../' + file] },
      { databases: [db, 'den-kit-work-keep'], files: [file] },
      [file],
    ]) {
      local[key] = JSON.stringify(record);
      await pruneDisk('old');
    }
    expect(removeEntry).not.toHaveBeenCalled();
    expect(deleted).toEqual([]);
    local[key] = JSON.stringify([db]);
    await pruneDisk('old');
    expect(deleted).toEqual([db]);
    expect(removeEntry).not.toHaveBeenCalled();
    expect(recordedDisks()).toEqual([]);
  });
});
