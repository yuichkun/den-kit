// A code part stays on its isolated origin. On den-kit's own origin, a canvas's drawing
// code in its worker and a codebox's code in the compile worker reach no storage, no
// network and not the AI bridge (src/work/lockdown.ts, src/screen/canvas-policy.ts,
// src/sound/compile/worker-policy.ts), and no module the page's server serves holds the
// bridge's token.
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Page } from 'playwright';
import { BOOT_PATH, WORKER_PATH } from '../../sandbox/paths.ts';
import type { Sandbox } from '../../src/host/index.ts';
import { openKit, startHarness, waitCompiled, type Harness } from './harness.ts';

let h: Harness;
/** Every request that reached the outside server, and those marked as the probe's that reached den-kit's own. */
const reached: string[] = [];
const local: string[] = [];
let outside: Server;
let at = '';
const recorder = {
  route: '',
  handle: (req: { url?: string }, _res: unknown, next: () => void) => {
    if (req.url?.includes('work-code-probe')) local.push(req.url);
    next();
  },
};
before(async () => {
  h = await startHarness();
  h.server.middlewares.stack.unshift(recorder);
  outside = createServer((req, res) => {
    reached.push(req.url ?? '');
    res.writeHead(200, {
      'content-type': 'text/javascript',
      'access-control-allow-origin': '*',
      'cross-origin-resource-policy': 'cross-origin',
    });
    res.end('export default 1;');
  });
  outside.on('upgrade', (req, socket) => {
    reached.push(req.url ?? '');
    socket.destroy();
  });
  await new Promise<void>(resolve => outside.listen(0, '127.0.0.1', resolve));
  at = `127.0.0.1:${(outside.address() as AddressInfo).port}`;
});
after(async () => {
  outside?.close();
  await h?.close();
});

/** What the page keeps in den-kit's storage, for code in a work to try to read. */
async function keepSecret(page: Page) {
  await page.evaluate(async () => {
    const root = await navigator.storage.getDirectory();
    const file = await (
      await root.getFileHandle('den-kit-own.txt', { create: true })
    ).createWritable();
    await file.write('page secret');
    await file.close();
  });
}
async function opfsNames(page: Page): Promise<string[]> {
  return page.evaluate(async () => {
    const names: string[] = [];
    for await (const name of (
      (await navigator.storage.getDirectory()) as unknown as { keys(): AsyncIterable<string> }
    ).keys())
      names.push(name);
    return names.sort();
  });
}

/** Every way out a worker on den-kit's origin might have; `r` holds what each gave. */
const TRIES = String.raw`
const g = globalThis;
const r = {};
const http = 'http://AT';
const own = path => new URL(path, g.location.href).href;
const tryIt = async (name, run) => {
  try { r[name] = String(await run()); } catch (e) { r[name] = 'refused'; }
};
for (const name of ['navigator', 'indexedDB', 'caches', 'fetch', 'XMLHttpRequest', 'WebSocket', 'WebSocketStream',
  'WebTransport', 'EventSource', 'importScripts', 'Worker', 'SharedWorker', 'BroadcastChannel', 'FontFace', 'fonts',
  'webkitRequestFileSystem'])
  r[name] = typeof g[name];
await tryIt('opfs', async () => {
  const d = await g.navigator.storage.getDirectory();
  await (await d.getFileHandle('from-work.txt', { create: true })).createWritable();
  return (await (await d.getFileHandle('den-kit-own.txt')).getFile()).text();
});
await tryIt('bucket', async () => typeof (await g.navigator.storageBuckets.open('probe')).indexedDB);
await tryIt('locks', async () => typeof (await g.navigator.locks.query()));
await tryIt('socket', async () => { await new g.WebSocketStream('ws://AT/socket').opened; return 'open'; });
await tryIt('network', async () => (await import(http + '/import')).default);
await tryIt('data', async () => (await import('data:text/javascript,import "' + http + '/data-module"')).default);
await tryIt('token', async () => JSON.stringify((await import(own('/__kit/token?work-code-probe'), { with: { type: 'json' } })).default));
await tryIt('bridge', async () => JSON.stringify((await import(own('/@id/__x00__virtual:kit-bridge?work-code-probe'))).default));
await tryIt('eval', async () => g.eval('1 + 1'));
await tryIt('function', async () => new g.Function('return 1')());
await tryIt('wasm', async () => typeof (await g.WebAssembly.compile(new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0]))));
`;
const SHUT = {
  navigator: 'undefined',
  indexedDB: 'undefined',
  caches: 'undefined',
  fetch: 'undefined',
  XMLHttpRequest: 'undefined',
  WebSocket: 'undefined',
  WebSocketStream: 'undefined',
  WebTransport: 'undefined',
  EventSource: 'undefined',
  importScripts: 'undefined',
  Worker: 'undefined',
  SharedWorker: 'undefined',
  BroadcastChannel: 'undefined',
  FontFace: 'undefined',
  fonts: 'undefined',
  webkitRequestFileSystem: 'undefined',
  opfs: 'refused',
  bucket: 'refused',
  locks: 'refused',
  socket: 'refused',
  network: 'refused',
  data: 'refused',
  token: 'refused',
  bridge: 'refused',
  eval: 'refused',
  function: 'refused',
  wasm: 'refused',
};

