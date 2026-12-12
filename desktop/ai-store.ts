// Only a sealed credential is part of a saved route. Publish changes with a rename
// so a failed write preserves the previously selected model and its credentials.
import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { emptyRoutes, type HostSetup, type RouteState, type SavedWay } from '../bridge/pi/host.ts';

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
  } catch (error) {
    try {
      unlinkSync(tmp);
    } catch {
      /* Preserve the original write error. */
    }
    throw error;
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

// Store only which connection last used a conversation. Forgetting its directory
// forgets the choice too. An unknown owner always needs a decision to share.
export function conversationAccess(
  directory: string,
  choose: (destination: string) => Promise<'continue' | 'new' | 'cancel'>,
): Pick<HostSetup, 'history' | 'remember'> {
  const owner = (route: string, way: SavedWay) =>
    [route, way.owner ?? way.accountLabel ?? ''].join('/');
  const path = (thread: string) =>
    /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(thread)
      ? join(directory, thread, 'connection.json')
      : null;
  return {
    async history(thread, route, way, destination) {
      const file = path(thread);
      if (!file || !existsSync(dirname(file))) return 'new';
      let previous: string | null = null;
      try {
        previous = readState<string | null>(file, () => null);
      } catch {
        // A missing or unreadable marker cannot grant permission.
      }
      if (previous === owner(route, way)) return 'continue';
      const choice = await choose(destination);
      // If storing the next owner fails, the earlier one must also ask again.
      if (choice === 'continue' && existsSync(file)) unlinkSync(file);
      return choice;
    },
    remember(thread, route, way) {
      const file = path(thread);
      if (!file) return;
      try {
        writeState(file, owner(route, way));
      } catch {
        // Without a marker the next request asks for permission again.
      }
    },
  };
}
