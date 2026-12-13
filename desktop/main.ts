// The desktop app's main process: one window on the app's local server, which
// serves den-kit's page and the works' sandbox;
// the host interfaces the page asks for over IPC (account, storage, fetch, the sandbox,
// settings, updates); the window's rules; the app menu, whose Help → Licenses opens
// windows of their own (desktop/licenses.ts); and saving before the app quits.
import {
  app,
  autoUpdater as squirrel,
  BrowserWindow,
  dialog,
  ipcMain,
  Menu,
  nativeImage,
  safeStorage,
  shell,
  session,
  type IpcMainInvokeEvent,
  type IpcMainEvent,
} from 'electron';
import { autoUpdater } from 'electron-updater';
import { mkdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { desktopAI } from './ai.ts';
import { createAccount } from './account.ts';
import { accountRequests } from './account-ipc.ts';
import { createBridge, type Bridge } from '../bridge/server.ts';
import type { DesktopInfo } from './page/api.ts';
import type { AppBuild, PageRect } from '../src/host/index.ts';
import { shareUrl } from '../src/host/share.ts';
import { APP_ORIGIN, APP_PORT, rendererServer } from './renderer-server.ts';
import { allowedPermission, workPermission } from './permissions.ts';
import { FileStorage } from './storage.ts';
import { FetchRefused, fetchPublic } from './fetch.ts';
import { SandboxServer, type SandboxWork } from '../sandbox/desktop.ts';
import { handleDownload } from './download.ts';
import { applyWindowRules, AUTOPLAY_POLICY, beforeReady } from './window-rules.ts';
import { DesktopUpdates } from './updates.ts';
import { NoticesWindows } from './licenses.ts';

let window: BrowserWindow | null = null;
let bridge: Bridge | null = null;
let storage: FileStorage;
let sandbox: SandboxServer;
let updates = new DesktopUpdates({ updater: null, native: null });
let quitting = false;
let shutdownComplete = false;

// One stable application identity and storage root for development, installed versions and updates.
const metadata = JSON.parse(readFileSync(join(app.getAppPath(), 'package.json'), 'utf8'));
const build: AppBuild = { version: app.getVersion(), commit: metadata.denKitCommit ?? null };
const testInstaller =
  process.platform === 'win32' && app.isPackaged && metadata.denKitTestBuild === true;
app.setName(testInstaller ? 'den-kit Test' : 'den-kit');
beforeReady(app);
/** The hosts den-kit's own page connects to (BrowserPod); everything else goes through the sandbox's rules. */
const DIRECT_HOSTS = ['browserpod.io', '*.browserpod.io', 'registry.npmjs.org'];
// Explicit local override for isolated acceptance checks, including packaged builds.
if (process.env.KIT_DESKTOP_USER_DATA)
  app.setPath('userData', resolve(process.env.KIT_DESKTOP_USER_DATA));
else if (testInstaller) app.setPath('userData', join(app.getPath('appData'), 'den-kit-test'));
if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on('second-instance', () => {
    if (window?.isMinimized()) window.restore();
    window?.show();
    window?.focus();
  });
  void app
    .whenReady()
    .then(start)
    .catch(error => {
      dialog.showErrorBox(
        'den-kit could not start',
        /EADDRINUSE/.test(String(error))
          ? 'den-kit could not start because a local service is already in use. Close other copies of den-kit and try again. If the problem continues, restart your computer.'
          : 'den-kit could not start. Try opening it again. If the problem continues, report it to the app maintainer.',
      );
      app.quit();
    });
}

function trusted(event: IpcMainInvokeEvent | IpcMainEvent) {
  if (
    !window ||
    event.sender !== window.webContents ||
    event.senderFrame !== window.webContents.mainFrame ||
    new URL(event.senderFrame.url).origin !== APP_ORIGIN
  )
    throw new Error('This operation is only available to the den-kit window.');
}
function info(): DesktopInfo {
  return {
    version: build.version,
    update: updates.status,
  };
}

