// Disk names belong to BrowserPod. Keep only database names the runtime has
// actually created with the full storage key for this work.
import { diskKey } from '../desktop/page/browserpod.ts';
const records = 'den-kit:project-disk:';
export async function rememberDisk(work: string) {
  if (!indexedDB.databases) return;
  const key = diskKey(work);
  const names = (await indexedDB.databases()).flatMap(({ name }) =>
    name &&
    (name === key ||
      name.endsWith(':' + key) ||
      name.endsWith('/' + key) ||
      name.endsWith('-' + key))
      ? [name]
      : [],
  );
  if (names.length) localStorage.setItem(records + work, JSON.stringify(names));
}
export async function pruneDisk(work: string) {
  const raw = localStorage.getItem(records + work);
  if (!raw) return;
  const key = diskKey(work);
  const names: unknown = JSON.parse(raw);
  if (!Array.isArray(names)) return;
  for (const name of names) {
    if (
      typeof name !== 'string' ||
      !(
        name === key ||
        name.endsWith(':' + key) ||
        name.endsWith('/' + key) ||
        name.endsWith('-' + key)
      )
    )
      continue;
    await new Promise<void>((resolve, reject) => {
      const req = indexedDB.deleteDatabase(name);
      req.onsuccess = () => resolve();
      req.onerror = () => reject(req.error);
      req.onblocked = () => reject(new Error('The project disk is in use.'));
    });
  }
  localStorage.removeItem(records + work);
}
export function recordedDisks() {
  return Object.keys(localStorage)
    .filter(k => k.startsWith(records))
    .map(k => k.slice(records.length));
}
