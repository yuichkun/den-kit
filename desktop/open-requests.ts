// The files the person opens with den-kit from their system, such as a work file they double-click. macOS
// names each one in `open-file`; elsewhere they are arguments of a start. den-kit takes one at a time: until
// the page has finished with it, any other is refused, and only its name is kept, for the page to say so.
// The page never gets a path and cannot ask for one: it gets the file's name, and an ID that reads it once.
import { randomUUID } from 'node:crypto';
import { open, stat } from 'node:fs/promises';
import { basename, resolve } from 'node:path';
import type { OpenedContents } from '../src/host/index.ts';
import type { OpenedNews } from './page/api.ts';

/** How much of a file is read at once, so that a read the page gave up on ends early. */
const CHUNK = 16 * 1024 * 1024;

type State =
  | { is: 'free' }
  /** Taken, and the page does not know of it yet: it may still be starting. */
  | { is: 'waiting'; path: string }
  /** The page has its name and ID. */
  | { is: 'given'; path: string; id: string }
  /** The page has asked for its contents, which it can do once. */
  | { is: 'read'; path: string; id: string };

/** A file's name as it is written: macOS splits the letters of a path from the marks on them, such as グ into two. */
const nameOf = (path: string) => basename(path).normalize('NFC');

/** The work files among the arguments of a start in the folder `cwd`. */
export const workFilesIn = (args: readonly string[], cwd: string): string[] =>
  args.filter(arg => !arg.startsWith('-') && /\.denkit$/i.test(arg)).map(arg => resolve(cwd, arg));

export class OpenRequests {
  #state: State = { is: 'free' };
  #refused: string[] = [];
  readonly #changed: () => void;

  /** `changed` tells the page to ask for the news. */
  constructor(changed: () => void) {
    this.#changed = changed;
  }

  /** The person opens the file at `path`. */
  open(path: string) {
    const state = this.#state;
    if (state.is === 'free') this.#state = { is: 'waiting', path };
    // Another double-click on the file that is already being opened asks for nothing new.
    else if (state.path === path) return;
    else this.#refused.push(nameOf(path));
    this.#changed();
  }

  /** A page starts. The one before it is gone, so a file it had not read yet waits for this one. */
  pageStarted() {
    const state = this.#state;
    if (state.is === 'given') this.#state = { is: 'waiting', path: state.path };
    else if (state.is === 'read') this.#state = { is: 'free' };
  }

  /** What the page has not been told yet: the file to open, and the names of the files refused since. */
  news(): OpenedNews {
    const refused = this.#refused.splice(0);
    const state = this.#state;
    if (state.is !== 'waiting') return { file: null, refused };
    const id = randomUUID();
    this.#state = { is: 'given', path: state.path, id };
    return { file: { id, name: nameOf(state.path) }, refused };
  }

  async read(value: unknown): Promise<OpenedContents> {
    const { id, maxBytes } = (value ?? {}) as { id?: unknown; maxBytes?: unknown };
    const state = this.#state;
    if (state.is !== 'given' || id !== state.id || typeof maxBytes !== 'number' || !(maxBytes > 0))
      throw new Error('Invalid read of an opened file.');
    const reading: State = { is: 'read', path: state.path, id: state.id };
    this.#state = reading;
    try {
      const stats = await stat(reading.path);
      if (!stats.isFile()) return { is: 'unreadable' };
      if (stats.size > maxBytes) return { is: 'too-large', bytes: stats.size };
      const file = await open(reading.path);
      try {
        // No more than this, even when the file grows while it is read.
        const bytes = new Uint8Array(stats.size);
        let at = 0;
        while (at < bytes.length) {
          const { bytesRead } = await file.read(bytes, at, Math.min(CHUNK, bytes.length - at), at);
          // The page finished with the file before its contents came: it gave up waiting.
          if (this.#state !== reading) return { is: 'unreadable' };
          if (!bytesRead) break;
          at += bytesRead;
        }
        return { is: 'read', bytes: at === bytes.length ? bytes : bytes.slice(0, at) };
      } finally {
        await file.close();
      }
    } catch {
      return { is: 'unreadable' };
    }
  }

  /** The page has finished with the file `id` names, whatever came of it: another can be opened. */
  done(id: unknown) {
    const state = this.#state;
    if ((state.is === 'given' || state.is === 'read') && state.id === id)
      this.#state = { is: 'free' };
  }
}