/** Updates install only into a writable app outside the disk image; offer the move before anything is running. */
async function offerMoveToApplications(): Promise<'moved' | 'declined' | 'not-needed'> {
  if (
    !app.isPackaged ||
    process.platform !== 'darwin' ||
    process.env.KIT_DESKTOP_USER_DATA ||
    app.isInApplicationsFolder()
  )
    return 'not-needed';
  const { response } = await dialog.showMessageBox({
    type: 'question',
    buttons: ['Move to Applications', 'Not Now'],
    defaultId: 0,
    cancelId: 1,
    message: 'Move den-kit to your Applications folder?',
    detail:
      'den-kit can install updates only when it is in the Applications folder. Your work is not affected.',
  });
  if (response !== 0) return 'declined';
  try {
    return app.moveToApplicationsFolder() ? 'moved' : 'declined';
  } catch {
    dialog.showErrorBox(
      'den-kit could not be moved',
      'Drag den-kit into the Applications folder in Finder, then open it from there.',
    );
    return 'declined';
  }
}

function setupUpdates(): DesktopUpdates {
  const mac = process.platform === 'darwin';
  if (!app.isPackaged || (!mac && process.platform !== 'win32'))
    return new DesktopUpdates({ updater: null, native: null });
  const isolated = !!process.env.KIT_DESKTOP_USER_DATA;
  // Isolated update checks may point at a local feed; they never touch the published releases.
  const feed = isolated ? process.env.KIT_DESKTOP_UPDATE_URL : undefined;
  if (isolated || testInstaller) {
    const url = feed && URL.canParse(feed) ? new URL(feed) : null;
    if (url?.protocol !== 'http:' || url.hostname !== '127.0.0.1')
      return new DesktopUpdates({ updater: null, native: null });
  }
  if (mac && !isolated && !app.isInApplicationsFolder())
    return new DesktopUpdates({ updater: null, native: null, disabled: 'move' });
  if (feed) autoUpdater.setFeedURL({ provider: 'generic', url: feed });
  return new DesktopUpdates({
    updater: autoUpdater,
    native: mac ? squirrel : null,
    relaunch: !isolated,
    firstCheckMs: isolated ? 1000 : undefined,
    onChange: status => {
      if (window && !window.isDestroyed()) window.webContents.send('den-kit:update', status);
    },
  });
}

/** Saves the work while the renderer is alive, then closes the local listener. */
async function shutdown() {
  let podFlushError: unknown;
  if (window && !window.isDestroyed()) {
    // The page saves the work and flushes the pod (desktop/page/main.ts).
    await window.webContents.executeJavaScript('window.__denKitBeforeQuit?.()').catch(error => {
      podFlushError = error;
    });
    await window.webContents.session.flushStorageData();
  }
  await bridge?.close();
  if (podFlushError) throw podFlushError;
}

async function installUpdate(runtime: ReturnType<typeof desktopAI>) {
  if (quitting) throw new Error('den-kit is already closing.');
  await updates.install(async () => {
    runtime.prepareForUpdate();
    quitting = true;
    try {
      await shutdown();
    } catch (error) {
      app.exit(1);
      throw error;
    } // Same outcome as a failed normal quit.
    // Let quitAndInstall close the window and quit without running the shutdown again.
    shutdownComplete = true;
    updates.dispose();
  });
}

