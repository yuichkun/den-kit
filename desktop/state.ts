// Publish host settings with a rename so a failed write preserves the saved record.
import { mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { randomUUID } from 'node:crypto';

export function readState<T>(path: string, initial: () => T, failure: string): T {
  try {
    return JSON.parse(readFileSync(path, 'utf8')) as T;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return initial();
    throw Error(failure);
  }
}
export function writeState(path: string, value: unknown) {
  mkdirSync(dirname(path), { mode: 0o700, recursive: true });
  const tmp = path + '.' + randomUUID() + '.tmp';
  try {
    writeFileSync(tmp, JSON.stringify(value), { mode: 0o600, flag: 'wx' });
    renameSync(tmp, path);
  } catch (error) {
    try {
      unlinkSync(tmp);
    } catch {
      /* Preserve the original write error. */
    }
    throw error;
  }
}
