// The desktop app's main process: one window on the app's local server, which
// serves den-kit's page and the works' sandbox;
// the host interfaces the page asks for over IPC (account, storage, fetch, work permissions,
// settings, updates); the files the person opens with den-kit from their system
// (desktop/open-requests.ts); crash reports (desktop/crash-reports.ts); the window's rules; the
// app menu, whose Help → Licenses opens windows of their own (desktop/licenses.ts); and saving
// before the app quits.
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
import { mkdirSync, readFileSync, rmSync } from 'node:fs';
import { homedir, totalmem } from 'node:os';
import { join, resolve } from 'node:path';
import { desktopAI } from './ai.ts';
import { createAccount } from './account.ts';
import { accountRequests } from './account-ipc.ts';
import { createBridge, type Bridge } from '../bridge/server.ts';
import type { DesktopInfo, DesktopRuntime } from './page/api.ts';
import { allowsCrashes, CONSENT_KEY, readKept } from '../consent/answers.ts';
import { crashRelease, type Redaction } from '../consent/crash-report.ts';
import type { DeviceFacts } from '../src/host/index.ts';
import { dataSettings } from '../consent/settings.ts';
import { CrashReports } from './crash-reports.ts';
import type { AppBuild, PageRect } from '../src/host/index.ts';
import { shareUrl } from '../src/host/share.ts';
import { APP_ORIGIN, APP_PORT, rendererServer } from './renderer-server.ts';
import { FileStorage } from './storage.ts';
import { FetchRefused, fetchPublic } from './fetch.ts';
import { OpenRequests, workFilesIn } from './open-requests.ts';
import { handleDownload } from './download.ts';
import { applyWindowRules, AUTOPLAY_POLICY, beforeReady } from './window-rules.ts';
import { DesktopUpdates } from './updates.ts';
import { NoticesWindows } from './licenses.ts';

let window: BrowserWindow | null = null;
let bridge: Bridge | null = null;
let storage: FileStorage;
/** Crash reports, in a build that names where they go; whether the person's answer allows them now. */
let crashReports: CrashReports | null = null;
let crashesAllowed = false;
let updates = new DesktopUpdates({ updater: null, native: null });
let shutdown: 'open' | 'saving' | 'closed' = 'open';
const openRequests = new OpenRequests(() => {
  if (window && !window.isDestroyed()) window.webContents.send('den-kit:opened');
});

// The app's name, data folder, updates and account service are the package's own (scripts/build-desktop.ts,
// and scripts/package-desktop.ts for a test installer): development and installed versions share them.
const metadata = JSON.parse(readFileSync(join(app.getAppPath(), 'package.json'), 'utf8'));
const build: AppBuild = { version: app.getVersion(), commit: metadata.denKitCommit ?? null };
// Who receives usage data and crash reports: the environment's, else the package's. A build that names no
// receiver sends nothing.
const sends = dataSettings({
  receiver: process.env.KIT_DATA_RECEIVER || metadata.denKitDataReceiver,
  contact: process.env.KIT_DATA_CONTACT || metadata.denKitDataContact,
  policy: process.env.KIT_DATA_POLICY || metadata.denKitDataPolicy,
  crashReports: process.env.KIT_CRASH_REPORTS || metadata.denKitCrashReports,
  crashEnvironment: process.env.KIT_CRASH_ENVIRONMENT || metadata.denKitCrashEnvironment,
});
app.setName(metadata.denKitAppName);
beforeReady(app);
/** The hosts den-kit's own page connects to (BrowserPod); everything else goes through the sandbox's rules. */
const DIRECT_HOSTS = ['browserpod.io', '*.browserpod.io', 'registry.npmjs.org'];
// Explicit local override for isolated acceptance checks, including packaged builds.
if (process.env.KIT_DESKTOP_USER_DATA)
  app.setPath('userData', resolve(process.env.KIT_DESKTOP_USER_DATA));
else app.setPath('userData', join(app.getPath('appData'), metadata.denKitDataFolder));
if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on('second-instance', (_event, args, cwd) => {
    bringForward();
    openFiles(workFilesIn(args, cwd));
  });
  // Before the app is ready: macOS names the file that den-kit was started with this early.
  app.on('open-file', (event, path) => {
    event.preventDefault();
    bringForward();
    openFiles([path]);
  });
  if (process.platform !== 'darwin') openFiles(workFilesIn(process.argv, process.cwd()));
  prepare();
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

function bringForward() {
  if (window?.isMinimized()) window.restore();
  window?.show();
  window?.focus();
}
/** The person opens files with den-kit. A den-kit that is closing takes none: its page is saving the work. */
function openFiles(paths: string[]) {
  if (shutdown === 'open') for (const path of paths) openRequests.open(path);
}

