// The bridge between den-kit's page and the main process: only the app's
// top-level page receives the API; code-part iframes receive no Node/IPC powers.
import { contextBridge, ipcRenderer } from 'electron';
import type { DesktopAPI, DesktopRuntime } from './page/api.ts';

const originArgument = process.argv
  .find(arg => arg.startsWith('--den-kit-origin='))
  ?.slice('--den-kit-origin='.length);
const expectedOrigin =
  originArgument && /^http:\/\/127\.0\.0\.1:\d+$/.test(originArgument)
    ? originArgument
    : 'http://127.0.0.1:5247';
if (process.isMainFrame && location.origin === expectedOrigin) {
  const { webOrigin, build, token } = ipcRenderer.sendSync('den-kit:runtime') as DesktopRuntime & {
    webOrigin: string;
  };
  const api: DesktopAPI = {
    runtime: { build, token },
    account: {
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
    fetch: (url, maxBytes) => ipcRenderer.invoke('den-kit:fetch', { url, maxBytes }),
    sandbox: request => ipcRenderer.invoke('den-kit:sandbox', request),
    onSandboxRefused: listener => {
      const handler = (_event: unknown, refusal: Parameters<typeof listener>[0]) =>
        listener(refusal);
      ipcRenderer.on('den-kit:sandbox-refused', handler);
      return () => ipcRenderer.off('den-kit:sandbox-refused', handler);
    },
  };
  contextBridge.exposeInMainWorld('denKitShell', api);
  ipcRenderer.on('den-kit:open-settings', () =>
    window.dispatchEvent(new Event('den-kit:show-settings')),
  );
  // The page reads the new state through info(); event details do not cross the isolated world.
  ipcRenderer.on('den-kit:update', () => window.dispatchEvent(new Event('den-kit:update')));
}
