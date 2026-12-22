// An Electron app for test/desktop/crash-reports.test.ts: crash reports started as
// desktop/main.ts starts them (desktop/crash-reports.ts), in a window under den-kit's window
// rules (desktop/window-rules.ts) with den-kit's preload (desktop/preload.ts) and a page that
// starts them as den-kit's page does (test/desktop/crash-page.ts). The test passes in, through
// the environment: the app's data folder (KIT_DESKTOP_USER_DATA), the Sentry DSN (DSN), the name
// of the build's environment in Sentry (ENVIRONMENT), whether the person allowed crash reports
// (ALLOWED), and a key that must not reach a report (KEY). globalThis.crashTest lets the test
// change the answer and look inside.
import { app, BrowserWindow, ipcMain, session } from 'electron';
import { rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { crashRelease, type Redaction } from '../../consent/crash-report.ts';
import { CrashReports } from '../../desktop/crash-reports.ts';
import { rendererServer } from '../../desktop/renderer-server.ts';
import { applyWindowRules, beforeReady } from '../../desktop/window-rules.ts';

const env = process.env;
const data = env.KIT_DESKTOP_USER_DATA!;
app.setName('den-kit');
app.setPath('userData', data);
// Inside the test's folder on every system, so the test removes only what it made.
app.setPath('crashDumps', join(data, 'Crashpad'));
beforeReady(app);
// The test's Sentry is on this machine, with the test's own certificate.
app.commandLine.appendSwitch('host-resolver-rules', 'MAP sentry.test 127.0.0.1');
app.commandLine.appendSwitch('ignore-certificate-errors');
// Errors in the main process are read from the reports; without this, Sentry would show each in a dialog.
process.on('uncaughtException', () => {});

let allowed = env.ALLOWED === 'yes';
const reports = new CrashReports({
  dsn: env.DSN!,
  environment: env.ENVIRONMENT!,
  release: crashRelease(app.getVersion()),
  allowed: () => allowed,
  redactions: (): Redaction[] => [
    [homedir(), '~'],
    [env.KEY!, '[key]'],
  ],
  sentry: () => import('@sentry/electron/main'),
  clear: () => {
    for (const dir of [app.getPath('crashDumps'), join(data, 'sentry')])
      rmSync(dir, { recursive: true, force: true });
  },
});
let startedBeforeReady = false;
void reports.launch().then(() => {
  startedBeforeReady = allowed && !app.isReady();
});

void app.whenReady().then(async () => {
  const server = createServer();
  await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
  const appOrigin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  server.on('request', rendererServer(join(__dirname, 'renderer'), appOrigin));
  // What desktop/main.ts gives den-kit's preload, in a build that sends crash reports.
  ipcMain.on('den-kit:runtime', event => {
    event.returnValue = {
      webOrigin: null,
      data: {
        receiver: 'Example Studio',
        contact: 'privacy@example.com',
        policy: 'https://example.com/privacy',
        crashReports: { dsn: env.DSN, environment: env.ENVIRONMENT },
      },
    };
  });
  const win = new BrowserWindow({
    show: false,
    webPreferences: {
      preload: join(__dirname, 'preload.cjs'),
      additionalArguments: [`--den-kit-origin=${appOrigin}`],
      sandbox: true,
      contextIsolation: true,
    },
  });
  // Every connection of the window's session goes through den-kit's refusing proxy.
  await applyWindowRules({
    session: session.defaultSession,
    contents: win.webContents,
    appOrigin,
    direct: [],
  });
  (globalThis as unknown as { crashTest: unknown }).crashTest = {
    startedBeforeReady: () => startedBeforeReady,
    /** Sentry's channel for the page's reports has a listener once Sentry started. */
    listening: () => ipcMain.listenerCount('sentry-ipc.envelope'),
    folders: () => ({
      crashDumps: app.getPath('crashDumps'),
      queue: join(data, 'sentry'),
    }),
    /** The person's answer, as desktop/main.ts follows it. */
    allow: async (on: boolean) => {
      allowed = on;
      await reports.follow();
    },
    /** An error nobody catches, thrown from the app's own code. */
    throwInMain: (message: string) => {
      setTimeout(() => {
        throw new Error(message);
      });
    },
    crashPage: () => win.webContents.forcefullyCrashRenderer(),
  };
  await win.loadURL(`${appOrigin}/${allowed ? '?allowed' : ''}`);
});