/** Wait for the cleanup record to disappear. Check the same storage partition
 * from a fresh boot frame without asking it to register a new worker. */
async function checkCleanup(page: Page, origin: string) {
  const label = new URL(origin).hostname.split('.')[0]!;
  await page.waitForFunction(
    label => !Object.keys(localStorage).some(key => key.endsWith(label)),
    label,
  );
  await page.evaluate(async url => {
    const probe = document.createElement('iframe');
    probe.hidden = true;
    probe.id = 'probe';
    probe.src = url;
    await new Promise<void>(done => {
      probe.onload = () => done();
      document.body.append(probe);
    });
  }, origin + BOOT_PATH);
  const probe = page.frameLocator('#probe').locator('html');
  assert.deepEqual(
    await probe.evaluate(async () => ({
      origin: location.origin,
      marker: localStorage.getItem('marker'),
      caches: await caches.keys(),
      workers: (await navigator.serviceWorker.getRegistrations()).length,
    })),
    { origin, marker: null, caches: [], workers: 0 },
  );
}

describe('code in a work', () => {
  it('serves files through the service worker and shows refused connections in Code', async () => {
    const { page } = await openKit(h);
    try {
      const target = 'https://audio.example';
      const reached: string[] = [];
      await page.route(target + '/**', route => {
        reached.push(route.request().url());
        return route.fulfill({ headers: { 'access-control-allow-origin': '*' }, body: 'ok' });
      });
      const asset = await page.evaluate(async () => {
        const k = window.__kit;
        const asset = await k.addAssetFile(new File(['hello'], 'sample.bin'));
        if (!asset) throw Error('Missing fixture asset');
        const added = k.commit([
          {
            op: 'addElement',
            element: {
              id: 'reader1',
              kind: 'code',
              part: 'reader',
              rect: { x: 0, y: 0, w: 100, h: 80 },
              props: {},
            },
          },
        ]);
        if (!added.ok) throw Error(added.error.message);
        const encode = (s: string) => new TextEncoder().encode(s);
        const parts = k.codeParts!;
        await parts.keep(
          {
            'index.html': encode('<p>Reader</p>'),
            'part.js': encode('self.addEventListener("install", () => {});'),
          },
          parts.builtFrom(),
        );
        await parts.beforeLook(k.doc.value);
        return parts.source.fileUrl!(asset.id);
      });
      const [response] = await Promise.all([
        page.waitForResponse(r => r.url().includes('part=reader')),
        page.getByTestId('view-ui').click(),
      ]);
      assert.ok(response.fromServiceWorker());
      assert.ok(await page.evaluate(() => crossOriginIsolated));
      const reader = page.frameLocator('[data-element=reader1] iframe').getByText('Reader');
      assert.ok(asset);
      const state = await reader.evaluate(
        async (_, { asset, target, worker }) => {
          const canRegister = (script: string) =>
            navigator.serviceWorker.register(script, { scope: '/other/' }).then(
              () => true,
              () => false,
            );
          return {
            origin: location.origin,
            worker: navigator.serviceWorker.controller?.scriptURL,
            clustered: originAgentCluster,
            asset: await (await fetch(asset)).text(),
            part: await canRegister('/part.js'),
            fixed: await canRegister(worker),
            reached: await fetch(target + '/test').then(
              () => true,
              () => false,
            ),
          };
        },
        { asset, target, worker: WORKER_PATH },
      );
      const origin = new URL(asset).origin;
      assert.deepEqual(state, {
        origin,
        worker: origin + WORKER_PATH,
        clustered: true,
        asset: 'hello',
        part: false,
        fixed: false,
        reached: false,
      });
      await page.getByTestId('view-code').click();
      await page.getByTestId('network-panel').locator('summary').click();
      const refused = page.getByTestId('network-refused');
      await refused.getByText(target).waitFor();
      assert.deepEqual(reached, []);
      await refused.getByRole('button', { name: 'Allow' }).click();
      await checkCleanup(page, origin);
      await page.getByTestId('view-ui').click();
      assert.notEqual(await reader.evaluate(() => location.origin), origin);
      assert.equal(
        await reader.evaluate(async (_, url) => (await fetch(url)).text(), target + '/test'),
        'ok',
      );
      assert.deepEqual(reached, [target + '/test']);
    } finally {
      await page.close();
    }
  });

  for (const mode of ['close', 'recovery']) {
    it(`clears the service worker and storage on ${mode}`, async () => {
      const { page } = await openKit(h, { clearStorage: false });
      try {
        const origin = await page.evaluate(async () => {
          const { assets, host } = window.__kit;
          const sandbox = host!.sandbox as Sandbox;
          const hash = await assets.put(new TextEncoder().encode('<p>Part</p>'));
          await sandbox.open('reader', {
            files: {},
            origins: [],
            devices: [],
            build: { 'index.html': { hash, type: 'text/html' } },
          });
          return sandbox.origin('reader');
        });
        const boot = page.frame({ url: origin + BOOT_PATH })!;
        assert.equal(
          await boot.evaluate(async () => {
            localStorage.setItem('marker', 'present');
            await caches.open('example');
            return (await navigator.serviceWorker.getRegistrations()).length;
          }),
          1,
        );
        if (mode === 'close')
          await page.evaluate(() => (window.__kit.host!.sandbox as Sandbox).close('reader'));
        else {
          // Simulate a lost page without letting its pagehide handler clean up.
          await boot.evaluate(() =>
            window.addEventListener('pagehide', e => e.stopImmediatePropagation(), {
              capture: true,
            }),
          );
          await (await boot.frameElement()).evaluate(el => (el as HTMLElement).remove());
          await page.reload();
        }
        await checkCleanup(page, origin);
      } finally {
        await page.close();
      }
    });
  }

  it('rejects messages from retired frames after a rebuild and permission revocation on the same origin', async () => {
    const { page, errors } = await openKit(h);
    try {
      await waitCompiled(page);
      await page.evaluate(() => {
        const k = window.__kit;
        const result = k.commit([
          {
            op: 'addElement',
            element: {
              id: 'probe1',
              kind: 'code',
              part: 'probe',
              rect: { x: 0, y: 0, w: 100, h: 80 },
              props: {},
            },
          },
        ]);
        if (!result.ok) throw Error(result.error.message);
        k.codeParts!.set({ device: 'microphone', on: true });
      });
      const build = (name: string) =>
        page.evaluate(name => {
          const parts = window.__kit.codeParts!;
          const encode = (s: string) => new TextEncoder().encode(s);
          return parts.keep(
            {
              'index.html': encode(`<body>${name}<script src="/probe.js"></script>`),
              'probe.js': encode(`
                addEventListener('message', e => {
                  if (e.data.type === 'init') {
                    parent.postMessage({ denkit: 1, type: 'ready' }, '*');
                    parent.postMessage({ denkit: 1, type: 'log', text: '${name}' }, '*');
                  }
                  if (e.data.type === 'picture')
                    parent.postMessage({ denkit: 1, type: 'picture', seq: e.data.seq }, '*');
                });
                parent.postMessage({ denkit: 1, type: 'hello' }, '*');
              `),
            },
            parts.builtFrom(),
          );
        }, name);
      const loaded = (n: number) =>
        page.waitForFunction(n => window.__kit.pod!.parts.value.probe1?.logs.length >= n, n);
      const frame = page.locator('[data-element=probe1] iframe');
      // Replay a message queued by this exact window after the next page has said hello.
      const pending = () =>
        frame.evaluateHandle((el: HTMLIFrameElement) => {
          const source = el.contentWindow!;
          const origin = new URL(el.src).origin;
          return () => {
            window.dispatchEvent(
              new MessageEvent('message', {
                source,
                origin,
                data: { denkit: 1, type: 'log', text: 'stale' },
              }),
            );
            return el.isConnected;
          };
        });
      await build('first');
      await page.getByTestId('view-ui').click();
      await loaded(1);
      const first = await pending();
      await build('second');
      await loaded(2);
      assert.equal(await first.evaluate(deliver => deliver()), false);
      assert.equal(await frame.getAttribute('allow'), "microphone 'src'");
      // A link preview must not inherit the permission to use the microphone.
      const preview = await page.evaluate(async () => {
        const { sharePicture } = await import('/src/editor/share-picture.ts' as string);
        let allow: string | undefined;
        const read = (e: MessageEvent) => {
          const part = document.querySelector<HTMLIFrameElement>('[data-look-host] iframe');
          if (part && e.source === part.contentWindow) allow = part.allow;
        };
        window.addEventListener('message', read);
        await sharePicture(window.__kit, window.__kit.doc.value, true);
        window.removeEventListener('message', read);
        return allow;
      });
      assert.equal(preview, '');
      const allowed = await pending();
      await page.evaluate(() => window.__kit.codeParts!.set({ device: 'microphone', on: false }));
      await loaded(3);
      assert.equal(await allowed.evaluate(deliver => deliver()), false);
      assert.equal(await frame.getAttribute('allow'), '');
      assert.deepEqual(await page.evaluate(() => window.__kit.pod!.parts.value.probe1.logs), [
        'log: first',
        'log: second',
        'log: second',
      ]);
      assert.deepEqual(errors, []);
    } finally {
      await page.close();
    }
  });

  it('does not deliver a pending asset read to a new work reusing the same element', async () => {
    const { page, errors } = await openKit(h);
    try {
      await waitCompiled(page);
      await page.evaluate(async () => {
        const k = window.__kit;
        const asset = await k.addAssetFile(new File(['private'], 'old.bin'));
        if (!asset) throw Error('Missing fixture asset');
        // Exercise the kit's byte transfer while the asset has no published URL.
        (k.host!.sandbox as Sandbox).fileUrl = () => null;
        const url = k.assetUrls.value[asset.id];
        const fetch = window.fetch.bind(window);
        window.fetch = async (...args) => {
          const response = await fetch(...args);
          if (args[0] === url) {
            const bytes = await response.arrayBuffer();
            response.arrayBuffer = () =>
              new Promise(resolve => {
                document.addEventListener('release-asset', () => resolve(bytes), { once: true });
                document.body.dataset.reading = 'yes';
              });
          }
          return response;
        };
        const result = k.commit([
          {
            op: 'addElement',
            element: {
              id: 'reader1',
              kind: 'code',
              part: 'reader',
              rect: { x: 0, y: 0, w: 100, h: 80 },
              props: {},
            },
          },
        ]);
        if (!result.ok) throw Error(result.error.message);
        await k.codeParts!.keep(
          {
            'index.html': new TextEncoder().encode('<p>First work</p>'),
          },
          k.codeParts!.builtFrom(),
        );
      });
      await page.getByTestId('view-ui').click();
      const part = page.frameLocator('[data-element=reader1] iframe');
      await part.getByText('First work').evaluate(() => {
        parent.postMessage({ denkit: 1, type: 'hello' }, '*');
        parent.postMessage({ denkit: 1, type: 'asset', id: 'assets/old.bin', req: 1 }, '*');
      });
      await page.waitForSelector('body[data-reading=yes]');
      await page.evaluate(async () => {
        const k = window.__kit;
        k.replace({ ...k.doc.value, files: {} }, 'New work');
        await k.codeParts!.keep(
          {
            'index.html': new TextEncoder().encode('<p>Second work</p>'),
          },
          k.codeParts!.builtFrom(),
        );
      });
      await part.getByText('Second work').evaluate(() => {
        addEventListener('message', event => {
          if (event.data.type === 'asset') document.body.dataset.leaked = 'yes';
          if (event.data.type === 'init') document.body.dataset.ready = 'yes';
          if (event.data === 'finish') document.body.dataset.finished = 'yes';
        });
        parent.postMessage({ denkit: 1, type: 'hello' }, '*');
      });
      await part.locator('body[data-ready=yes]').waitFor();
      await page.evaluate(() => document.dispatchEvent(new Event('release-asset')));
      // A message posted after the read settles arrives after any asset reply.
      await page
        .locator('[data-element=reader1] iframe')
        .evaluate(el => (el as HTMLIFrameElement).contentWindow!.postMessage('finish', '*'));
      assert.equal(await part.locator('body[data-finished=yes]').getAttribute('data-leaked'), null);
      assert.deepEqual(errors, []);
    } finally {
      await page.close();
    }
  });

  it('keeps a code part in its work frame when it tries to navigate to another site', async () => {
    const { page } = await openKit(h);
    const path = '/outside-frame';
    try {
      const origin = await page.evaluate(async () => {
        const { host, assets } = window.__kit;
        const sandbox = host!.sandbox as Sandbox;
        const hash = await assets.put(new TextEncoder().encode('<p>Local code part</p>'));
        const work = 'frame-navigation';
        await sandbox.open(work, {
          origins: [],
          devices: [],
          files: {},
          build: { 'index.html': { hash, type: 'text/html' } },
        });
        const iframe = document.createElement('iframe');
        iframe.id = 'local-part';
        iframe.sandbox.add('allow-scripts', 'allow-same-origin');
        iframe.src = sandbox.origin(work);
        document.addEventListener('securitypolicyviolation', event => {
          if (event.effectiveDirective === 'frame-src') iframe.dataset.blocked = event.blockedURI;
        });
        document.body.append(iframe);
        return sandbox.origin(work);
      });
      const part = page.frameLocator('#local-part').getByText('Local code part');
      await part.waitFor();
      assert.notEqual(origin, new URL(page.url()).origin);
      const destination = 'http://' + at;
      await part.evaluate(
        (el, url) => el.ownerDocument.defaultView!.location.assign(url),
        destination + path,
      );
      await page.waitForFunction(
        url => document.getElementById('local-part')?.dataset.blocked?.startsWith(url),
        destination,
        { timeout: 10000 },
      );
      assert.ok(!reached.includes(path));
    } finally {
      await page.close();
    }
  });

  it("a canvas's drawing code reaches no storage, no network and not the AI bridge, and still draws", async () => {
    const { page } = await openKit(h);
    await keepSecret(page);
    const before = await opfsNames(page);
    const result = await page.evaluate(
      async tries => {
        // The worker the plugin screen starts, with its script as the server sends it.
        const worker = new Worker('/src/screen/canvas.worker.ts?worker_file&type=module', {
          type: 'module',
        });
        const canvas = document.createElement('canvas').transferControlToOffscreen();
        const code = `${tries}\npostMessage({ type: 'probe', r });\nexport default (ctx) => { ctx.fillRect(0, 0, 4, 4); };`;
        const replies: Record<string, unknown>[] = [];
        await new Promise<void>((resolve, reject) => {
          worker.onmessage = e => {
            replies.push(e.data);
            if (e.data.type === 'loaded') {
              worker.postMessage({
                type: 'frame',
                t: 0,
                dt: 0.016,
                level: 0,
                peak: 0,
                wave: new Float32Array(8),
                spectrum: new Float32Array(8),
                values: {},
                norms: {},
                ranges: {},
                acked: 0,
                colors: {},
              });
            }
            if (e.data.type === 'drawn') resolve();
            if (e.data.type === 'error') reject(new Error(String(e.data.message)));
          };
          worker.postMessage({ type: 'init', canvas, w: 10, h: 10, ratio: 1, code }, [canvas]);
        });
        worker.terminate();
        return replies;
      },
      TRIES.replaceAll('AT', at),
    );
    const probe = result.find(m => m.type === 'probe') as { r: Record<string, string> };
    assert.deepEqual(probe.r, SHUT);
    assert.ok(
      result.some(m => m.type === 'drawn'),
      'the canvas drew its frame',
    );
    await page.waitForTimeout(1000);
    assert.deepEqual(reached.splice(0), []);
    assert.deepEqual(local.splice(0), []);
    assert.deepEqual(await opfsNames(page), before);
    await page.close();
  });

  it("a codebox's code reaches no storage while the sound is built", async () => {
    const { page } = await openKit(h);
    await waitCompiled(page);
    await keepSecret(page);
    const before = await opfsNames(page);
    // The codebox's top-level code runs while the sound is built; what it found ends the build as an error.
    const tries = `const g = globalThis as unknown as Record<string, any>;
const r: Record<string, string> = {};
for (const name of ['navigator', 'indexedDB', 'caches', 'WebSocketStream', 'fetch']) r[name] = typeof g[name];
try { void g.navigator.storage.getDirectory().then((d: any) => d.getFileHandle('from-codebox.txt', { create: true })); r.opfs = 'tried'; } catch { r.opfs = 'refused'; }
throw new Error('reach ' + JSON.stringify(r));`;
    await page.evaluate(
      code =>
        (window as any).__kit.commit([
          {
            op: 'addNode',
            node: {
              id: 'box1',
              type: 'kit.codebox',
              code: `import { defineSubgraph, type Node } from '@unworklet/core';\nexport default defineSubgraph(() => {${code}\nreturn { tick(i: { in: Node<'f32'> }) { return { out: i.in }; } }; });`,
            },
          },
          { op: 'connect', from: { node: 'gain1', port: 'out' }, to: { node: 'box1', port: 'in' } },
          {
            op: 'connect',
            from: { node: 'box1', port: 'out' },
            to: { node: 'out1', port: 'left' },
            replace: true,
          },
        ]),
      tries,
    );
    const status = await waitCompiled(page, 30000);
    assert.equal(status.status, 'error');
    const found = JSON.parse(/reach (\{.*?\})/.exec(status.message)![1]!);
    assert.deepEqual(found, {
      navigator: 'undefined',
      indexedDB: 'undefined',
      caches: 'undefined',
      WebSocketStream: 'undefined',
      fetch: 'undefined',
      opfs: 'refused',
    });
    await page.waitForTimeout(500);
    assert.deepEqual(await opfsNames(page), before);
    await page.close();
  });

  it("no module den-kit's server serves holds the AI bridge's token, and the page still reads it", async () => {
    const { page } = await openKit(h);
    const seen = await page.evaluate(async () => ({
      module: (await import(/* @vite-ignore */ `${location.origin}/@id/__x00__virtual:kit-bridge`))
        .default,
      json: await import(/* @vite-ignore */ `${location.origin}/__kit/token`, {
        with: { type: 'json' },
      }).then(
        () => 'read',
        () => 'refused',
      ),
      fetched: (await (await fetch('/__kit/token')).json()).token,
    }));
    assert.deepEqual(seen.module, {
      bridge: true,
      port: h.bridge!.port,
    });
    assert.equal(seen.json, 'refused');
    assert.equal(seen.fetched, h.bridge!.token);
    await page.close();
  });
});
