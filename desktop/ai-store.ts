// Only a sealed credential is part of a saved route. Publish changes with a rename
// so a failed write preserves the previously selected model and its credentials.
import { mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { randomUUID } from 'node:crypto';
import { emptyRoutes, type RouteState } from '../bridge/pi/host.ts';

export function readState<T>(path: string, initial: () => T): T {
  try {
    return JSON.parse(readFileSync(path, 'utf8')) as T;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return initial();
    throw Error('Could not read the saved AI settings.');
  }
}
export function writeState(path: string, value: unknown) {
  mkdirSync(dirname(path), { mode: 0o700, recursive: true });
  const tmp = path + '.' + randomUUID() + '.tmp';
  try {
    writeFileSync(tmp, JSON.stringify(value), { mode: 0o600, flag: 'wx' });
    renameSync(tmp, path);
  } finally {
    try {
      unlinkSync(tmp);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
    }
  }
}
export function readRoutes(path: string): RouteState {
  const state = readState(path, emptyRoutes);
  if (
    !state ||
    typeof state.enabled !== 'object' ||
    !state.enabled ||
    (state.using !== null && !Object.hasOwn(state.enabled, state.using))
  )
    throw Error('Could not read the saved connections.');
  return state;
}
