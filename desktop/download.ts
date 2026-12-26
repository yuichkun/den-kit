// Exports and recordings are saved by the main process. Only the native dialog can supply a path.
// Read from the page in pieces so a large file never has to fit in a single IPC message.
import {
  app,
  dialog,
  ipcMain,
  type BrowserWindow,
  type IpcMainEvent,
  type MessagePortMain,
  type Session,
} from 'electron';
import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
import { open, rename, unlink } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import type { SaveResult } from '../src/host/index.ts';

const CHUNK = 4 * 1024 * 1024;
type Read = (start: number, end: number) => Promise<unknown>;

/** Write beside the destination. A write, flush, close or rename failure leaves an earlier file alone. */
async function write(path: string, size: number, read: Read) {
  const temporary = join(dirname(path), `.den-kit-${randomUUID()}.tmp`);
  const file = await open(temporary, 'wx', 0o600);
  try {
    try {
      for (let start = 0; start < size; start += CHUNK) {
        const end = Math.min(start + CHUNK, size);
        const bytes = await read(start, end);
        if (!(bytes instanceof Uint8Array) || bytes.length !== end - start)
          throw new Error('Incomplete file.');
        await file.writeFile(bytes);
      }
      await file.sync();
    } finally {
      await file.close();
    }
    await rename(temporary, path);
  } catch (error) {
    await unlink(temporary);
    throw error;
  }
}

/** The page keeps the same file for every attempt. Canceling the picker is quiet. */
async function saveFile(
  window: BrowserWindow,
  request: unknown,
  read: Read,
  signal: AbortSignal,
): Promise<SaveResult> {
  const { name, size } = (request ?? {}) as { name?: unknown; size?: unknown };
  if (
    typeof name !== 'string' ||
    /[\\/:\0]/.test(name) ||
    !/\.(denkit|denkit-parts\.json|wav|mp4|txt)$/.test(name) ||
    typeof size !== 'number' ||
    !Number.isSafeInteger(size) ||
    size < 0
  )
    throw new Error('Invalid file.');
  const recording = /\.(wav|mp4)$/.test(name);
  for (;;) {
    if (signal.aborted) return 'failed';
    let chosen = name;
    try {
      const { canceled, filePath } = await dialog.showSaveDialog(window, {
        title: recording ? 'Save recording' : 'Export den-kit work',
        defaultPath: join(app.getPath('documents'), name),
        properties: ['showOverwriteConfirmation'],
      });
      if (canceled) return 'canceled';
      chosen = basename(filePath).normalize('NFC');
      await write(filePath, size, read);
      return 'saved';
    } catch {
      if (window.isDestroyed() || signal.aborted) return 'failed';
      const { response } = await dialog.showMessageBox(window, {
        type: 'error',
        message: `Could not save “${chosen}”.`,
        detail: 'Free up space or choose another location and try again.',
        buttons: ['Save As…', recording ? 'Discard Recording' : 'Cancel'],
        defaultId: 0,
        cancelId: 1,
      });
      if (response !== 0) return 'failed';
    }
  }
}

/** One port per save. If the page goes away mid-write, stop waiting and remove the partial file. */
async function saveFromPage(window: BrowserWindow, request: unknown, port: MessagePortMain) {
  const closed = new AbortController();
  port.once('close', () => closed.abort());
  port.start();
  try {
    const result = await saveFile(
      window,
      request,
      async (start, end) => {
        closed.signal.throwIfAborted();
        port.postMessage({ start, end });
        const [message] = await once(port, 'message', { signal: closed.signal });
        return message.data;
      },
      closed.signal,
    );
    port.postMessage(result);
  } catch {
    port.postMessage(null);
  } finally {
    port.close();
  }
}

/** Only the editor's main frame may offer a save. No frame can start a browser download. */
export function listenForSaves(session: Session, trusted: (event: IpcMainEvent) => BrowserWindow) {
  session.on('will-download', event => event.preventDefault());
  ipcMain.on('den-kit:save-file', (event, request) => {
    const [port] = event.ports;
    if (!port) return;
    try {
      void saveFromPage(trusted(event), request, port);
    } catch {
      port.close();
    }
  });
}