async function start() {
  const root = app.getAppPath();
  const resources = app.isPackaged ? process.resourcesPath : resolve(root, '../resources');
  const icon = nativeImage.createFromPath(join(resources, 'icon.png'));
  app.dock?.setIcon(icon);
  const shortCommit = build.commit?.slice(0, 8);
  app.setAboutPanelOptions({
    applicationName: 'den-kit',
    // macOS puts the build number in parentheses beside the application version.
    applicationVersion:
      shortCommit && process.platform !== 'darwin'
        ? `${build.version} (${shortCommit})`
        : build.version,
    version: shortCommit,
    iconPath: join(resources, 'icon.png'),
  });
  if ((await offerMoveToApplications()) === 'moved') return; // The moved copy relaunches itself.
  updates = setupUpdates();
  const data = app.getPath('userData');
  mkdirSync(data, { recursive: true, mode: 0o700 });
  storage = new FileStorage(join(data, 'storage'));
  sandbox = new SandboxServer({
    port: APP_PORT,
    content: hash => storage.readContent(hash),
    refused: (work, report) =>
      window?.webContents.send('den-kit:sandbox-refused', { work, ...report }),
  });
  const renderer = rendererServer(join(root, 'renderer'));
  const runtime = desktopAI(root, data, () => window);
  bridge = await createBridge({
    runtime,
    access: runtime.access,
    port: APP_PORT,
    origins: [APP_ORIGIN],
    // Serve the production renderer, not Vite, and each open work's sandbox origin. The loopback bridge is local to this machine.
    handleHttp: (req, res) => {
      if (!sandbox.handle(req, res)) renderer(req, res);
    },
  });

  const environment =
    !app.isPackaged || process.env.KIT_DESKTOP_USER_DATA ? process.env.KIT_ACCOUNT_ENV : undefined;
  const { api, webOrigin } =
    environment === 'local'
      ? { api: 'http://localhost:5173', webOrigin: 'http://localhost:4173' }
      : environment === 'staging'
        ? { api: 'https://api-staging.suara.audio', webOrigin: 'https://staging.den-kit.app' }
        : { api: 'https://api.suara.audio', webOrigin: 'https://den-kit.app' };
  ipcMain.on('den-kit:runtime', event => {
    try {
      trusted(event);
      event.returnValue = { build, token: bridge!.token, webOrigin };
    } catch {
      event.returnValue = null;
    }
  });
  const handle = (name: string, action: (arg: unknown) => unknown) =>
    ipcMain.handle(name, (event, arg) => {
      trusted(event);
      return action(arg);
    });
  const account = createAccount({
    api,
    directory: join(data, 'account'),
    safeStorage,
    openExternal: url => shell.openExternal(url),
  });
  handle('den-kit:account-state', () => account.state());
  handle('den-kit:account-sign-in', async () => {
    await account.signIn();
    window?.focus();
  });
  handle('den-kit:account-sign-out', () => account.signOut());
  handle('den-kit:open-share', id => shell.openExternal(shareUrl(webOrigin, id)));
  const requests = accountRequests(account);
  handle('den-kit:account-fetch', requests.fetch);
  handle('den-kit:account-abort', requests.abort);
  handle('den-kit:info', () => info());
  handle('den-kit:storage', value => {
    const r = value as {
      op: string;
      key?: string;
      value?: string;
      prefix?: string;
      hash?: string;
      bytes?: Uint8Array;
    };
    switch (r?.op) {
      case 'read':
        return storage.read(String(r.key));
      case 'write':
        return storage.write(String(r.key), String(r.value));
      case 'remove':
        return storage.remove(String(r.key));
      case 'keys':
        return storage.keys(String(r.prefix ?? ''));
      case 'readContent':
        return storage.readContent(String(r.hash));
      case 'writeContent':
        if (!(r.bytes instanceof Uint8Array)) throw new Error('Contents are bytes.');
        return storage.writeContent(String(r.hash), r.bytes);
      case 'listContents':
        return storage.listContents();
      case 'removeContent':
        return storage.removeContent(String(r.hash));
      default:
        throw new Error('Unknown storage operation.');
    }
  });
  handle('den-kit:fetch', async value => {
    const r = value as { url?: unknown; maxBytes?: unknown };
    if (typeof r?.url !== 'string' || typeof r.maxBytes !== 'number' || !(r.maxBytes > 0))
      throw new Error('Invalid fetch.');
    try {
      return await fetchPublic(r.url, r.maxBytes);
    } catch (error) {
      // The page shows the reason; anything else is a network problem.
      throw new Error(
        error instanceof FetchRefused
          ? error.message
          : `The file could not be fetched (${error instanceof Error ? error.message : String(error)}).`,
      );
    }
  });
  handle('den-kit:sandbox', value => {
    const r = value as { op: string; work?: string; settings?: SandboxWork };
    if (r?.op === 'open' && typeof r.work === 'string' && r.settings)
      sandbox.open(r.work, r.settings);
    else if (r?.op === 'close' && typeof r.work === 'string') sandbox.close(r.work);
    else throw new Error('Unknown sandbox operation.');
  });
  handle('den-kit:check-updates', async () => {
    await updates.check();
    return info();
  });
  handle('den-kit:install-update', () => installUpdate(runtime));
  handle('den-kit:capture', async value => {
    const rect = value as PageRect;
    if (
      !rect ||
      !['x', 'y', 'width', 'height'].every(k => Number.isFinite(rect[k as keyof PageRect]))
    )
      throw new Error('Invalid picture area.');
    const bounds = window!.getContentBounds();
    if (
      rect.x < 0 ||
      rect.y < 0 ||
      rect.width < 1 ||
      rect.height < 1 ||
      rect.width > bounds.width ||
      rect.height > bounds.height ||
      rect.x + rect.width > bounds.width + 1 ||
      rect.y + rect.height > bounds.height + 1
    )
      throw new Error('Picture area is outside den-kit.');
    return (
      await window!.webContents.capturePage({
        x: Math.round(rect.x),
        y: Math.round(rect.y),
        width: Math.round(rect.width),
        height: Math.round(rect.height),
      })
    ).toDataURL();
  });

  const ses = session.defaultSession;
  // den-kit's page gets its devices; a work's frame only what the person allowed for that work.
  const permitted = (url: string, name: string, mainFrame: boolean, media: string[]) => {
    if (allowedPermission(url, name, mainFrame)) return true;
    const work = mainFrame ? null : sandbox.workOf(url);
    return !!work && workPermission(sandbox.devices(work), name, media);
  };
  ses.on('will-download', (_event, item, wc) => {
    handleDownload(item, window !== null && wc === window.webContents);
  });

  window = new BrowserWindow({
    title: 'den-kit',
    width: 1440,
    height: 960,
    minWidth: 1000,
    minHeight: 700,
    show: false,
    backgroundColor: '#11151b',
    webPreferences: {
      preload: join(root, 'preload.cjs'),
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      additionalArguments: [`--den-kit-origin=${APP_ORIGIN}`],
      webSecurity: true,
      nodeIntegrationInSubFrames: false,
      nodeIntegrationInWorker: false,
      autoplayPolicy: AUTOPLAY_POLICY,
    },
  });
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  // The sandbox's rules for what its headers cannot cover (desktop/window-rules.ts).
  await applyWindowRules({
    session: ses,
    contents: window.webContents,
    sandbox,
    appOrigin: APP_ORIGIN,
    direct: DIRECT_HOSTS,
    permitted,
  });
  window.webContents.on('will-navigate', (event, url) => {
    if (new URL(url).origin !== APP_ORIGIN) event.preventDefault();
  });
  window.once('ready-to-show', () => window?.show());
  // Save before macOS destroys the renderer when the person closes the window.
  window.on('close', event => {
    if (!shutdownComplete) {
      event.preventDefault();
      if (!quitting) app.quit();
    }
  });
  window.on('closed', () => {
    window = null;
  });
  // licenses.html (scripts/licenses.ts) and Electron's notices, which it links to.
  const licenses = join(resources, 'licenses.html');
  const notices = new NoticesWindows(
    {
      window: options => new BrowserWindow(options),
      openExternal: url => void shell.openExternal(url),
    },
    [
      licenses,
      join(resources, process.platform === 'win32' ? '..' : '.', 'LICENSES.chromium.html'),
    ],
  );
  Menu.setApplicationMenu(
    Menu.buildFromTemplate([
      {
        label: 'den-kit',
        submenu: [
          { role: 'about' },
          ...(updates.enabled
            ? [
                {
                  label: 'Check for Updates…',
                  click: () => {
                    window?.webContents.send('den-kit:open-settings');
                    void updates.check();
                  },
                },
              ]
            : []),
          {
            label: 'Settings…',
            accelerator: 'CmdOrCtrl+,',
            click: () => window?.webContents.send('den-kit:open-settings'),
          },
          { type: 'separator' },
          // Hiding apps is macOS's own; Windows has no such commands.
          ...(process.platform === 'darwin'
            ? ([
                { role: 'hide' },
                { role: 'hideOthers' },
                { role: 'unhide' },
                { type: 'separator' },
              ] as const)
            : []),
          { role: 'quit' },
        ],
      },
      { role: 'editMenu' },
      app.isPackaged
        ? { label: 'View', submenu: [{ role: 'togglefullscreen' }] }
        : { role: 'viewMenu' },
      { role: 'windowMenu' },
      {
        role: 'help',
        submenu: [{ label: 'Licenses', click: () => notices.show(licenses) }],
      },
    ]),
  );
  await window.loadURL(APP_ORIGIN);
  updates.start();
}

app.on('window-all-closed', () => app.quit());
app.on('before-quit', event => {
  if (shutdownComplete || !bridge) return;
  event.preventDefault();
  if (quitting) return;
  quitting = true;
  // The updater installs after a successful quit, once the work is saved.
  void shutdown()
    .then(() => {
      shutdownComplete = true;
      updates.dispose();
      app.quit();
    })
    .catch(() => app.exit(1));
});
