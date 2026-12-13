// Electron fixture for the sandbox window rules. Each work registers its own
// origins and devices and reads the same stored fixture build.
import { app, BrowserWindow, ipcMain, session } from 'electron';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createServer } from 'node:http';
import { fixtureBuild } from '../helpers/fixture-build.ts';
import { rendererServer } from '../../desktop/renderer-server.ts';
import { applyWindowRules, AUTOPLAY_POLICY, beforeReady } from '../../desktop/window-rules.ts';

const env = process.env;
app.setPath('userData', env.KIT_DESKTOP_USER_DATA!);
beforeReady(app);
// Chromium's WebRTC resolver uses absolute DNS names with a trailing dot.
// Keep both spellings of the allowed and blocked hosts on this machine.
app.commandLine.appendSwitch(
  'host-resolver-rules',
  ['allowed.test', 'allowed.test.', 'blocked.test', 'blocked.test.', '*.localhost']
    .map(name => `MAP ${name} 127.0.0.1`)
    .join(', '),
);
app.commandLine.appendSwitch('log-net-log', env.NETLOG!);
// A fake microphone and camera; whether a frame may use them is the window's permission rule.
app.commandLine.appendSwitch('use-fake-device-for-media-stream');
// The record server's certificate is the test's own.
app.commandLine.appendSwitch('ignore-certificate-errors');

void app.whenReady().then(async () => {
  const source = env.DEV;
  if (!source || !/^http:\/\/127\.0\.0\.1:\d+$/.test(source))
    throw new Error('Expected the local test file server.');
  const { build, content } = await fixtureBuild(name =>
    fetch(`${source}/${name}`, { redirect: 'error', signal: AbortSignal.timeout(5000) }),
  );
  const renderer = join(__dirname, 'renderer');
  writeFileSync(
    join(renderer, 'desktop.html'),
    `<!doctype html><title>den-kit test page</title><body>
<script>window.build = ${JSON.stringify(build)}</script>
<script type="module" src="/page.js"></script>`,
  );
  const server = createServer();
  server.on('upgrade', (_req, socket) => socket.destroy());
  await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
  const port = (server.address() as { port: number }).port;
  const appOrigin = `http://127.0.0.1:${port}`;
  server.on('request', rendererServer(renderer, appOrigin));
  const win = new BrowserWindow({
    show: false,
    webPreferences: {
      preload: join(__dirname, 'preload.cjs'),
      additionalArguments: [`--den-kit-origin=${appOrigin}`],
      sandbox: true,
      contextIsolation: true,
      autoplayPolicy: AUTOPLAY_POLICY,
    },
  });
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  const permissions = await applyWindowRules({
    session: session.defaultSession,
    contents: win.webContents,
    appOrigin,
    direct: [],
  });
  ipcMain.on('den-kit:runtime', event => {
    event.returnValue = {};
  });
  ipcMain.handle('den-kit:storage', (event, request) => {
    if (event.senderFrame !== win.webContents.mainFrame || request.op !== 'readContent')
      throw Error('Unexpected storage request.');
    if (request.hash === 'kick') return new TextEncoder().encode('RIFF....WAVE');
    if (request.hash === 'changed') return new TextEncoder().encode('<p>New build</p>');
    return content(request.hash);
  });
  ipcMain.handle('den-kit:work-permissions', (event, request) => {
    if (event.senderFrame !== win.webContents.mainFrame) throw Error('Unexpected frame.');
    return permissions(request);
  });
  await win.loadURL(`${appOrigin}/?${env.PART_QUERY}`);
});
