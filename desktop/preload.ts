// The bridge between den-kit's page and the main process: only the app's
// top-level page receives the API; code-part iframes receive no Node/IPC powers.
// In a build that sends crash reports, the page also gets the channel through which Sentry's
// renderer SDK hands its reports to the main process (desktop/crash-reports.ts).
import { contextBridge, ipcRenderer } from 'electron';
import { hookupIpc } from '@sentry/electron/preload-namespaced';
import type { DesktopAPI, DesktopRuntime } from './page/api.ts';

const originArgument = process.argv
  .find(arg => arg.startsWith('--den-kit-origin='))
  ?.slice('--den-kit-origin='.length);
const expectedOrigin =
  originArgument && /^http:\/\/127\.0\.0\.1:\d+$/.test(originArgument)
    ? originArgument
    : 'http://127.0.0.1:5247';
if (process.isMainFrame && location.origin === expectedOrigin) {
  const { webOrigin, ...runtime } = ipcRenderer.sendSync('den-kit:runtime') as DesktopRuntime & {
    webOrigin: string | null;
  };
  const api: DesktopAPI = {
    runtime,
    account:
      webOrigin === null
        ? null
        : {
            webOrigin,
            openShare: id => ipcRenderer.invoke('den-kit:open-share', id),
            state: () => ipcRenderer.invoke('den-kit:account-state'),
            signIn: () => ipcRenderer.invoke('den-kit:account-sign-in'),
            signOut: () => ipcRenderer.invoke('den-kit:account-sign-out'),
            fetch: request => ipcRenderer.invoke('den-kit:account-fetch', request),
            abort: id => ipcRenderer.invoke('den-kit:account-abort', id),
          },
    capturePage: rect => ipcRenderer.invoke('den-kit:capture', rect),
    info: () => ipcRenderer.invoke('den-kit:info'),
    checkForUpdates: () => ipcRenderer.invoke('den-kit:check-updates'),
    installUpdate: () => ipcRenderer.invoke('den-kit:install-update'),
    storage: request => ipcRenderer.invoke('den-kit:storage', request),
    saveFile: (name, size, read) =>
      new Promise((resolve, reject) => {
        // Each save has its own channel. The main process asks for one slice at a time, including on retry.
        const { port1, port2 } = new MessageChannel();
        const failed = () => {
          reject(new Error('The file could not be saved.'));
          port1.close();
        };
        port1.onmessageerror = failed;
        port1.addEventListener('close', failed);
        port1.onmessage = async ({ data }) => {
          if (data === 'saved' || data === 'failed' || data === 'canceled') {
            resolve(data);
            port1.close();
            return;
          }
          if (!data) return failed();
          try {
            port1.postMessage(await read(data.start, data.end));
          } catch {
            port1.postMessage(null);
          }
        };
        ipcRenderer.postMessage('den-kit:save-file', { name, size }, [port2]);
      }),
    fetch: (url, maxBytes) => ipcRenderer.invoke('den-kit:fetch', { url, maxBytes }),
    workPermissions: (origin, allowed) =>
      ipcRenderer.invoke('den-kit:work-permissions', { origin, allowed }),
    openedFiles: {
      news: () => ipcRenderer.invoke('den-kit:opened-news'),
      read: (id, maxBytes) => ipcRenderer.invoke('den-kit:opened-read', { id, maxBytes }),
      done: id => ipcRenderer.invoke('den-kit:opened-done', id),
    },
  };
  contextBridge.exposeInMainWorld('denKitShell', api);
  if (runtime.data?.crashReports) hookupIpc();
  ipcRenderer.on('den-kit:open-settings', () =>
    window.dispatchEvent(new Event('den-kit:show-settings')),
  );
  // The page reads the new state through info() and openedFiles.news(); event details do not cross the isolated world.
  ipcRenderer.on('den-kit:update', () => window.dispatchEvent(new Event('den-kit:update')));
  ipcRenderer.on('den-kit:opened', () => window.dispatchEvent(new Event('den-kit:opened')));
}
