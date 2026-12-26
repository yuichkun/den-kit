// The desktop save dialog, the page's side of its channel, and real writes in an isolated folder.
import { EventEmitter } from 'node:events';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { open, rename } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { BrowserWindow, Session } from 'electron';
import { afterEach, beforeEach, expect, it, vi } from 'vite-plus/test';
import { listenForSaves } from '../../../desktop/download.ts';
import { APP_ORIGIN } from '../../../desktop/renderer-server.ts';

const { pick, message, listen } = vi.hoisted(() => ({
  pick: vi.fn(),
  message: vi.fn(),
  listen: vi.fn(),
}));
vi.mock('electron', () => ({
  app: { getPath: () => 'Documents' },
  dialog: { showSaveDialog: pick, showMessageBox: message },
  ipcMain: { on: listen },
}));
vi.mock('node:fs/promises', { spy: true });

const window = { isDestroyed: () => false } as BrowserWindow;
const trusted = vi.fn(() => window);
let folder: string;
let session: EventEmitter;
beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), 'den-kit-save-'));
  session = new EventEmitter();
  listenForSaves(session as Session, trusted);
  message.mockResolvedValue({ response: 1 });
});
afterEach(() => {
  rmSync(folder, { recursive: true, force: true });
  vi.clearAllMocks();
});

const appBlob = `blob:${APP_ORIGIN}/example`;
it.each([
  [appBlob, false],
  [appBlob, true],
  ['blob:http://example.localhost:5247/example', true],
  ['blob:http://127.0.0.1/example', true],
  ['blob:null/example', true],
  [`${APP_ORIGIN}/example`, true],
  ['https://example.test/example', true],
  ['data:text/plain,example', true],
  ['', true],
] as const)('blocks a browser download of %j (from app window: %s)', (url, fromAppWindow) => {
  const event = { preventDefault: vi.fn() };
  session.emit('will-download', event, { getURL: () => url }, fromAppWindow ? window : null);
  expect(event.preventDefault).toHaveBeenCalledOnce();
  expect(pick).not.toHaveBeenCalled();
});

const content = Uint8Array.of(10, 20, 30, 40);
function save(name: string, bytes: Uint8Array = content) {
  const read = vi.fn((start: number, end: number) => bytes.subarray(start, end));
  const port = new EventEmitter();
  let finish!: (result: unknown) => void;
  const result = new Promise<unknown>(resolve => {
    finish = resolve;
  });
  const send = (request: { start: number; end: number } | string | null) => {
    if (typeof request === 'string' || request === null) return finish(request);
    queueMicrotask(() => port.emit('message', { data: read(request.start, request.end) }));
  };
  Object.assign(port, { start() {}, postMessage: send, close: () => finish('closed') });
  const [channel, receive] = listen.mock.calls[0]!;
  expect(channel).toBe('den-kit:save-file');
  receive({ ports: [port] }, { name, size: bytes.length });
  return { result, read, port };
}
function choose(name: string) {
  const path = join(folder, name);
  pick.mockResolvedValueOnce({ canceled: false, filePath: path });
  return path;
}

it('refuses requests outside the editor and names that try to set a path', async () => {
  trusted.mockImplementationOnce(() => {
    throw new Error('Wrong frame.');
  });
  expect(await save('Bass.denkit').result).toBe('closed');
  for (const name of ['../Bass.denkit', '..\\Bass.wav', 'C:Drums.mp4', 'Other.exe'])
    expect(await save(name).result).toBeNull();
  expect(pick).not.toHaveBeenCalled();
  expect(message).not.toHaveBeenCalled();
});

it.each([
  'example.denkit',
  'Autosave-123.denkit',
  'Autosave-123.txt',
  'my-parts.denkit-parts.json',
  'Bass.wav',
  'Bass.mp4',
])('offers the save dialog for %s and writes only to the chosen folder', async name => {
  const path = choose(name);
  expect(await save(name).result).toBe('saved');
  expect(pick).toHaveBeenCalledWith(
    window,
    expect.objectContaining({
      title: /\.(wav|mp4)$/.test(name) ? 'Save recording' : 'Export den-kit work',
      defaultPath: join('Documents', name),
    }),
  );
  expect(readdirSync(folder)).toEqual([name]);
  expect([...readFileSync(path)]).toEqual([...content]);
  expect(message).not.toHaveBeenCalled();
});

it('cancels quietly before reading any bytes', async () => {
  pick.mockResolvedValueOnce({ canceled: true });
  const { result, read } = save('Bass.denkit');
  expect(await result).toBe('canceled');
  expect(read).not.toHaveBeenCalled();
  expect(message).not.toHaveBeenCalled();
  expect(readdirSync(folder)).toEqual([]);
});

