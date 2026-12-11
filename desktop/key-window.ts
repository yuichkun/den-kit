// A transient, sandboxed prompt with its own opaque origin and memory-only session.
// No editor preload, links, forms posting to a server or reusable page API.
import { BrowserWindow, ipcMain } from 'electron';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';

export function requestKey(
  root: string,
  parent: BrowserWindow | null,
  name: 'OpenAI' | 'Anthropic',
  signal: AbortSignal,
): Promise<string | null> {
  if (signal.aborted) return Promise.resolve(null);
  return new Promise((resolve, reject) => {
    const window = new BrowserWindow({
      parent: parent ?? undefined,
      modal: !!parent,
      show: false,
      width: 450,
      height: 225,
      resizable: false,
      webPreferences: {
        partition: 'key-' + randomUUID(),
        preload: join(root, 'key-preload.cjs'),
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        devTools: false,
        spellcheck: false,
      },
    });
    window.removeMenu();
    const origin =
      'data:text/html;charset=utf-8,' +
      encodeURIComponent(
        `<!doctype html><html lang="en"><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; form-action 'none'; base-uri 'none'"><title>Connect ${name}</title><style>html{font:15px system-ui;color-scheme:light dark}body{margin:24px}input{display:block;box-sizing:border-box;width:100%;margin:8px 0 16px;padding:6px}button{padding:5px 12px}</style><form><label>${name} API key<input autofocus required type="password" maxlength="4096" autocomplete="off" spellcheck="false"></label><button>Connect</button> <button type="button" id="cancel">Cancel</button></form></html>`,
      );
    const close = () => {
      if (!window.isDestroyed()) window.destroy();
    };
    const submit = (event: Electron.IpcMainEvent, value: unknown) => {
      if (
        event.sender !== window.webContents ||
        event.senderFrame !== window.webContents.mainFrame ||
        event.senderFrame.url !== origin
      )
        return;
      if (typeof value === 'string' && value.trim() && value.length <= 4096) resolve(value.trim());
      close();
    };
    ipcMain.on('den-kit:key-submit', submit);
    window.once('closed', () => {
      ipcMain.off('den-kit:key-submit', submit);
      signal.removeEventListener('abort', close);
      resolve(null);
    });
    signal.addEventListener('abort', close, { once: true });
    window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    window.webContents.on('will-navigate', event => event.preventDefault());
    window.webContents.session.setPermissionRequestHandler((_contents, _permission, callback) =>
      callback(false),
    );
    window.once('ready-to-show', () => window.show());
    void window.loadURL(origin).catch(() => {
      reject(Error('Could not open the key window.'));
      close();
    });
  });
}
