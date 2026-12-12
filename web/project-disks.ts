// Disk names belong to BrowserPod. Keep only database names the runtime has
// actually created with the full storage key for this work.
import { diskKey } from '../desktop/page/browserpod.ts';
const records = 'den-kit:project-disk:';

// Match from the first storage key, so an ID ending in another work's key
// cannot make a single database look like both disks.
function belongsTo(work: string, name: unknown): name is string {
  if (typeof name !== 'string' || !/^[A-Za-z0-9_-]{1,80}$/.test(work)) return false;
  const start = name.indexOf(diskKey(''));
  return (
    start >= 0 &&
    (start === 0 || ':/-'.includes(name[start - 1])) &&
    name.slice(start) === diskKey(work)
  );
}

export async function rememberDisk(work: string) {
  if (!indexedDB.databases) return;
  const names = (await indexedDB.databases()).flatMap(({ name }) =>
    belongsTo(work, name) ? [name] : [],
  );
  if (names.length) localStorage.setItem(records + work, JSON.stringify(names));
}

export async function pruneDisk(work: string) {
  const raw = localStorage.getItem(records + work);
  if (!raw) return;
  const names: unknown = JSON.parse(raw);
  if (!Array.isArray(names) || !names.every(name => belongsTo(work, name))) return;
  for (const name of names) {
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
