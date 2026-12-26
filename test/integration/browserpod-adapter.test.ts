import { mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vite-plus/test';
import { shallowRef } from 'vue';
import { catalog } from '../../src/sound/blocks/index.ts';
import { starter } from '../../src/work/starters.ts';
import { applyIntents, type Intent } from '../../src/work/ops.ts';
import { AssetStore } from '../../src/work/asset-store.ts';
import { PodSession, statusFix } from '../../src/workspace/pod-session.ts';
import { starterPart } from '../../src/workspace/template.ts';
import { kitFiles } from '../../src/screen/kit-files.ts';
import { framedWorkspace } from '../../web/framed-workspace.ts';
import { testSession } from '../helpers/test-session.ts';
import { answerPart } from '../../sandbox/part.ts';
import type { BrowserPod, FetchInit } from '@leaningtech/browserpod';
import {
  bootBrowserPod,
  BrowserPodHost,
  isolationProblem,
  parseEnv,
  plainBytes,
  requireBrowserFeatures,
} from '../../desktop/page/browserpod.ts';
import { MockBrowserPod, resizableBuffer } from '../fakes/pod/mock-browserpod.ts';

const resizable = (buffer: ArrayBufferLike) =>
  (buffer as { resizable?: boolean }).resizable === true;
/** A browser's TextDecoder: it refuses resizable buffers, which Node's accepts. */
const NodeDecoder = globalThis.TextDecoder;
class BrowserDecoder extends NodeDecoder {
  override decode(input?: AllowSharedBufferSource, options?: TextDecodeOptions): string {
    const buffer =
      input instanceof ArrayBuffer ? input : ArrayBuffer.isView(input) ? input.buffer : null;
    if (buffer && resizable(buffer))
      throw new TypeError(
        "Failed to execute 'decode' on 'TextDecoder': The provided ArrayBuffer value must not be resizable",
      );
    return super.decode(input, options);
  }
}
beforeAll(() => {
  globalThis.TextDecoder = BrowserDecoder;
});
afterAll(() => {
  globalThis.TextDecoder = NodeDecoder;
});

describe("BrowserPod adapter (against a stand-in with BrowserPod's API)", () => {
  let root: string, home: string, mock: MockBrowserPod, host: BrowserPodHost;
  beforeAll(async () => {
    // The folder as a shell names it: a Mac's temporary folder is behind a link.
    root = realpathSync(mkdtempSync(join(tmpdir(), 'den-kit-mock-bp-')));
    home = join(root, 'home', 'user');
    mkdirSync(home, { recursive: true });
    mock = new MockBrowserPod({ home });
    host = new BrowserPodHost(mock as unknown as BrowserPod);
    await host.init();
  });
  afterAll(() => {
    mock?.dispose();
    if (root) rmSync(root, { recursive: true, force: true });
  });

  it('says why a tab is not cross-origin isolated, and what fixes it', () => {
    const good = {
      href: 'http://127.0.0.1:5180/?x',
      secure: true,
      framed: false,
      headers: { coop: 'same-origin', coep: 'require-corp' },
      serviceWorker: false,
    };
    expect(
      isolationProblem({ ...good, href: 'http://192.168.1.5:5180/', secure: false }),
    ).toMatchObject({
      reason: expect.stringContaining('http://192.168.1.5:5180 is not a secure address'),
      fix: expect.stringContaining('http://127.0.0.1:5180/'),
    });
    expect(isolationProblem({ ...good, framed: true })).toMatchObject({
      reason: expect.stringContaining('inside another page'),
      fix: 'Open http://127.0.0.1:5180/ in a tab of its own (Chrome recommended).',
    });
    expect(isolationProblem({ ...good, headers: null }).fix).toContain('still running');
    expect(isolationProblem({ ...good, headers: { coop: null, coep: null } })).toMatchObject({
      reason: 'the server sends COOP "none" and COEP "none" with this page',
      fix: expect.stringContaining('Another server may be answering on http://127.0.0.1:5180'),
    });
    expect(
      isolationProblem({ ...good, headers: { coop: 'same-origin', coep: 'credentialless' } })
        .reason,
    ).toContain('this tab was not isolated');
    expect(isolationProblem({ ...good, serviceWorker: true })).toMatchObject({
      reason: expect.stringContaining('a service worker left on this address by another app'),
      fix: expect.stringContaining('Unregister for http://127.0.0.1:5180'),
    });
    expect(isolationProblem(good)).toMatchObject({
      fix: expect.stringContaining('incognito window'),
    });
  });
  it("copies output out of resizable buffers (BrowserPod's memory) before decoding it", () => {
    const memory = resizableBuffer(8, 64);
    new Uint8Array(memory).set([0, 104, 105, 33, 0, 0, 0, 0]);
    const whole = plainBytes(memory);
    expect([resizable(whole.buffer), whole.byteLength]).toEqual([false, 8]);
    const part = plainBytes(new Uint8Array(memory, 1, 3));
    expect([resizable(part.buffer), new BrowserDecoder().decode(part)]).toEqual([false, 'hi!']);
    expect(() => new BrowserDecoder().decode(memory)).toThrow(/must not be resizable/);
  });
  it('reads env and export -p lines', () => {
    expect(parseEnv('HOME=/home/user\nPATH=/usr/bin:/bin\nPWD=/x\nA=b=c\n  junk')).toEqual({
      HOME: '/home/user',
      PATH: '/usr/bin:/bin',
      A: 'b=c',
    });
    expect(
      parseEnv(
        'declare -x HOME="/home/user"\ndeclare -x Q="say \\"hi\\" \\$x"\ndeclare -x SHLVL="1"',
      ),
    ).toEqual({ HOME: '/home/user', Q: 'say "hi" $x' });
  });
  it("reads the pod's own environment first (without passing one), then passes it back with every command", async () => {
    expect(mock.runs[0]!.env).toBeUndefined();
    expect(host.home).toBe(home);
    const r = await host.run(
      'printf "%s|%s|%s" "$HOME" "$CI" "$(command -v node >/dev/null && echo node-found)"',
      { cwd: home },
    );
    expect(r).toMatchObject({ exitCode: 0, output: `${home}|1|node-found`, timedOut: false });
    const env = mock.runs.at(-1)!.env!;
    expect(env.some(v => v.startsWith('PATH='))).toBe(true);
    expect(env).toContain(`HOME=${home}`);
  });
  it('uses Bash for startup and preserves the result of a short command with a deadline', async () => {
    // BrowserPod 4.3.1's timeout executable can end even the initial env with signal 15.
    expect(mock.runs[0]!.executable).toBe('bash');
    const r = await host.run('echo ready; exit 3', { cwd: home, timeoutMs: 60_000 });
    expect(mock.runs.at(-1)!.executable).toBe('bash');
    expect(r).toMatchObject({ exitCode: 3, output: 'ready', timedOut: false });
  });
  it('keeps a fast command’s status when it finishes before the supervisor waits', async () => {
    const run = mock.run.bind(mock);
    const delayed = vi.spyOn(mock, 'run').mockImplementation((executable, args, options) => {
      // Yield until Bash has observed the completed job. Some versions do not mark
      // the job as notified until "jobs" lists it, so a bare sleep can miss the race.
      expect(args[1]).toContain('task=$!');
      args[1] = args[1].replace('task=$!', 'task=$!\nsleep 0.1\njobs >/dev/null');
      return run(executable, args, options);
    });
    try {
      expect(await host.run('echo ready; exit 3', { cwd: home, timeoutMs: 800 })).toMatchObject({
        exitCode: 3,
        output: 'ready',
        timedOut: false,
      });
    } finally {
      delayed.mockRestore();
    }
  });
  it('gives the exit status, the output (both streams) and works in the folder asked', async () => {
    expect(await host.run('echo out; echo err >&2; exit 3', { cwd: home })).toMatchObject({
      exitCode: 3,
      output: 'out\nerr',
    });
    expect((await host.run('pwd', { cwd: root })).output).toBe(root);
    // A command's own exit or cd ends in its own shell.
    expect((await host.run('cd /; exit 0', { cwd: home })).exitCode).toBe(0);
  });
  it('preserves terminal order across alternating stdout and stderr writes before exit', async () => {
    const r = await host.run(
      'for ((i=0; i<50; i++)); do printf "out-%s\\n" "$i"; printf "err-%s\\n" "$i" >&2; done; exit 3',
      { cwd: home },
    );
    expect(r).toMatchObject({
      exitCode: 3,
      output: Array.from({ length: 50 }, (_, i) => `out-${i}\nerr-${i}`).join('\n'),
    });
  });
  it('output in pieces that split lines and characters, progress lines, and a look-alike marker', async () => {
    const pieces: string[] = [];
    const r = await host.run(
      "printf 'Hello, café☕ world\\n'; printf '[1/2]\\r[2/2]\\n'; echo '<<den-kit-exit:fake:0>>'; exit 4",
      { cwd: home, onOutput: t => pieces.push(t) },
    );
    expect(r.exitCode).toBe(4);
    expect(r.output).toBe('Hello, café☕ world\n[2/2]\n<<den-kit-exit:fake:0>>');
    expect(pieces.length).toBeGreaterThan(3);
    expect(pieces.join('')).not.toMatch(/�/);
  });
  it('a command that runs too long is interrupted and said so', async () => {
    const t0 = Date.now();
    const r = await host.run('sleep 20', { cwd: home, timeoutMs: 800 });
    expect(r).toMatchObject({ timedOut: true, exitCode: null });
    expect(Date.now() - t0).toBeLessThan(6000);
    expect(await host.run('echo ready', { cwd: home, timeoutMs: 5000 })).toMatchObject({
      exitCode: 0,
      timedOut: false,
      output: 'ready',
    });
  });
  it('stops a child that ignores the first timeout signal before releasing its terminal', async () => {
    // The background job inherits the terminal. If it survives the group kill,
    // the terminal stays open until it prints the second line and exits.
    const command = '(trap "" TERM; echo started; sleep 8; echo leaked) & wait';
    const r = await host.run(command, { cwd: home, timeoutMs: 800 });
    expect(r).toMatchObject({ timedOut: true, exitCode: null });
    expect(r.output).toContain('started');
    expect(r.output).not.toContain('leaked');
    expect(r.ms).toBeLessThan(6000);
  });
  it('files: written whole (a shorter text leaves no old tail), read back in pieces, folders made, missing files are null', async () => {
    const long = `${'å'.repeat(3000)}\nend\n`;
    await host.writeFile(`${home}/work/src/parts/a.ts`, long);
    expect(await host.readFile(`${home}/work/src/parts/a.ts`)).toBe(long);
    await host.writeFile(`${home}/work/src/parts/a.ts`, 'short');
    expect(await host.readFile(`${home}/work/src/parts/a.ts`)).toBe('short');
    await host.writeFile(`${home}/work/empty.txt`, '');
    expect(await host.readFile(`${home}/work/empty.txt`)).toBe('');
    expect(await host.readFile(`${home}/work/missing.ts`)).toBeNull();
  });
  it('reuses a terminal for a long sequence of commands', async () => {
    const before = mock.terminals;
    for (let i = 0; i < 128; i++)
      expect(await host.run('echo ' + i)).toMatchObject({ exitCode: 0, output: String(i) });
    expect(mock.terminals).toBe(before);
  });

  it('explains an incompatible browser before requesting the runtime', async () => {
    vi.stubGlobal('crossOriginIsolated', true);
    vi.stubGlobal('WebAssembly', undefined);
    try {
      await expect(requireBrowserFeatures()).rejects.toMatchObject({
        name: 'PodUnavailable',
        message: 'This browser lacks resizable WebAssembly memory.',
        fix: 'Update the browser and open den-kit again.',
      });
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('uses the work disk and a closed fetch network, and explains a runtime disk lock', async () => {
    const boot = vi.fn(async () => mock);
    const sdk = {
      createFetchNetwork: vi.fn(
        async (options: { fetch(url: string, init: FetchInit): Promise<Response> }) => options,
      ),
      opinionatedFetch: (url: string, init: FetchInit) => init.defaultFetch(url, init),
      boot,
    };
    vi.stubGlobal('navigator', {
      locks: {
        request: async (name: string, _options: LockOptions, grant: LockGrantedCallback<void>) =>
          grant({ name, mode: 'exclusive' }),
      },
    });
    vi.doMock('@leaningtech/browserpod', () => ({ BrowserPod: sdk }));
    try {
      const work = await bootBrowserPod({ work: 'alpha' });
      const network = sdk.createFetchNetwork.mock.calls[0]![0];
      expect(boot.mock.calls[0]).toEqual([{ storageKey: 'den-kit-work-alpha', network }]);
      const defaultFetch = vi.fn(async () => new Response('fixture'));
      const fetchPackage = () =>
        network.fetch('https://registry.npmjs.org/package', { defaultFetch });
      expect((await fetchPackage()).status).toBe(403);
      await work.network(true);
      expect((await fetchPackage()).status).toBe(200);
      await work.network(false);
      expect((await fetchPackage()).status).toBe(403);
      expect(defaultFetch).toHaveBeenCalledTimes(1);

      boot.mockRejectedValueOnce(new Error('Device already opened in another tab'));
      await expect(bootBrowserPod({ work: 'beta' })).rejects.toMatchObject({
        name: 'PodUnavailable',
        message: 'This work is open in another window.',
        fix: 'Close that window and try again.',
      });
      expect(boot.mock.calls[1]).toEqual([
        { storageKey: 'den-kit-work-beta', network: sdk.createFetchNetwork.mock.calls[1]![0] },
      ]);
    } finally {
      vi.doUnmock('@leaningtech/browserpod');
      vi.unstubAllGlobals();
    }
  });
});

describe('a BrowserPod disk that makes its writes after sync', () => {
  /** The image of a home's disk: the pod's scripts in it, once the worker has written them. */
  function disk(home: string, keepsUp: () => boolean) {
    const reads = { busy: 0, behind: 0 };
    const image = {
      async getFile() {
        const run = join(home, '.den-kit', 'run');
        const files = keepsUp() ? readdirSync(run).map(name => readFileSync(join(run, name))) : [];
        if (!files.length) reads.behind++;
        // Blocks of 1024 bytes, after more than one read's worth of other files.
        const blocks = files.map(bytes => {
          const block = new Uint8Array(Math.ceil(bytes.length / 1024) * 1024);
          block.set(bytes);
          return block;
        });
        const file = new File([new Uint8Array(5 * 1024 * 1024), ...blocks], 'image');
        if (reads.behind !== 2) return file;
        // The worker writes while the page reads.
        reads.busy++;
        return {
          size: file.size,
          slice: () => ({
            arrayBuffer: async () => {
              throw new DOMException('The file changed.', 'NotReadableError');
            },
          }),
        };
      },
    };
    return { reads, image: async () => image as unknown as FileSystemFileHandle };
  }
  async function pod(image: (home: string) => () => Promise<FileSystemFileHandle | null>) {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'den-kit-mock-bp-disk-')));
    const home = join(root, 'home', 'user');
    mkdirSync(home, { recursive: true });
    const mock = new MockBrowserPod({ home });
    const host = new BrowserPodHost(
      mock as unknown as BrowserPod,
      undefined,
      undefined,
      image(home),
    );
    await host.init();
    return {
      host,
      close() {
        mock.dispose();
        rmSync(root, { recursive: true, force: true });
      },
    };
  }

  it('settles only once the disk holds a write made after everything else', async () => {
    let keepsUp = false;
    let state!: ReturnType<typeof disk>;
    const { host, close } = await pod(home => (state = disk(home, () => keepsUp)).image);
    try {
      // An earlier settle's mark says nothing about this one.
      keepsUp = true;
      await host.settle();
      keepsUp = false;
      let settled = false;
      const done = host.settle().then(() => {
        settled = true;
      });
      await vi.waitFor(() => expect(state.reads.behind).toBeGreaterThan(4));
      expect(state.reads.busy).toBeGreaterThan(0);
      expect(settled).toBe(false);
      keepsUp = true;
      await done;
    } finally {
      close();
    }
  });

  it('rejects when it cannot read the disk', async () => {
    const { host, close } = await pod(() => async () => {
      throw new DOMException('No access.', 'SecurityError');
    });
    try {
      await expect(host.settle()).rejects.toThrow('No access.');
    } finally {
      close();
    }
  });
});

describe('the pod session through the BrowserPod adapter', () => {
  let root: string, mock: MockBrowserPod, pod: PodSession;
  const doc = shallowRef(starter('bass', catalog));
  const create = vi.fn(async () => {
    const host = new BrowserPodHost(mock as unknown as BrowserPod);
    await host.init();
    return host;
  });
  const commit = (intents: Intent[]) => {
    doc.value = applyIntents(doc.value, intents, catalog).doc;
    return { ok: true as const };
  };
  beforeAll(async () => {
    root = mkdtempSync(join(tmpdir(), 'den-kit-mock-bp-session-'));
    const home = join(root, 'home', 'user');
    mkdirSync(home, { recursive: true });
    mock = new MockBrowserPod({ home });
    pod = new PodSession(
      { catalog, doc, assets: new AssetStore(), soundAssets: () => [], commit },
      { is: 'available', workspace: { kind: 'browserpod', create } },
      kitFiles(),
    );
  });
  afterAll(() => {
    pod?.dispose();
    mock?.dispose();
    if (root) rmSync(root, { recursive: true, force: true });
  });

  async function build() {
    const files = await pod.buildParts(doc.value);
    if (!files || files === 'changed') throw Error('The current project was not built.');
    return files;
  }
  it('boots once (git, npm install, Vite), runs TypeScript and ESLint, reads a new part back, and serves it', async () => {
    const [a, b] = await Promise.all([pod.ensure(), pod.ensure()]);
    expect(a).toBe(b);
    expect(create).toHaveBeenCalledTimes(1);
    expect(pod.status.value.is).toBe('ready');
    expect((await pod.bash('git log --oneline', { who: 'ai' })).output).toContain('den-kit: start');
    await pod.writeFile('src/parts/meter.ts', starterPart('meter'));
    const checked = await pod.bash('npm run check && npm run lint', { who: 'ai' });
    expect(checked.exitCode, checked.output).toBe(0);
    let landed: Intent[] = [];
    const { changes } = await pod.keepChanges(intents => {
      landed = intents;
      return commit(intents);
    });
    expect(changes['src/parts/meter.ts']).toBe('new');
    expect(landed).toEqual([
      {
        op: 'setProjectFiles',
        files: expect.objectContaining({ 'src/parts/meter.ts': starterPart('meter') }),
      },
    ]);
    const files = await build();
    const editor = 'https://editor.example';
    const origin = 'https://work.example';
    const get = (path: string, dest: 'iframe' | 'script') =>
      answerPart(
        new Request(origin + '/' + path, {
          headers: { 'sec-fetch-dest': dest },
          referrer: dest === 'iframe' ? editor : origin,
        }),
        async name =>
          files[name]
            ? {
                page: editor,
                origins: [],
                workers: 'blob:',
                type: name.endsWith('.html') ? 'text/html' : 'text/javascript',
                bytes: files[name],
              }
            : null,
        () => {},
      );
    const page = await get('?part=meter', 'iframe');
    expect(page.status).toBe(200);
    expect(page.headers.get('cross-origin-embedder-policy')).toBe('require-corp');
    const html = await page.text();
    expect(html).toContain('script');
    expect(html).toContain('assets/');
    const script = Object.keys(files).find(
      name => name.startsWith('assets/meter-') && name.endsWith('.js'),
    );
    expect(script).toBeDefined();
    const part = await get(script!, 'script');
    expect(part.status).toBe(200);
    expect(await part.text()).toContain('canvas');
  }, 240_000);

  it('builds new folders and their subsequent edits without restarting the builder', async () => {
    const host = await pod.ensure();
    const first = 'den-kit-adapter-first',
      second = 'den-kit-adapter-second';
    await pod.bash(
      'mkdir -p src/lib && echo \'export const n = "den-kit-adapter-first";\' > src/lib/n.ts',
      { who: 'ai' },
    );
    await pod.writeFile(
      'src/parts/meter.ts',
      "import { n } from '../lib/n';\n" + starterPart('meter').replace("'Colour'", 'n'),
    );
    const keep = async (kind: 'new' | 'changed') => {
      const { changes, refused } = await pod.keepChanges(commit);
      expect(refused).toBeUndefined();
      expect(changes['src/lib/n.ts']).toBe(kind);
    };
    await keep('new');
    const output = async () =>
      Object.values(await build())
        .map(bytes => new TextDecoder().decode(bytes))
        .join('\n');
    expect(await output()).toContain(first);
    await pod.bash('echo \'export const n = "den-kit-adapter-second";\' > src/lib/n.ts', {
      who: 'ai',
    });
    await keep('changed');
    const next = await output();
    expect(next).toContain(second);
    expect(next).not.toContain(first);
    expect(
      mock.runs.filter(r => r.args.some(a => a.endsWith('/.den-kit/run/build.sh'))),
    ).toHaveLength(1);
    expect(await pod.ensure()).toBe(host);
  }, 60_000);
});

describe('project startup in a work frame', () => {
  // Let the real workspace exchange messages with the frame through its private port.
  function frames(connect: (work: string, port: MessagePort) => void) {
    const removed = vi.fn();
    const boot = vi.fn(({ work }: { work: string }, origin: string, [port]: MessagePort[]) => {
      expect(origin).toBe('http://localhost:5180');
      connect(work, port);
    });
    vi.stubGlobal('crossOriginIsolated', true);
    vi.stubGlobal('WebAssembly', { Memory: { prototype: { toResizableBuffer() {} } } });
    vi.stubGlobal('location', { origin: 'http://localhost:5180' });
    vi.stubGlobal('document', {
      body: { append() {} },
      createElement: () => ({
        contentDocument: {
          createElement: () => ({}),
          head: { append: (script: { onload(): void }) => script.onload() },
        },
        contentWindow: { postMessage: boot },
        remove: removed,
      }),
    });
    return { boot, removed };
  }
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('shares a slow start and removes its frame at the deadline before retrying', async () => {
    const kit = testSession();
    kit.loadStarter('bass');
    const pod = new PodSession(kit, { is: 'available', workspace: framedWorkspace }, kitFiles());
    vi.useFakeTimers();
    const { boot, removed } = frames(() => {});
    try {
      const pending = pod.ensure();
      expect(pod.ensure()).toBe(pending);
      await vi.advanceTimersByTimeAsync(0);
      expect(boot).toHaveBeenCalledTimes(1);
      expect(boot.mock.calls[0]![0].work).toBe(kit.doc.value.id);
      const failed = expect(pending).rejects.toThrow('too long to start');
      await vi.advanceTimersByTimeAsync(300_000);
      await failed;
      expect(removed).toHaveBeenCalledTimes(1);
      expect(pod.status.value.is).toBe('unavailable');
      expect(statusFix(pod.status.value)).toMatch(/try/i);
      const retry = expect(pod.ensure()).rejects.toThrow('too long to start');
      await vi.advanceTimersByTimeAsync(0);
      expect(boot).toHaveBeenCalledTimes(2);
      await vi.advanceTimersByTimeAsync(300_000);
      await retry;
      expect(removed).toHaveBeenCalledTimes(2);
    } finally {
      pod.dispose();
    }
  });

  it('bounds the page check before opening a work frame', async () => {
    vi.useFakeTimers();
    const { boot } = frames(() => {});
    vi.stubGlobal('crossOriginIsolated', false);
    vi.stubGlobal('location', { href: 'http://localhost:5180' });
    vi.stubGlobal('isSecureContext', true);
    vi.stubGlobal('window', { top: null });
    vi.stubGlobal('fetch', () => new Promise(() => {}));
    const failed = expect(framedWorkspace.create('a')).rejects.toThrow();
    await vi.advanceTimersByTimeAsync(10_000);
    await failed;
    expect(boot).not.toHaveBeenCalled();
  });

  it('releases a stalled work frame before retrying and leaves the long-lived builder alone until then', async () => {
    const { removed } = frames((work, port) => {
      port.postMessage({ id: 0, result: { home: '/home/' + work } });
    });
    const host = await framedWorkspace.create('a');
    vi.useFakeTimers();
    try {
      const builder = host.start('build', 'serve');
      await vi.advanceTimersByTimeAsync(130_000);
      expect(builder.running).toBe(true);
      const done = expect(builder.done).rejects.toThrow('closed');
      const failed = expect(host.writeFile('file', 'text')).rejects.toThrow(/did not respond/);
      await vi.advanceTimersByTimeAsync(120_000);
      await Promise.all([failed, done]);
      expect(host.closed).toBe(true);
      expect(removed).toHaveBeenCalledTimes(1);
      await expect(host.readFile('file')).rejects.toThrow('closed');
    } finally {
      host.dispose!();
    }
  });

  it('isolates each work and rejects old commands when the frame closes', async () => {
    const { removed } = frames((work, port) => {
      port.postMessage({ id: 0, result: { home: '/home/' + work } });
      port.onmessage = ({ data }) => {
        if (data.method === 'readFile') port.postMessage({ id: data.id, result: work });
      };
    });
    const first = await framedWorkspace.create('a');
    const second = await framedWorkspace.create('b');
    try {
      expect(first.home).toBe('/home/a');
      expect(await first.readFile('file')).toBe('a');
      const pending = first.run('waiting');
      first.dispose!();
      await expect(pending).rejects.toThrow('closed');
      await expect(first.readFile('file')).rejects.toThrow('closed');
      expect(await second.readFile('file')).toBe('b');
    } finally {
      second.dispose!();
    }
    expect(removed).toHaveBeenCalledTimes(2);
  });
});
