// The files the person opens with den-kit from their system, from the main process to the editor: one at a
// time, each read once, and the page never learns where they are.
import { mkdirSync, mkdtempSync, rmSync, truncateSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vite-plus/test';
import type { OpenedContents, OpenedFile } from '../../../src/host/index.ts';
import { OpenRequests, workFilesIn } from '../../../desktop/open-requests.ts';
import { desktopOpenedFiles } from '../../../desktop/page/opened-files.ts';

const MOST = 1000;
let folder: string;
beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), 'den-kit 作品 '));
});
afterEach(() => rmSync(folder, { recursive: true, force: true }));

/** Writes a file and returns its path. */
function file(name: string, contents = name): string {
  const path = join(folder, name);
  writeFileSync(path, contents);
  return path;
}

describe('one file at a time', () => {
  it('waits for the page, which is told its name once and never its path', async () => {
    const changed = vi.fn();
    const requests = new OpenRequests(changed);
    expect(requests.news()).toEqual({ file: null, refused: [] });
    requests.open(file('グラス の 音.denkit'));
    expect(changed).toHaveBeenCalledOnce();
    const news = requests.news();
    expect(news).toEqual({
      file: { id: expect.any(String), name: 'グラス の 音.denkit' },
      refused: [],
    });
    expect(JSON.stringify(news)).not.toContain(folder);
    expect(requests.news()).toEqual({ file: null, refused: [] });
  });

  it('names files as they are written when macOS splits their letters from the marks, and reads the path it was given', async () => {
    const requests = new OpenRequests(() => {});
    requests.open(file('グラス.denkit'.normalize('NFD'), 'contents'));
    requests.open(file('Café.denkit'.normalize('NFD')));
    const { file: given, refused } = requests.news();
    expect(given!.name).toBe('グラス.denkit'.normalize('NFC'));
    expect(refused).toEqual(['Café.denkit'.normalize('NFC')]);
    expect(await requests.read({ id: given!.id, maxBytes: MOST })).toMatchObject({ is: 'read' });
  });

  it('refuses another file until the page has finished with the first, and never opens it later', async () => {
    const changed = vi.fn();
    const requests = new OpenRequests(changed);
    requests.open(file('Glass.denkit'));
    // Before the page asks, while it asks the person, and while the contents are on their way.
    requests.open(file('Drums.denkit'));
    const first = requests.news();
    expect(first).toMatchObject({ file: { name: 'Glass.denkit' }, refused: ['Drums.denkit'] });
    requests.open(file('Pad.denkit'));
    expect(requests.news()).toEqual({ file: null, refused: ['Pad.denkit'] });
    await requests.read({ id: first.file!.id, maxBytes: MOST });
    requests.open(file('Bell.denkit'));
    expect(requests.news()).toEqual({ file: null, refused: ['Bell.denkit'] });
    expect(changed).toHaveBeenCalledTimes(4);

    requests.done(first.file!.id);
    expect(requests.news()).toEqual({ file: null, refused: [] });
    requests.open(join(folder, 'Drums.denkit'));
    expect(requests.news()).toMatchObject({ file: { name: 'Drums.denkit' }, refused: [] });
  });

  it('takes the file that is already being opened as the same request', async () => {
    const changed = vi.fn();
    const requests = new OpenRequests(changed);
    const path = file('Glass.denkit');
    requests.open(path);
    requests.open(path);
    const { file: given } = requests.news();
    requests.open(path);
    await requests.read({ id: given!.id, maxBytes: MOST });
    requests.open(path);
    expect(changed).toHaveBeenCalledOnce();
    expect(requests.news()).toEqual({ file: null, refused: [] });
    requests.done(given!.id);
    requests.open(path);
    expect(requests.news()).toMatchObject({ file: { name: 'Glass.denkit' } });
  });

  it('is finished only by the ID of the file that is being opened', () => {
    const requests = new OpenRequests(() => {});
    requests.open(file('Glass.denkit'));
    const old = requests.news().file!.id;
    requests.done(old);
    requests.open(file('Drums.denkit'));
    requests.done(old); // before the page knows of it
    expect(requests.news()).toMatchObject({ file: { name: 'Drums.denkit' } });
    requests.done(old);
    requests.done(undefined);
    requests.open(file('Pad.denkit'));
    expect(requests.news()).toEqual({ file: null, refused: ['Pad.denkit'] });
  });

  it('gives a page that starts again the file the one before it had not read, under another ID', async () => {
    const requests = new OpenRequests(() => {});
    requests.open(file('Glass.denkit'));
    requests.pageStarted();
    const before = requests.news().file!;
    requests.pageStarted();
    await expect(requests.read({ id: before.id, maxBytes: MOST })).rejects.toThrow('Invalid read');
    const after = requests.news().file!;
    expect(after).toEqual({ id: expect.not.stringMatching(before.id), name: 'Glass.denkit' });
    // Once it has been read, what the page did with it went away with the page.
    await requests.read({ id: after.id, maxBytes: MOST });
    requests.pageStarted();
    expect(requests.news()).toEqual({ file: null, refused: [] });
    requests.open(file('Drums.denkit'));
    expect(requests.news()).toMatchObject({ file: { name: 'Drums.denkit' }, refused: [] });
  });
});