/** Fail a real write after two bytes without filling any disk. */
function outOfSpace() {
  vi.mocked(open).mockImplementationOnce(async (...args) => {
    const fs = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises');
    const file = await fs.open(...args);
    const write = file.writeFile.bind(file);
    vi.spyOn(file, 'writeFile').mockImplementationOnce(async data => {
      await write((data as Uint8Array).subarray(0, 2));
      throw Object.assign(new Error('No space left'), { code: 'ENOSPC' });
    });
    return file;
  });
}

it.each([
  'Bass.denkit',
  'Autosave-123.denkit',
  'Autosave-123.txt',
  'my-parts.denkit-parts.json',
  'Bass.wav',
  'Bass.mp4',
])('names %s on failure, explains how to recover, and removes the partial write', async name => {
  choose(name);
  outOfSpace();
  expect(await save(name).result).toBe('failed');
  expect(message).toHaveBeenCalledExactlyOnceWith(
    window,
    expect.objectContaining({
      message: expect.stringContaining(name),
      detail: expect.stringMatching(/space.*another location/),
    }),
  );
  expect(readdirSync(folder)).toEqual([]);
});

it.each(['Bass.denkit', 'Bass.wav', 'Bass.mp4'])(
  'leaves a previous %s intact and saves the same contents elsewhere after a failed write',
  async name => {
    const first = choose('Earlier-' + name);
    writeFileSync(first, 'original');
    outOfSpace();
    message.mockResolvedValueOnce({ response: 0 });
    const next = choose(name);
    const { read, result } = save(name);
    expect(await result).toBe('saved');
    expect(read.mock.calls).toEqual([
      [0, content.length],
      [0, content.length],
    ]);
    expect(message).toHaveBeenCalledWith(
      window,
      expect.objectContaining({
        message: expect.stringContaining('Earlier-' + name),
        buttons: ['Save As…', name.endsWith('.denkit') ? 'Cancel' : 'Discard Recording'],
      }),
    );
    expect(readdirSync(folder).sort()).toEqual([name, 'Earlier-' + name].sort());
    expect(readFileSync(first, 'utf8')).toBe('original');
    expect([...readFileSync(next)]).toEqual([...content]);
  },
);

it('replaces an earlier file only with a complete multi-part save', async () => {
  const path = choose('Bass.denkit');
  writeFileSync(path, 'original');
  const bytes = new Uint8Array(9_000_000).fill(17);
  bytes[bytes.length - 1] = 42;
  const { result, read } = save('Bass.denkit', bytes);
  expect(await result).toBe('saved');
  expect(read.mock.calls.length).toBeGreaterThan(1);
  expect(readFileSync(path).equals(bytes)).toBe(true);
  expect(readdirSync(folder)).toEqual(['Bass.denkit']);
});

it('reports a full folder before the first byte and lets the person cancel the retry quietly', async () => {
  const path = choose('Take.wav');
  writeFileSync(path, 'original');
  vi.mocked(open).mockRejectedValueOnce(Object.assign(new Error('No space'), { code: 'ENOSPC' }));
  message.mockResolvedValueOnce({ response: 0 });
  pick.mockResolvedValueOnce({ canceled: true });
  const { result, read } = save('Take.wav');
  expect(await result).toBe('canceled');
  expect(read).not.toHaveBeenCalled();
  expect(message).toHaveBeenCalledOnce();
  expect(readFileSync(path, 'utf8')).toBe('original');
  expect(readdirSync(folder)).toEqual(['Take.wav']);
});

it('removes a complete temporary file if it cannot replace the chosen file', async () => {
  const path = choose('Bass.denkit');
  writeFileSync(path, 'original');
  vi.mocked(rename).mockRejectedValueOnce(new Error('Destination busy'));
  expect(await save('Bass.denkit').result).toBe('failed');
  expect(message).toHaveBeenCalledOnce();
  expect(readFileSync(path, 'utf8')).toBe('original');
  expect(readdirSync(folder)).toEqual(['Bass.denkit']);
});

it('rejects a short response instead of replacing a good file', async () => {
  const path = choose('Bass.denkit');
  writeFileSync(path, 'original');
  const { read, result } = save('Bass.denkit');
  read.mockReturnValueOnce(content.subarray(0, 2));
  expect(await result).toBe('failed');
  expect(readFileSync(path, 'utf8')).toBe('original');
  expect(readdirSync(folder)).toEqual(['Bass.denkit']);
});

it('stops waiting and removes the partial file when the page goes away', async () => {
  choose('Bass.denkit');
  const { read, result, port } = save('Bass.denkit');
  read.mockImplementationOnce(() => {
    port.emit('close');
    return content;
  });
  expect(await result).toBe('failed');
  expect(message).not.toHaveBeenCalled();
  expect(readdirSync(folder)).toEqual([]);
});
