// Exercise work origins and the window rules in Electron. Only the embedded
// frames see the work's files. The page receives reports of blocked requests.
// A video of the window goes to the page itself and to no frame inside it.
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createSocket, type Socket } from 'node:dgram';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, request, type Server } from 'node:http';
import { createServer as createHttpsServer } from 'node:https';
import { createServer as createTcpServer, type Server as TcpServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { _electron as electron, type ElectronApplication, type Page } from 'playwright';
import { WebSocketServer } from 'ws';
import { buildWorkFiles } from '../../scripts/work-files.ts';

const root = fileURLToPath(new URL('../..', import.meta.url));
const dir = mkdtempSync(join(tmpdir(), 'den-kit-sandbox-test-'));
const hits: Array<{ host: string; path: string }> = [];
const turn = { allowed: 0, blocked: 0 };
let stunPackets = 0;
const closers: Array<() => void> = [];
let app: ElectronApplication;
let page: Page;
let ports: { record: number; dev: number; stun: number; turnAllowed: number; turnBlocked: number };

const listen = async (server: Server | TcpServer) => {
  await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
  closers.push(() => server.close());
  return (server.address() as { port: number }).port;
};

/** The code part: every way a page has to reach out, then every way to leave its frame. */
const PART_JS = String.raw`
const q = new URLSearchParams(location.search);
const work = q.get('work');
const out = { work, origin: location.origin, controlled: !!navigator.serviceWorker.controller, shell: typeof window.denKitShell };
document.body.textContent = 'First build';
out.text = document.body.innerText;
localStorage.setItem('mark', work);
const asset = q.get('asset');
const response = await fetch(asset);
out.asset = { status: response.status, type: response.headers.get('content-type'), body: await response.text() };
out.head = await (await fetch(asset, { method: 'HEAD' })).text();
out.missing = await Promise.all(['/assets/kick.wav', '/constructor', '/missing'].map(path => fetch(path).then(r => r.status)));
out.registration = await navigator.serviceWorker.register('/assets/part.js').then(() => 'registered', () => 'refused');
const settle = (p, ms = 3000) => Promise.race([p, new Promise(r => setTimeout(() => r('timeout'), ms))]);
const tries = [];
for (const name of ['allowed', 'blocked']) {
  const base = 'https://' + name + '.test:' + q.get('record');
  const tag = base + '/' + work + '/' + name;
  tries.push(settle(fetch(tag + '/fetch', { mode: 'no-cors' }).then(() => 'reached', () => 'refused')));
  tries.push(settle(new Promise(r => {
    const ws = new WebSocket(base.replace('https', 'wss') + '/' + work + '/' + name + '/ws');
    ws.onopen = () => r('open'); ws.onerror = () => r('refused');
  })));
  new Image().src = tag + '/img';
  try { navigator.sendBeacon(tag + '/beacon', 'x'); } catch {}
  const link = document.createElement('link');
  link.rel = 'prefetch'; link.href = tag + '/prefetch'; document.head.append(link);
  new Worker('/assets/worker.js?target=' + encodeURIComponent(tag + '/worker'));
  try {
    new Worker(URL.createObjectURL(new Blob(['fetch(' + JSON.stringify(tag + '/blob-worker') + ').catch(() => {})'], { type: 'text/javascript' })));
  } catch {}
}
const dns = document.createElement('link');
dns.rel = 'dns-prefetch'; dns.href = '//prefetch.test'; document.head.append(dns);
if (work === 'allowed') {
  const pc = new RTCPeerConnection({ iceServers: [
    { urls: 'stun:127.0.0.1:' + q.get('stun') },
    { urls: 'turn:allowed.test:' + q.get('turnAllowed') + '?transport=tcp', username: 'u', credential: 'p' },
    { urls: 'turn:blocked.test:' + q.get('turnBlocked') + '?transport=tcp', username: 'u', credential: 'p' },
  ] });
  pc.createDataChannel('x');
  pc.createOffer().then(o => pc.setLocalDescription(o));
}
out.gum = await settle(navigator.mediaDevices.getUserMedia({ audio: true }).then(() => 'granted', () => 'denied'));
out.camera = await settle(navigator.mediaDevices.getUserMedia({ video: true }).then(stream => {
  const state = stream.getVideoTracks()[0]?.readyState;
  stream.getTracks().forEach(track => track.stop());
  return state;
}, error => error.name), 10000);
out.midiPermission = await settle(navigator.permissions.query({ name: 'midi', sysex: true }).then(s => s.state));
out.midi = await settle(navigator.requestMIDIAccess().then(() => 'granted', e => {
  out.midiError = e.name;
  return 'denied';
}));
out.display = await settle(navigator.mediaDevices.getDisplayMedia({ video: true }).then(stream => {
  stream.getTracks().forEach(track => track.stop());
  return 'granted';
}, () => 'denied'));
out.tries = await Promise.all(tries);
parent.postMessage(out, '*');
// Leaving the frame: none of these may reach anywhere, not even an allowed origin.
await new Promise(r => setTimeout(r, 1500));
const away = 'https://allowed.test:' + q.get('record') + '/' + work + '/away';
try { window.open(away + '/popup'); } catch {}
try { top.location.href = away + '/top'; } catch {}
const form = document.createElement('form');
form.action = away + '/form'; form.method = 'GET'; document.body.append(form);
try { form.submit(); } catch {}
const meta = document.createElement('meta');
meta.httpEquiv = 'refresh'; meta.content = '0;url=' + away + '/meta'; document.head.append(meta);
setTimeout(() => { location.href = away + '/location'; }, 300);
`;

before(async () => {
  // A record server for allowed.test and blocked.test (HTTPS: the frames are a secure context).
  execFileSync(
    'openssl',
    [
      'req',
      '-x509',
      '-newkey',
      'rsa:2048',
      '-nodes',
      '-days',
      '1',
      '-subj',
      '/CN=allowed.test',
      '-keyout',
      join(dir, 'key.pem'),
      '-out',
      join(dir, 'cert.pem'),
    ],
    { stdio: 'ignore' },
  );
  const record = createHttpsServer(
    { key: readFileSync(join(dir, 'key.pem')), cert: readFileSync(join(dir, 'cert.pem')) },
    (req, res) => {
      hits.push({ host: String(req.headers.host), path: String(req.url) });
      res.writeHead(200, { 'access-control-allow-origin': '*' }).end('ok');
    },
  );
  const wss = new WebSocketServer({ server: record });
  wss.on('connection', (_ws, req) =>
    hits.push({ host: String(req.headers.host), path: String(req.url) }),
  );
  closers.push(() => wss.close());
  const stun: Socket = createSocket('udp4');
  stun.on('message', () => stunPackets++);
  await new Promise<void>(r => stun.bind(0, '127.0.0.1', r));
  closers.push(() => stun.close());
  const tcp = (name: 'allowed' | 'blocked') =>
    createTcpServer(socket => {
      turn[name]++;
      socket.destroy();
    });
  // The fixture app copies these static files into its build before opening either work.
  const dev = createServer((req, res) => {
    const path = new URL(req.url ?? '/', 'http://dev').pathname;
    if (path === '/part.html')
      res
        .writeHead(200, { 'content-type': 'text/html' })
        .end('<!doctype html><script type="module" src="/assets/part.js"></script>');
    else if (path === '/assets/part.js')
      res.writeHead(200, { 'content-type': 'text/javascript' }).end(PART_JS);
    else if (path === '/assets/worker.js')
      res
        .writeHead(200, { 'content-type': 'text/javascript' })
        .end("fetch(new URL(location.href).searchParams.get('target')).catch(() => {});");
    else res.writeHead(404).end();
  });
  ports = {
    record: await listen(record),
    dev: await listen(dev),
    stun: (stun.address() as { port: number }).port,
    turnAllowed: await listen(tcp('allowed')),
    turnBlocked: await listen(tcp('blocked')),
  };
  // The test app, bundled like the desktop app's main process.
  await build({
    entryPoints: {
      main: join(root, 'test/desktop/app.ts'),
      preload: join(root, 'desktop/preload.ts'),
    },
    outdir: dir,
    outExtension: { '.js': '.cjs' },
    platform: 'node',
    format: 'cjs',
    bundle: true,
    external: ['electron'],
    target: 'node24',
    logLevel: 'error',
  });
  await build({
    entryPoints: [join(root, 'test/desktop/page.ts')],
    outfile: join(dir, 'renderer', 'page.js'),
    bundle: true,
    platform: 'browser',
    format: 'esm',
  });
  mkdirSync(join(dir, 'work-origin'));
  for (const [name, bytes] of Object.entries(await buildWorkFiles()))
    writeFileSync(join(dir, 'work-origin', name), bytes);
  app = await electron.launch({
    args: [join(dir, 'main.cjs')],
    env: {
      ...process.env,
      DEV: `http://127.0.0.1:${ports.dev}`,
      KIT_DESKTOP_USER_DATA: join(dir, 'profile'),
      PART_QUERY: `record=${ports.record}&stun=${ports.stun}&turnAllowed=${ports.turnAllowed}&turnBlocked=${ports.turnBlocked}`,
      NETLOG: join(dir, 'netlog.json'),
    },
    timeout: 60000,
  });
  page = await app.firstWindow();
  await page.waitForFunction(() => Object.keys((window as any).results ?? {}).length === 2, null, {
    timeout: 30000,
  });
  // The frames tried to leave; give those attempts time to land if they could.
  await new Promise(r => setTimeout(r, 3000));
});

after(async () => {
  await app?.close();
  for (const close of closers) close();
  rmSync(dir, { recursive: true, force: true });
});

const reached = (path: string) => hits.some(h => h.path === path);

describe('the sandbox in Electron', () => {
  it("a code part reaches the origins allowed for its work, by fetch, WebSocket, beacon and workers' fetch; nothing else", () => {
    for (const way of ['fetch', 'ws', 'beacon', 'worker', 'blob-worker'])
      assert.ok(
        reached(`/allowed/allowed/${way}`),
        `${way} to the allowed origin: ${JSON.stringify(hits)}`,
      );
    // An allowed origin opens connections only: no pictures from it (a prefetch is a fetch).
    assert.ok(!reached('/allowed/allowed/img'));
    // Nothing reaches a host that is not allowed, and the other work has no allowed host at all.
    assert.deepEqual(
      hits.filter(h => h.path.includes('/blocked') || h.path.startsWith('/devices/')),
      [],
    );
  });

  it('its frame cannot leave: no popup, top navigation, form, meta refresh or location change reaches anywhere', () => {
    assert.deepEqual(
      hits.filter(h => h.path.includes('/away/')),
      [],
    );
  });

  it('no DNS prefetching, no WebRTC over UDP, and TURN over TCP only to an allowed host', () => {
    assert.doesNotMatch(readFileSync(join(dir, 'netlog.json'), 'utf8'), /prefetch\.test/);
    assert.equal(stunPackets, 0, 'no STUN packet left over UDP');
    assert.equal(turn.blocked, 0, 'TURN to a host that is not allowed');
    assert.ok(turn.allowed > 0, 'TURN to the allowed host goes through');
  });

  it('grants MIDI permission only to the work that has it enabled', async () => {
    const results = await page.evaluate(() => (window as any).results);
    assert.equal(results.devices.midiPermission, 'granted');
    assert.equal(results.allowed.midiPermission, 'denied');
  });

  it('gives a video of the window to the page itself, and to no code part', async () => {
    await page.click('#own-video');
    await page.waitForFunction(() => (window as any).ownVideo !== undefined);
    assert.equal(await page.evaluate(() => (window as any).ownVideo), 'browser');
    const results = await page.evaluate(() => (window as any).results);
    assert.deepEqual([results.allowed.display, results.devices.display], ['denied', 'denied']);
  });

  it('grants camera access only to the work that allows it, even when both frames ask', async () => {
    const results = await page.evaluate(() => (window as any).results);
    assert.equal(results.allowed.camera, 'live');
    assert.equal(results.devices.camera, 'NotAllowedError');
  });

  it("devices follow the frame's work", async () => {
    const results = await page.evaluate(() => (window as any).results);
    assert.deepEqual(
      { gum: results.devices.gum, midi: results.devices.midi },
      { gum: 'granted', midi: 'granted' },
      results.devices.midiError,
    );
    assert.deepEqual(
      { gum: results.allowed.gum, midi: results.allowed.midi },
      { gum: 'denied', midi: 'denied' },
    );
  });

  it('serves each frame through its own worker and reports blocked requests', async () => {
    const { results, refused, isolated } = await page.evaluate(() => ({
      results: (window as any).results,
      refused: (window as any).refused as Array<{
        work: string;
        blocked: string;
        directive: string;
      }>,
      isolated: crossOriginIsolated,
    }));
    assert.equal(isolated, true);
    assert.notEqual(results.allowed.origin, results.devices.origin);
    for (const work of ['allowed', 'devices']) {
      const result = results[work];
      assert.equal(result.controlled, true);
      assert.equal(result.shell, 'undefined');
      assert.equal(result.registration, 'refused');
      assert.deepEqual(result.missing, [404, 404, 404]);
      assert.ok(
        refused.some(
          r =>
            r.work === work && r.blocked.includes('blocked.test') && r.directive === 'connect-src',
        ),
        JSON.stringify(refused),
      );
    }
    assert.deepEqual(results.allowed.asset, {
      status: 200,
      type: 'audio/wav',
      body: 'RIFF....WAVE',
    });
    assert.equal(results.allowed.head, '');
    assert.equal(results.devices.asset.status, 404);

    // Direct requests never get a work's files, even with the correct host and referrer.
    const { host, port } = new URL(results.allowed.origin);
    const status = await new Promise<number>((resolve, reject) => {
      const req = request(
        {
          host: '127.0.0.1',
          port,
          path: '/part.html',
          headers: { host, 'sec-fetch-dest': 'iframe', referer: page.url() },
        },
        res => {
          res.resume();
          resolve(res.statusCode ?? 0);
        },
      );
      req.on('error', reject);
      req.end();
    });
    assert.equal(status, 404);
  });

  it('renders the replacement build and clears the origin when the work closes', async () => {
    const body = page.frameLocator('#allowed').locator('body');
    assert.equal(await page.evaluate(() => (window as any).results.allowed.text), 'First build');
    const origin = await page.evaluate(async () => {
      await (window as any).rebuild();
      return (window as any).results.allowed.origin;
    });
    await body.getByText('New build').waitFor();
    assert.equal(await body.evaluate(() => localStorage.getItem('mark')), 'allowed');
    await page.evaluate(async origin => {
      await (window as any).sandbox.dispose();
      const probe = document.createElement('iframe');
      probe.id = 'cleanup';
      probe.src = origin + '/boot.html';
      document.body.appendChild(probe);
    }, origin);
    assert.equal(await page.locator('iframe[csp]').count(), 0);
    const state = await page
      .frameLocator('#cleanup')
      .locator('script[src="/boot.js"]')
      .evaluate(async () => ({
        origin: location.origin,
        mark: localStorage.getItem('mark'),
        registrations: (await navigator.serviceWorker.getRegistrations()).length,
      }));
    assert.deepEqual(state, { origin, mark: null, registrations: 0 });
  });
});