describe('reading', () => {
  /** The requests with `path` given to the page, and what the page reads it with. */
  function given(path: string) {
    const requests = new OpenRequests(() => {});
    requests.open(path);
    const { id } = requests.news().file!;
    return { requests, id, read: (maxBytes = MOST) => requests.read({ id, maxBytes }) };
  }

  it('gives the contents once', async () => {
    const { read } = given(file('Glass.denkit', 'contents'));
    expect(await read()).toEqual({ is: 'read', bytes: new TextEncoder().encode('contents') });
    await expect(read()).rejects.toThrow('Invalid read');
  });

  it('gives only the file den-kit was opened with, and only with a size limit', async () => {
    const { requests, id, read } = given(file('Glass.denkit'));
    for (const request of [
      undefined,
      null,
      id,
      {},
      { id: file('Drums.denkit'), maxBytes: MOST },
      { id },
      { id, maxBytes: '1000' },
      { id, maxBytes: 0 },
      { id, maxBytes: NaN },
    ])
      await expect(requests.read(request)).rejects.toThrow('Invalid read');
    expect(await read()).toMatchObject({ is: 'read' });
    await expect(new OpenRequests(() => {}).read({ id, maxBytes: MOST })).rejects.toThrow();
  });

  it('reads nothing of a file above the limit', async () => {
    const path = file('Glass.denkit');
    truncateSync(path, MOST);
    expect(await given(path).read()).toMatchObject({ is: 'read' });
    truncateSync(path, MOST + 1);
    expect(await given(path).read()).toEqual({ is: 'too-large', bytes: MOST + 1 });
  });

  it('says that a file that is gone, or a folder, cannot be read', async () => {
    expect(await given(join(folder, 'Gone.denkit')).read()).toEqual({ is: 'unreadable' });
    mkdirSync(join(folder, 'Folder.denkit'));
    expect(await given(join(folder, 'Folder.denkit')).read()).toEqual({ is: 'unreadable' });
  });

  it('leaves the next file alone when the page stops waiting for this one', async () => {
    const { requests, id, read } = given(file('Glass.denkit'));
    const late = read();
    requests.done(id);
    requests.open(file('Drums.denkit'));
    const next = requests.news().file!;
    expect(await late).toEqual({ is: 'unreadable' });
    expect(next.name).toBe('Drums.denkit');
    expect(await requests.read({ id: next.id, maxBytes: MOST })).toMatchObject({ is: 'read' });
  });
});

describe('the arguments of a start', () => {
  it('names work files by their full path, wherever the start was', () => {
    const elsewhere = join(folder, 'elsewhere', 'Glass.denkit');
    expect(
      workFilesIn(
        [
          '/opt/den-kit/den-kit',
          '--allow-file-access-from-files',
          '--file=Pad.denkit',
          '/opt/den-kit/app',
          elsewhere,
          'グラス の 音.DENKIT',
          'notes.denkit.txt',
        ],
        folder,
      ),
    ).toEqual([elsewhere, join(folder, 'グラス の 音.DENKIT')]);
    expect(workFilesIn(['/opt/den-kit/den-kit', '--squirrel-firstrun'], folder)).toEqual([]);
  });
});

describe('the page', () => {
  /** The main process and the page, with what crosses between them copied as over IPC. */
  function app() {
    const signals = new Set<() => void>();
    const requests = new OpenRequests(() => {
      for (const signal of signals) signal();
    });
    const files = desktopOpenedFiles(
      {
        openedFiles: {
          news: async () => structuredClone(requests.news()),
          read: async (id, maxBytes) => structuredClone(await requests.read({ id, maxBytes })),
          done: async id => requests.done(id),
        },
      },
      listener => {
        signals.add(listener);
        return () => signals.delete(listener);
      },
    );
    return { requests, files };
  }
  /** What was sent has arrived. */
  const settled = () => new Promise(done => setTimeout(done));

  it('opens the file den-kit was started with, then the next one once the editor has finished', async () => {
    const { requests, files } = app();
    requests.open(file('Glass.denkit'));
    requests.open(file('Drums.denkit'));
    const opened: { file: OpenedFile; finish(): void }[] = [];
    const refused: string[] = [];
    const stop = files.onOpen({
      open: file => new Promise(finish => opened.push({ file, finish })),
      refused: name => refused.push(name),
    });
    await vi.waitFor(() => expect(refused).toEqual(['Drums.denkit']));
    expect(opened.map(({ file }) => file.name)).toEqual(['Glass.denkit']);
    const contents: OpenedContents = await opened[0]!.file.read(MOST);
    expect(contents).toEqual({ is: 'read', bytes: new TextEncoder().encode('Glass.denkit') });

    requests.open(file('Pad.denkit'));
    await vi.waitFor(() => expect(refused).toEqual(['Drums.denkit', 'Pad.denkit']));
    opened[0]!.finish();
    await settled();
    requests.open(join(folder, 'Drums.denkit'));
    await settled();
    expect(opened.map(({ file }) => file.name)).toEqual(['Glass.denkit', 'Drums.denkit']);
    expect(refused).toHaveLength(2);

    stop();
    opened[1]!.finish();
    await settled();
    requests.open(join(folder, 'Pad.denkit'));
    await settled();
    expect(opened).toHaveLength(2);
    expect(requests.news()).toMatchObject({ file: { name: 'Pad.denkit' } });
  });
});
