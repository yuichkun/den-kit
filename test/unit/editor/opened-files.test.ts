// A file the person opens with den-kit from their system: den-kit asks before it replaces a work, reads it
// inside the import, and is ready for another file whatever came of this one.
import { afterEach, describe, expect, it, vi } from 'vite-plus/test';
import { openedFiles } from '../../../src/editor/opened-files.ts';
import { KitSession } from '../../../src/editor/session.ts';
import type { OpenedContents, OpenedFile } from '../../../src/host/index.ts';
import { WORK_LIMITS } from '../../../src/work/files.ts';
import { emptyDocument } from '../../../src/work/schema.ts';
import { writeWorkFile } from '../../../src/work/work-file.ts';

afterEach(() => vi.useRealTimers());

/** An editor on the Bass starter, and what its shell does with a file it is to open. */
function editor(replaces = true) {
  const session = new KitSession({
    storage: null,
    createWorker: () => ({ postMessage() {}, terminate() {} }) as never,
    engine: { setParam() {}, setAssets() {}, unload() {}, running: false } as never,
  });
  session.restore('bass');
  const opened: boolean[] = [];
  const { state, listener } = openedFiles(session, {
    replaces: () => replaces,
    open: async file => void opened.push(await session.importWork(file)),
  });
  return {
    session,
    state,
    listener,
    opened,
    says: () => session.toasts.value.map(toast => toast.text),
    answer(open: boolean) {
      if (state.value.is !== 'asking') throw new Error(`Nothing is asked: ${state.value.is}`);
      state.value.answer(open);
    },
  };
}
const file = (name: string, read: OpenedFile['read']) => ({ name, read: vi.fn(read) });
const work = async (name: string): Promise<OpenedContents> => ({
  is: 'read',
  bytes: (await writeWorkFile(emptyDocument(name), async () => null)).bytes,
});
/** A read whose contents come when the test gives them. */
function slow() {
  let give!: (contents: OpenedContents) => void;
  const contents = new Promise<OpenedContents>(resolve => (give = resolve));
  return { read: () => contents, give };
}

describe('the question', () => {
  it('comes before the file is read, and Cancel keeps the work', async () => {
    const { session, state, listener, opened, answer } = editor();
    const before = session.doc.value;
    const glass = file('Glass.denkit', () => work('Glass'));
    const done = listener.open(glass);
    expect(state.value).toMatchObject({ is: 'asking', name: 'Glass.denkit' });
    answer(false);
    await done;
    expect(state.value).toEqual({ is: 'none' });
    expect(glass.read).not.toHaveBeenCalled();
    expect(opened).toEqual([]);
    expect(session.doc.value).toBe(before);
  });

  it('is followed by the import, which is over before another file is taken', async () => {
    const { session, state, listener, opened, answer } = editor();
    const { read, give } = slow();
    const glass = file('Glass.denkit', read);
    let finished = false;
    const done = listener.open(glass).then(() => (finished = true));
    answer(true);
    await vi.waitFor(() => expect(session.importProgress.value).toBe('Reading the work file…'));
    expect(state.value).toEqual({ is: 'opening' });
    give(await work('Glass'));
    await done;
    expect(finished).toBe(true);
    expect(glass.read).toHaveBeenCalledExactlyOnceWith(2 * WORK_LIMITS.workBytes);
    expect(opened).toEqual([true]);
    expect(session.doc.value.name).toBe('Glass');
    expect(state.value).toEqual({ is: 'none' });
    session.undo();
    expect(session.doc.value.name).toBe('Bass');
  });

  it('is not asked when there is no work to replace', async () => {
    const { session, listener, opened } = editor(false);
    await listener.open(file('Glass.denkit', () => work('Glass')));
    expect(opened).toEqual([true]);
    expect(session.doc.value.name).toBe('Glass');
  });
});