/**
 * Before the app is ready: the app's storage, and crash reports when the person's answer allows them, so
 * that the crash reporter watches every process the app starts.
 */
function prepare() {
  const data = app.getPath('userData');
  mkdirSync(data, { recursive: true, mode: 0o700 });
  storage = new FileStorage(join(data, 'storage'));
  if (!sends?.crashReports) return;
  try {
    answerKept(storage.read(CONSENT_KEY));
  } catch {
    /* an answer that cannot be read allows nothing */
  }
  crashReports = new CrashReports({
    ...sends.crashReports,
    release: crashRelease(build.version),
    allowed: () => crashesAllowed,
    redactions: (): Redaction[] => [
      [homedir(), '~'],
      ...(bridge ? [[bridge.token, '[key]'] as const] : []),
    ],
    sentry: () => import('./sentry-main.ts'),
    clear: () => {
      for (const dir of [app.getPath('crashDumps'), join(data, 'sentry')])
        rmSync(dir, { recursive: true, force: true });
    },
  });
  // Before 'ready': loading Sentry and starting it take only promises that settle before then.
  void crashReports.launch();
}

/** The person's answer about data as den-kit's page keeps it (consent/page.ts), read here for crash reports. */
function answerKept(record: string | null) {
  crashesAllowed = allowsCrashes(readKept(record));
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
  if (isolated || metadata.denKitUpdates === false) {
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

/** Wait for the page, never counting the time a person spends answering a question. */
async function closePage(win: BrowserWindow, restart?: ReturnType<typeof desktopAI>) {
  const page = win.webContents;
  if (page.isDestroyed() || page.isCrashed()) throw new Error('The editor is gone.');
  let failed!: () => void;
  const lost = new Promise<never>((_, reject) => {
    failed = () => reject(new Error('The editor is not responding.'));
  });
  const wait = () => setTimeout(failed, 30_000);
  let timer: ReturnType<typeof setTimeout> | undefined = wait();
  const ipc = page.ipc;
  const discard = async (what: 'code' | 'save') => {
    clearTimeout(timer);
    try {
      win.setEnabled(true);
      const { response } = await dialog.showMessageBox(win, {
        type: 'warning',
        message:
          what === 'code' ? 'Discard the code you edited?' : 'den-kit could not save all changes.',
        detail:
          what === 'code'
            ? 'Cancel and choose Keep or Apply to put your code in the work.'
            : 'Unsaved changes will be lost. Cancel to try again or export your work.',
        buttons: ['Cancel', restart ? 'Restart Anyway' : 'Quit Anyway'],
        defaultId: 0,
        cancelId: 0,
      });
      return response === 1;
    } catch {
      return false;
    } finally {
      if (timer !== undefined && !win.isDestroyed()) {
        win.setEnabled(false);
        timer = wait();
      }
    }
  };
  // A slow save must not leave time to type another draft after the check.
  win.setEnabled(false);
  page.once('render-process-gone', failed);
  page.once('destroyed', failed);
  ipc.handleOnce('den-kit:discard-code-on-quit', event => {
    trusted(event);
    return discard('code');
  });
  try {
    const saved = await Promise.race([
      lost,
      page.executeJavaScript('window.__denKitBeforeQuit?.()').catch(() => 'failed'),
    ]);
    if (saved === false || (saved === 'failed' && !(await Promise.race([lost, discard('save')]))))
      return 'cancel' as const;
    // A request may have started while the editor saved. Refusal must leave the whole app running.
    let cancelUpdate: (() => void) | undefined;
    try {
      cancelUpdate = restart?.prepareForUpdate();
    } catch (error) {
      return { refused: error };
    }
    const close = (discardChanges: boolean) =>
      Promise.race([lost, page.executeJavaScript(`window.__denKitAfterQuit?.(${discardChanges})`)]);
    if ((await close(saved === 'failed')) === false) {
      if (!(await Promise.race([lost, discard('save')]))) {
        cancelUpdate?.();
        return 'cancel' as const;
      }
      await close(true);
    }
    page.session.flushStorageData();
    return 'closed' as const;
  } finally {
    clearTimeout(timer);
    timer = undefined;
    page.off('render-process-gone', failed);
    page.off('destroyed', failed);
    ipc.removeHandler('den-kit:discard-code-on-quit');
  }
}

/** Quit, closing the window and Restart now all wait for the same decision before tearing anything down. */
async function prepareToQuit(restart?: ReturnType<typeof desktopAI>) {
  if (shutdown !== 'open') return false;
  shutdown = 'saving';
  const win = window;
  const result =
    win && !win.isDestroyed()
      ? await closePage(win, restart).catch(() => 'lost' as const)
      : 'closed';
  if (result !== 'closed' && result !== 'lost') {
    shutdown = 'open';
    win?.setEnabled(true);
    if (result !== 'cancel') throw result.refused;
    return false;
  }
  try {
    await bridge?.close();
    if (result === 'lost') {
      app.exit(1);
      return false;
    }
    shutdown = 'closed';
    updates.dispose();
    return true;
  } catch {
    app.exit(1);
    return false;
  }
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
  const renderer = rendererServer(join(root, 'renderer'));
  const runtime = desktopAI(root, data, () => window);
  bridge = await createBridge({
    runtime,
    access: runtime.access,
    port: APP_PORT,
    origins: [APP_ORIGIN],
    handleHttp: renderer,
  });

  // The account service and the web origin of share links: the environment's, else the package's.
  // Without both, the app offers no account.
  const api: string | null = process.env.KIT_ACCOUNT_API || metadata.denKitAccountApi || null;
  const webOrigin: string | null = process.env.KIT_WEB_ORIGIN || metadata.denKitWebOrigin || null;
  const service = api && webOrigin ? { api, webOrigin } : null;
  const device: DeviceFacts = {
    os:
      process.platform === 'darwin'
        ? 'mac'
        : process.platform === 'win32'
          ? 'windows'
          : process.platform === 'linux'
            ? 'linux'
            : 'other',
    os_version: process.getSystemVersion(),
    arch: process.arch,
    memory_gb: totalmem() / 2 ** 30,
  };
  ipcMain.on('den-kit:runtime', event => {
    try {
      trusted(event);
      openRequests.pageStarted();
      event.returnValue = {
        build,
        token: bridge!.token,
        webOrigin: service?.webOrigin ?? null,
        data: sends,
        dataList: metadata.denKitDataList,
        device,
      } satisfies DesktopRuntime & { webOrigin: string | null };
    } catch {
      event.returnValue = null;
    }
  });
  const handle = (name: string, action: (arg: unknown) => unknown) =>
    ipcMain.handle(name, (event, arg) => {
      trusted(event);
      return action(arg);
    });
  /** The page kept a new answer: crash reports follow it at once. */
  const answerChanged = (record: string | null) => {
    answerKept(record);
    void crashReports?.follow();
  };
  if (service) {
    const account = createAccount({
      api: service.api,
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
    handle('den-kit:open-share', id => shell.openExternal(shareUrl(service.webOrigin, id)));
    const requests = accountRequests(account);
    handle('den-kit:account-fetch', requests.fetch);
    handle('den-kit:account-abort', requests.abort);
  }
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
        storage.write(String(r.key), String(r.value));
        if (r.key === CONSENT_KEY) answerChanged(String(r.value));
        return;
      case 'remove':
        storage.remove(String(r.key));
        if (r.key === CONSENT_KEY) answerChanged(null);
        return;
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
  handle('den-kit:opened-news', () => openRequests.news());
  handle('den-kit:opened-read', request => openRequests.read(request));
  handle('den-kit:opened-done', id => openRequests.done(id));
  handle('den-kit:check-updates', async () => {
    await updates.check();
    return info();
  });
  handle('den-kit:install-update', () => updates.install(() => prepareToQuit(runtime)));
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
  // The page opens no window. Its link to the list of what den-kit sends opens in the person's browser.
  window.webContents.setWindowOpenHandler(({ url }) => {
    if (url === metadata.denKitDataList || url === sends?.policy) void shell.openExternal(url);
    return { action: 'deny' };
  });
  // The sandbox's rules for what its headers cannot cover (desktop/window-rules.ts).
  const permissions = await applyWindowRules({
    session: ses,
    contents: window.webContents,
    appOrigin: APP_ORIGIN,
    direct: DIRECT_HOSTS,
  });
  handle('den-kit:work-permissions', permissions);
  window.webContents.on('will-navigate', (event, url) => {
    if (new URL(url).origin !== APP_ORIGIN) event.preventDefault();
  });
  window.once('ready-to-show', () => window?.show());
  // Save before macOS destroys the renderer when the person closes the window.
  window.on('close', event => {
    if (shutdown !== 'closed') {
      event.preventDefault();
      if (shutdown === 'open') app.quit();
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
  if (shutdown === 'closed' || !bridge) return;
  event.preventDefault();
  void prepareToQuit()
    .then(ready => {
      if (ready) app.quit();
    })
    .catch(() => app.exit(1));
});
