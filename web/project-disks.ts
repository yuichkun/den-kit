// BrowserPod can keep a disk in the origin-private file system or IndexedDB.
// Record only names observed after boot, then recheck ownership before removal.
import { diskKey } from '../desktop/page/browserpod.ts';

const records = 'den-kit:project-disk:';
const safeId = (work: string) => /^[A-Za-z0-9_-]{1,80}$/.test(work);

interface Disk {
  databases: string[];
  files: string[];
}

// Match from the first storage key, so an ID ending in another work's key
// cannot make a single database look like both disks.
function databaseFor(work: string, name: unknown): name is string {
  if (typeof name !== 'string') return false;
  const start = name.indexOf(diskKey(''));
  return (
    start >= 0 &&
    (start === 0 || ':/-'.includes(name[start - 1])) &&
    name.slice(start) === diskKey(work)
  );
}

// BrowserPod 4 stores separate user and Node images and their metadata.
// An unfamiliar layout stays on disk. Never remove a directory or a prefix.
function fileFor(work: string, name: unknown): name is string {
  const prefix = diskKey(work) + '-';
  return (
    typeof name === 'string' &&
    name.startsWith(prefix) &&
    /^(?:user|node\d+_\d+\.\d+\.\d+)(?:-meta)?$/.test(name.slice(prefix.length))
  );
}

async function diskDirectory() {
  if (!globalThis.navigator?.storage?.getDirectory) return null;
  const root = await navigator.storage.getDirectory();
  return root.getDirectoryHandle('cheerpos').catch(error => {
    if (error?.name === 'NotFoundError') return null;
    throw error;
  });
}

export async function rememberDisk(work: string) {
  if (!safeId(work)) return;
  const databases = ((await globalThis.indexedDB?.databases?.()) ?? []).flatMap(({ name }) =>
    databaseFor(work, name) ? [name] : [],
  );
  const files: string[] = [];
  const dir = await diskDirectory();
  if (dir) {
    const entries = dir as FileSystemDirectoryHandle & {
      values(): AsyncIterable<FileSystemHandle>;
    };
    for await (const entry of entries.values()) {
      if (entry.kind === 'file' && fileFor(work, entry.name)) files.push(entry.name);
    }
  }
  if (databases.length || files.length)
    localStorage.setItem(records + work, JSON.stringify({ databases, files }));
}

export async function pruneDisk(work: string) {
  if (!safeId(work)) return;
  const raw = localStorage.getItem(records + work);
  if (!raw) return;
  const record: unknown = JSON.parse(raw);
  if (!record || typeof record !== 'object') return;
  const { databases, files } = Array.isArray(record)
    ? { databases: record, files: [] }
    : (record as Partial<Disk>);
  if (
    !Array.isArray(databases) ||
    !databases.every(name => databaseFor(work, name)) ||
    !Array.isArray(files) ||
    !files.every(name => fileFor(work, name))
  )
    return;
  if (files.length) {
    if (!globalThis.navigator?.storage?.getDirectory)
      throw new Error('The project disk is unavailable.');
    const dir = await diskDirectory();
    if (dir) {
      for (const name of files) {
        try {
          // Require a file even if an empty directory has since taken its name.
          await dir.getFileHandle(name);
          await dir.removeEntry(name);
        } catch (error) {
          if ((error as DOMException)?.name !== 'NotFoundError') throw error;
        }
      }
    }
  }
  for (const name of databases) {
    await new Promise<void>((resolve, reject) => {
      const req = indexedDB.deleteDatabase(name);
      req.onsuccess = () => resolve();
      req.onerror = () => reject(req.error);
      req.onblocked = () => reject(new Error('The project disk is in use.'));
    });
  }
  if (localStorage.getItem(records + work) === raw) localStorage.removeItem(records + work);
}

export function recordedDisks() {
  return Object.keys(localStorage)
    .filter(k => k.startsWith(records))
    .map(k => k.slice(records.length));
}