describe('one file at a time', () => {
  it('refuses the file, unread, while another is imported from the menu', async () => {
    const { session, state, listener, opened, says } = editor();
    const { read, give } = slow();
    const chosen = session.importWork(file('Chosen.denkit', read));
    const glass = file('Glass.denkit', () => work('Glass'));
    await listener.open(glass);
    expect(state.value).toEqual({ is: 'none' });
    expect(glass.read).not.toHaveBeenCalled();
    expect(says()).toEqual(['Glass.denkit wasn’t opened. Please try again.']);
    give(await work('Chosen'));
    expect(await chosen).toBe(true);
    expect(session.doc.value.name).toBe('Chosen');
    expect(opened).toEqual([]);
  });

  it('keeps a work the person went back to while the file was read', async () => {
    const { session, listener, opened, says } = editor(false);
    session.loadStarter('pad');
    const { read, give } = slow();
    const done = listener.open(file('Glass.denkit', read));
    session.undo();
    give(await work('Glass'));
    await done;
    expect(opened).toEqual([false]);
    expect(session.doc.value.name).toBe('Bass');
    expect(says().at(-1)).toMatch(/another work was opened while it was read/);
  });

  it('checks for typing when the file is ready, including edits made during the read', async () => {
    const { session, listener, opened } = editor(false);
    const before = session.doc.value;
    const { read, give } = slow();
    const done = listener.open(file('Glass.denkit', read));
    session.canLeave = () => false;
    give(await work('Glass'));
    await done;
    expect(opened).toEqual([false]);
    expect(session.doc.value).toBe(before);
    expect(session.importing.value).toBe(false);
    expect(session.history.canUndo).toBe(false);
  });
});

describe('a file that cannot be opened', () => {
  it('says why, keeps the work, and leaves den-kit ready for the next one', async () => {
    const { session, state, listener, opened, says } = editor(false);
    const before = session.doc.value;
    const text = new TextEncoder().encode('not a den-kit work, only some text');
    await listener.open(file('Notes.denkit', async () => ({ is: 'read', bytes: text })));
    expect(says().at(-1)).toMatch(/^Import refused: This is not a den-kit work file/);
    await expect(
      listener.open(file('Gone.denkit', async () => ({ is: 'unreadable' }))),
    ).rejects.toThrow('den-kit could not read Gone.denkit. Check the file and try again.');
    expect(session.doc.value).toBe(before);
    expect(state.value).toEqual({ is: 'none' });
    await listener.open(file('Glass.denkit', () => work('Glass')));
    expect(opened).toEqual([false, true]);
    expect(session.doc.value.name).toBe('Glass');
  });

  it('is refused, and recorded, like a chosen file when it is too large', async () => {
    const { session, listener, opened, says } = editor(false);
    const event = vi.fn();
    // The starter's scheduled compile can begin while this recorder is installed.
    session.usage = { event, timed: () => () => ({}) } as never;
    const bytes = 2 * WORK_LIMITS.workBytes + 1;
    await listener.open(file('Huge.denkit', async () => ({ is: 'too-large', bytes })));
    expect(opened).toEqual([false]);
    const chosen = { name: 'Huge.denkit', size: bytes, arrayBuffer: vi.fn() };
    expect(await session.importWork(chosen as never)).toBe(false);
    expect(chosen.arrayBuffer).not.toHaveBeenCalled();
    const text = 'Import refused: Huge.denkit is larger than a work file can be.';
    expect(says()).toEqual([text, text]);
    const record = ['work.import', { ok: false, reason: 'too-large', bytes }];
    expect(event.mock.calls).toEqual([record, record]);
  });

  it('stops waiting for contents that do not come, and ignores them when they do', async () => {
    vi.useFakeTimers();
    const { session, state, listener, opened, says } = editor(false);
    const { read, give } = slow();
    const done = listener.open(file('Slow.denkit', read));
    await vi.advanceTimersByTimeAsync(120_000);
    await done;
    expect(says()).toEqual([
      'Import timed out. Your work is still open. Check the file and try again.',
    ]);
    expect(session.importing.value).toBe(false);
    expect(state.value).toEqual({ is: 'none' });
    await listener.open(file('Glass.denkit', () => work('Glass')));
    give(await work('Slow'));
    await vi.advanceTimersByTimeAsync(1000);
    expect(opened).toEqual([false, true]);
    expect(session.doc.value.name).toBe('Glass');
  });
});
