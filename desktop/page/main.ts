// The desktop app's page: den-kit in the app's window. The preload bridge
// (desktop/preload.ts) gives the page the local bridge token, what the release says about the data
// den-kit may send, the device's facts, and the app's own services (account, updates,
// pictures of the window, storage in the app's data folder, work permissions,
// files from URLs, files opened from the system); this file turns them into the Host (src/host),
// with the person's answer about that data (consent/page.ts), and starts the editor.
import configuredWorkspace from 'virtual:kit-workspace';
import type { Absent, Host, Lifecycle, PodFactory, QuitTask } from '../../src/host/index.ts';
import { absent, isAbsent } from '../../src/host/part.ts';
import { startEditor } from '../../src/editor/start.ts';
import { editorAI } from './ai.ts';
import { BridgeClient } from './bridge-client.ts';
import { desktopStorage } from './storage.ts';
import { desktopAccount } from './account.ts';
import { desktopOpenedFiles } from './opened-files.ts';
import { workSandbox } from '../../sandbox/page.ts';
import { pagePicture, windowCapture } from './window-capture.ts';
import { pageVideo } from './page-video.ts';
import { browserKeys } from './keys.ts';
import { desktopCodeToolsError } from './code-tools-errors.ts';
import { browserDevice, runFacts, sentDevice } from '../../consent/header.ts';
import { pageConsent } from '../../consent/page.ts';
import { startCrashReports } from './crash-reports.ts';

// A service worker another app left on this address would keep the page from being cross-origin isolated (see browserpod.ts).
if (!globalThis.crossOriginIsolated && 'serviceWorker' in navigator)
  void import('./browserpod.ts').then(m => m.clearForeignServiceWorkers());

const shell = window.denKitShell!;
const listen = (event: string, listener: () => void) => {
  window.addEventListener(event, listener);
  return () => window.removeEventListener(event, listener);
};
const quitTasks = new Set<QuitTask>();
const lifecycle: Lifecycle = {
  info: async () => {
    const info = await shell.info();
    return { version: info.version, update: info.update };
  },
  checkForUpdates: async () => {
    const info = await shell.checkForUpdates();
    return { version: info.version, update: info.update };
  },
  installUpdate: () => shell.installUpdate(),
  onUpdate: listener => listen('den-kit:update', listener),
  onShowSettings: listener => listen('den-kit:show-settings', listener),
  beforeQuit(task) {
    quitTasks.add(task);
    return () => quitTasks.delete(task);
  },
};
async function saveForQuit() {
  for (const task of quitTasks) await task.save();
}
const changed = () => [...quitTasks].some(task => !task.isSaved());

// The main process can still cancel after a failed save. Keep the editor running until it decides.
Object.assign(window, {
  async __denKitBeforeQuit() {
    if ([...quitTasks].some(task => task.hasDraft()) && !(await shell.discardCodeOnQuit()))
      return false;
    await saveForQuit();
    return true;
  },
  async __denKitAfterQuit(discard = false) {
    // A tool can finish compiling between the two calls. Save its edit and check
    // again in the same turn that stops AI, before starting any cleanup.
    if (!discard && changed()) {
      try {
        await saveForQuit();
      } catch {
        return false;
      }
      if (changed()) return false;
    }
    try {
      for (const task of quitTasks) task.close();
      // What den-kit recorded as it closed goes with the rest.
      await sending.flush(QUIT_SEND_MS);
    } finally {
      await sandbox.dispose();
    }
    return true;
  },
});
/** The longest that quitting waits for the usage records that wait to be sent. What is not sent then is sent the next time den-kit opens. */
const QUIT_SEND_MS = 2000;
const workspace: PodFactory | Absent = isAbsent(configuredWorkspace)
  ? configuredWorkspace
  : { ...configuredWorkspace, explain: desktopCodeToolsError };
const bridge = new BridgeClient({ token: shell.runtime.token });
bridge.start();
const storage = desktopStorage(shell);
const sandbox = workSandbox(
  label => `http://${label}.localhost:${location.port}`,
  storage,
  shell.workPermissions,
);
const crashReporting = shell.runtime.data?.crashReports ?? null;
const sending = pageConsent({
  storage,
  account: shell.account ? desktopAccount(shell.account) : absent(),
  receiver: shell.runtime.data?.receiver ?? null,
  contact: shell.runtime.data?.contact ?? null,
  policy: shell.runtime.data?.policy ?? null,
  list: shell.runtime.dataList,
  scope: 'install',
  // The main process follows the kept answer itself (desktop/main.ts): the page only starts taking its own errors.
  crashes: crashReporting
    ? on => {
        if (on) void startCrashReports(crashReporting.environment);
      }
    : null,
  header: () => runFacts('desktop', shell.runtime.build.version, shell.runtime.device),
});
const host: Host = {
  build: shell.runtime.build,
  // The page knows its own engine, and the main process the rest.
  about: { host: 'desktop', device: sentDevice({ ...browserDevice(), ...shell.runtime.device }) },
  storage,
  ai: editorAI(
    bridge,
    windowCapture(rect => shell.capturePage(rect)),
    true,
    false,
  ),
  telemetry: record => bridge.telemetry(record),
  account: sending.account,
  workspace,
  sandbox,
  fetch: { get: (url, maxBytes) => shell.fetch(url, maxBytes) },
  audio: absent(),
  consent: sending.consent,
  openedFiles: desktopOpenedFiles(shell, listener => listen('den-kit:opened', listener)),
  lifecycle,
  video: pageVideo(),
  picture: pagePicture(rect => shell.capturePage(rect)),
  keys: browserKeys(),
};
// Checks open the page with ?noStart to begin on the starter instead of the start screen.
const session = await startEditor(host, {
  mount: '#app',
  noStart: new URLSearchParams(location.search).has('noStart'),
});
// Acceptance checks (scripts/check-desktop.ts) drive the same session.
(window as unknown as { __kit: typeof session }).__kit = session;
