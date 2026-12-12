// Electron fixture for the sandbox window rules. Each work registers its own
// origins and devices and reads the same stored fixture build.
import { app, BrowserWindow, session } from 'electron';
import { createServer } from 'node:http';
import { fixtureBuild } from '../helpers/fixture-build.ts';
import { SandboxServer } from '../../sandbox/desktop.ts';
import { applyWindowRules, AUTOPLAY_POLICY, beforeReady } from '../../desktop/window-rules.ts';
import { workPermission } from '../../desktop/permissions.ts';

const env = process.env;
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
  const refused: Array<{ work: string; blocked: string }> = [];
  const source = env.DEV;
  if (!source || !/^http:\/\/127\.0\.0\.1:\d+$/.test(source))
    throw new Error('Expected the local test file server.');
  const { build, content } = await fixtureBuild(name =>
    fetch(`${source}/${name}`, { redirect: 'error', signal: AbortSignal.timeout(5000) }),
  );
  const sandbox = new SandboxServer({
    port: 0,
    content,
    refused: (work, r) => refused.push({ work, blocked: r.blocked }),
  });
  const server = createServer((req, res) => {
    if (sandbox.handle(req, res)) return;
    if (req.headers.host !== `127.0.0.1:${sandbox.port}`) {
      res.writeHead(403).end();
      return;
    }
    res.writeHead(200, {
      'content-type': 'text/html',
      'cross-origin-opener-policy': 'same-origin',
      'cross-origin-embedder-policy': 'require-corp',
      'content-security-policy': `frame-src http://*.localhost:${sandbox.port}`,
    });
    res.end(`<!doctype html><title>den-kit test page</title><body>
<script>
  window.results = {};
  addEventListener('message', e => { if (e.data && e.data.work) window.results[e.data.work] = e.data; });
  for (const work of ['allowed', 'devices']) {
    const f = document.createElement('iframe');
    f.src = 'http://' + work + '.localhost:${sandbox.port}/part.html?work=' + work + '&${env.PART_QUERY}';
    f.allow = work === 'devices' ? "microphone 'src'; midi 'src'" : '';
    f.sandbox = 'allow-scripts allow-same-origin';
    document.body.appendChild(f);
  }
</script>`);
  });
  server.on('upgrade', (_req, socket) => socket.destroy());
  await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
  sandbox.port = (server.address() as { port: number }).port;
  const record = `https://allowed.test:${env.RECORD_PORT}`;
  sandbox.open('allowed', { origins: [record], devices: [], files: {}, build });
  sandbox.open('devices', {
    origins: [],
    devices: ['microphone', 'midi'],
    files: {},
    build,
  });
  const appOrigin = `http://127.0.0.1:${sandbox.port}`;
  const win = new BrowserWindow({
    show: false,
    webPreferences: { sandbox: true, contextIsolation: true, autoplayPolicy: AUTOPLAY_POLICY },
  });
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  await applyWindowRules({
    session: session.defaultSession,
    contents: win.webContents,
    sandbox,
    appOrigin,
    direct: [],
    permitted: (url, name, mainFrame, media) => {
      const work = mainFrame ? null : sandbox.workOf(url);
      return !!work && workPermission(sandbox.devices(work), name, media);
    },
  });
  (globalThis as unknown as { sandboxTest: unknown }).sandboxTest = {
    port: sandbox.port,
    secret: sandbox.secret,
    refused,
  };
  await win.loadURL(`${appOrigin}/`);
});
