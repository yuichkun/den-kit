// Shared e2e harness: real Vite dev server + Chromium (Playwright library, the
// repo's existing browser-test style; no new test framework).
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createServer, type ViteDevServer } from 'vite';
import {
  chromium,
  errors as playwrightErrors,
  type Browser,
  type Page,
  type Request,
} from 'playwright';
import { createBridge, type Bridge } from '../../bridge/server.ts';
import type { AIAccess } from '../../src/host/ai.ts';
import type { AgentRuntime } from '../../bridge/runtime.ts';
import { startFakePod, type FakePod } from '../fakes/pod/fake-pod.ts';

export const kitRoot = fileURLToPath(new URL('../..', import.meta.url));

export function chromiumPath(): string | undefined {
  if (process.env.CHROMIUM_PATH) return process.env.CHROMIUM_PATH;
  for (const p of ['/opt/pw-browsers/chromium']) if (existsSync(p)) return p;
  return undefined;
}

export interface Harness {
  server: ViteDevServer;
  browser: Browser;
  url: string;
  bridge: Bridge | null;
  pod: FakePod | null;
  localBrowser?: boolean;
  close(): Promise<void>;
}

export interface HarnessOptions {
  port?: number;
  env?: Record<string, string>;
  /** Use Chromium's test devices for microphone capture. */
  fakeMicrophone?: boolean;
  /** Start the local AI bridge (default true). */
  bridge?: boolean;
  runtime?: AgentRuntime;
  access?: AIAccess;
  /** Use the browser sandbox and allow only loopback network access in this fixture. */
  localBrowser?: boolean;
  /** A pod for the screen project: the test stand-in (this machine's bash and npm), never BrowserPod. Off: no pod. */
  pod?: boolean;
}

export async function startHarness(options: HarnessOptions = {}): Promise<Harness> {
  for (const [k, v] of Object.entries(options.env ?? {})) process.env[k] = v;
  let bridge: Bridge | null = null;
  if (options.bridge !== false) {
    bridge = await createBridge({
      runtime: options.runtime,
      access: options.access,
    });
    process.env.KIT_BRIDGE_TOKEN = bridge.token;
    process.env.KIT_BRIDGE_PORT = String(bridge.port);
  } else {
    delete process.env.KIT_BRIDGE_TOKEN;
  }
  // The page learns the pod's address through virtual:kit-workspace when Vite loads it.
  process.env.KIT_POD_OFF = '1';
  const pod = options.pod ? await startFakePod() : null;
  if (pod) process.env.KIT_FAKE_POD_URL = pod.url;
  else delete process.env.KIT_FAKE_POD_URL;
  const server = await createServer({
    root: kitRoot,
    // Vite inlines source maps in every response. Keep the app's, but don't send a
    // fresh copy of the dependencies' sources to every isolated browser context.
    plugins: [
      {
        name: 'e2e-skip-dependency-maps',
        enforce: 'post',
        transform(code, id) {
          if (id.includes('/node_modules/')) return { code, map: { mappings: '' } };
        },
      },
    ],
    configFile: `${kitRoot}/vite.config.ts`,
    server: {
      port: options.port ?? 0,
      strictPort: false,
      host: '127.0.0.1',
      // Start transforming the page while Chromium launches.
      warmup: { clientFiles: ['./web/page.ts'] },
    },
    logLevel: 'error',
    clearScreen: false,
  });
  await server.listen();
  const url = server.resolvedUrls!.local[0]!;
  bridge?.setOrigins([new URL(url).origin]);
  // Ubuntu's installed Chrome can start its sandbox where the downloaded
  // headless shell cannot. Keep explicit browser paths and sandboxing intact.
  const executablePath = chromiumPath();
  const systemChrome =
    options.localBrowser &&
    !executablePath &&
    process.platform === 'linux' &&
    existsSync('/opt/google/chrome/chrome');
  let browser: Browser;
  try {
    browser = await chromium.launch({
      ...(systemChrome ? { channel: 'chrome' } : { executablePath }),
      ...(options.localBrowser ? { chromiumSandbox: true } : {}),
      args: options.localBrowser
        ? ['--autoplay-policy=no-user-gesture-required']
        : [
            '--no-sandbox',
            ...(options.fakeMicrophone ? ['--use-fake-device-for-media-stream'] : []),
            '--autoplay-policy=no-user-gesture-required',
            // Playwright disables third-party storage partitioning. Keep Chromium's
            // default so a work can register its worker inside the editor.
            '--disable-features=Translate,OptimizationHints,NetworkTimeServiceQuerying,AimEnabled',
          ],
    });
  } catch (error) {
    // A failed launch leaves no harness for the caller to close. Release the
    // listening servers so the test runner can report the original error.
    await Promise.allSettled([server.close(), bridge?.close(), pod?.close()]);
    throw error;
  }
  // close() uses the fields, so a test that replaces h.bridge (restart) still cleans up the live one.
  const h: Harness = {
    server,
    browser,
    url,
    bridge,
    pod,
    localBrowser: options.localBrowser,
    async close() {
      await h.browser.close();
      await h.server.close();
      await h.bridge?.close();
      await h.pod?.close();
    },
  };
  return h;
}

/** What reloadKit reports on a page from openKit: its unfinished requests (and when each started), response statuses, its last heartbeat. */
type Watch = { open: Map<Request, number>; status: WeakMap<Request, number>; heartbeat?: number };
const watched = new WeakMap<Page, Watch>();
const HEARTBEAT = 'kit-e2e-heartbeat';

export async function openKit(
  h: Harness,
  options: {
    clearStorage?: boolean;
    query?: string;
    /** Runs in the page before the app. */ initScript?: string;
    /** Click the start overlay (starts audio) like a user would. Default true. */ start?: boolean;
    /** Show the first-launch start screen (fresh storage); off by default so tests begin on the bass starter. */ startScreen?: boolean;
    viewport?: { width: number; height: number };
    /** The page to open: the development host (default) or another host's page, such as desktop.html. */ path?: string;
    /** Hold every font file back this many ms, from the first load on. */ holdFonts?: number;
  } = {},
): Promise<{ page: Page; errors: string[] }> {
  // A fresh context per page: isolated storage, so a page left open by a failed test cannot interfere.
  const context = await h.browser.newContext({
    viewport: options.viewport ?? { width: 1440, height: 900 },
  });
  const holdFonts = options.holdFonts;
  if (holdFonts)
    // Routing also keeps the files out of the cache.
    await context.route(/\.woff2(\?|$)/, async route => {
      await new Promise(resolve => setTimeout(resolve, holdFonts));
      await route.continue();
    });
  if (h.localBrowser)
    await context.route(/^https?:/, route =>
      ['127.0.0.1', 'localhost'].includes(new URL(route.request().url()).hostname)
        ? route.continue()
        : route.abort(),
    );
  const page = await context.newPage();
  // The context goes with its page; at the end of a file the browser may already be closing, which is fine.
  page.on('close', () => {
    context.close().catch(() => undefined);
  });
  const errors: string[] = [];
  page.on('pageerror', e => errors.push(`pageerror: ${e.message}`));
  page.on('console', m => {
    if (m.type() === 'error') errors.push(`console: ${m.text()}`);
  });
  const watch: Watch = { open: new Map(), status: new WeakMap() };
  watched.set(page, watch);
  page.on('request', r => watch.open.set(r, Date.now()));
  page.on('response', r => watch.status.set(r.request(), r.status()));
  page.on('requestfinished', r => watch.open.delete(r));
  page.on('requestfailed', r => watch.open.delete(r));
  page.on('console', m => {
    if (m.text() === HEARTBEAT) watch.heartbeat = Date.now();
  });
  // A heartbeat from the page's main thread, for reloadKit. Console messages still arrive while a navigation is pending;
  // page.evaluate then gets no answer, even from a page that still runs.
  await page.addInitScript(beat => {
    if (window.top === window) setInterval(() => console.debug(beat), 500);
  }, HEARTBEAT);
  if (options.clearStorage !== false)
    await page.addInitScript(() => {
      try {
        if (window === window.top && !sessionStorage.getItem('kit-e2e-keep')) {
          localStorage.clear();
          // The host's records (desktop/page/storage.ts): den-kit opens them once this is done.
          indexedDB.deleteDatabase('den-kit-records');
          indexedDB.deleteDatabase('den-kit-records-leaving');
          indexedDB.deleteDatabase('den-kit-records-let-go');
        }
      } catch {
        /* ignore */
      }
    });
  if (options.initScript) await page.addInitScript({ content: options.initScript });
  const query = options.startScreen
    ? (options.query ?? '')
    : `${options.query ? `${options.query}&` : '?'}noStart`;
  // Fonts held back hold back the load event too.
  await page.goto(h.url + (options.path ?? '') + query, {
    waitUntil: holdFonts ? 'domcontentloaded' : 'load',
  });
  await page.waitForFunction(
    () => (window as unknown as { __kit?: unknown }).__kit !== undefined,
    null,
    { timeout: 60000 },
  );
  if (options.start !== false) await startAudio(page);
  return { page, errors };
}

/** Click the full-screen start overlay and wait until it is gone (audio running). */
export async function startAudio(page: Page) {
  await page.click('[data-testid=start-overlay]');
  await page.waitForSelector('[data-testid=start-overlay]', { state: 'detached', timeout: 30000 });
}

/**
 * page.reload() on a page from openKit. A reload times out alike whether the old page never lets go or the new
 * document never comes back, so on a timeout the error also says what the page and its requests were doing.
 */
export async function reloadKit(page: Page) {
  const documents: Request[] = [];
  const onRequest = (r: Request) => {
    if (r.isNavigationRequest() && r.frame() === page.mainFrame()) documents.push(r);
  };
  page.on('request', onRequest);
  try {
    await page.reload();
  } catch (e) {
    if (e instanceof playwrightErrors.TimeoutError) {
      const message = e.message;
      e.message = `${message.trimEnd()}\n\n${await stalledReload(page, documents)}\n`;
      // The test runner prints the stack, which starts with the original message.
      if (e.stack?.includes(message)) e.stack = e.stack.replace(message, () => e.message);
    }
    throw e;
  } finally {
    page.off('request', onRequest);
  }
}

/** A record the page's host keeps, once it includes `text`: what a reload opens. */
export async function savedRecord(
  page: Page,
  key: string,
  text: string,
  timeout = 10000,
): Promise<string> {
  const end = Date.now() + timeout;
  for (;;) {
    const value = await page.evaluate(
      async ([key, text]) => {
        const kept: string | null = await (
          window as unknown as {
            __kit: { host: { storage: { read(key: string): Promise<string | null> } } };
          }
        ).__kit.host.storage.read(key);
        return kept?.includes(text) ? kept : null;
      },
      [key, text] as const,
    );
    if (value !== null) return value;
    if (Date.now() > end)
      throw new Error(`The host keeps no ${key} with “${text}” after ${timeout} ms.`);
    await page.waitForTimeout(100);
  }
}

/** What the page and its requests are doing once a reload has timed out. */
async function stalledReload(page: Page, documents: Request[]): Promise<string> {
  const now = Date.now();
  const watch = watched.get(page);
  if (!watch) return 'No more to say: the page is not from openKit.';
  const state = (r: Request) => {
    const start = watch.open.get(r),
      status = watch.status.get(r),
      failure = r.failure();
    if (start !== undefined)
      return `open for ${now - start} ms, ${status === undefined ? 'no response yet' : `response ${status}`}`;
    return failure ? `failed: ${failure.errorText}` : `finished, response ${status}`;
  };
  const open = [...watch.open.keys()].sort((a, b) => watch.open.get(a)! - watch.open.get(b)!);
  const lines = [
    'When the reload timed out:',
    `- the reload's document request: ${documents.length ? documents.map(r => `${r.url()}, ${state(r)}`).join('; ') : 'none sent'}`,
    `- the page's main thread: ${watch.heartbeat ? `last heartbeat ${now - watch.heartbeat} ms ago (one every 500 ms while it runs)` : 'no heartbeat yet'}`,
  ];
  const requests = [
    open.length
      ? `- ${open.length} ${open.length === 1 ? 'request' : 'requests'} open, oldest first:`
      : '- no requests open',
    ...open.slice(0, 20).map(r => `  - ${r.resourceType()} ${r.url().slice(0, 200)}: ${state(r)}`),
    ...(open.length > 20 ? [`  - and ${open.length - 20} more`] : []),
  ];
  // page.evaluate has no timeout of its own.
  let timer: ReturnType<typeof setTimeout> | undefined;
  const answer = await Promise.race([
    page
      .evaluate(() => ({
        readyState: document.readyState,
        engineState:
          (window as unknown as { __kit?: { engineState?: { value: string } } }).__kit?.engineState
            ?.value ?? null,
        documentAgeMs: Math.round(performance.now()),
      }))
      .then(
        s => `answered in ${Date.now() - now} ms: ${JSON.stringify(s)}`,
        (e: Error) => `failed after ${Date.now() - now} ms: ${e.message.split('\n')[0]}`,
      ),
    new Promise<string>(resolve => {
      timer = setTimeout(
        () => resolve('no answer within 3000 ms (none comes while a navigation is pending)'),
        3000,
      );
    }),
  ]);
  clearTimeout(timer);
  return [...lines, `- page.evaluate: ${answer}`, ...requests].join('\n');
}

/** Peak of the post-safety output over a short window, read from the engine's analyser. */
export async function outputPeak(page: Page, ms = 300): Promise<number> {
  return page.evaluate(async ms => {
    const kit = (window as unknown as { __kit: { engine: { outAnalyser: AnalyserNode | null } } })
      .__kit;
    const a = kit.engine.outAnalyser;
    if (!a) return -1;
    const data = new Float32Array(a.fftSize);
    let peak = 0;
    const end = performance.now() + ms;
    while (performance.now() < end) {
      a.getFloatTimeDomainData(data);
      for (const s of data) peak = Math.max(peak, Math.abs(s));
      await new Promise(r => setTimeout(r, 20));
    }
    return peak;
  }, ms);
}

/**
 * What the patch puts out and what reaches the speakers over the same `frames` frames, sample for sample: the left
 * and right channel of each, taken where the engine's two analysers sit.
 */
export async function recordOutput(
  page: Page,
  frames: number,
): Promise<{ patch: [number[], number[]]; speakers: [number[], number[]] }> {
  return page.evaluate(async frames => {
    const w = window as unknown as {
      __kit: {
        engine: { ctx: AudioContext; rawAnalyser: AnalyserNode; outAnalyser: AnalyserNode };
      };
      kitE2eRecorders?: number;
    };
    const { ctx, rawAnalyser, outAnalyser } = w.__kit.engine;
    // A processor name can be registered once in a context, so each recording has its own.
    const name = `kit-e2e-recorder-${(w.kitE2eRecorders = (w.kitE2eRecorders ?? 0) + 1)}`;
    // Both taps arrive in one process() call, so they line up; the first quanta pass while the taps connect.
    const source = `registerProcessor(${JSON.stringify(name)}, class extends AudioWorkletProcessor {
      constructor(options) {
        super();
        this.frames = options.processorOptions.frames;
        this.skip = 8;
        this.taken = 0;
        this.data = [0, 1, 2, 3].map(() => new Float32Array(this.frames));
      }
      process(inputs) {
        if (this.skip-- > 0) return true;
        const n = Math.min(128, this.frames - this.taken);
        for (let k = 0; k < 4; k++) {
          const channel = inputs[k >> 1][k & 1];
          if (channel) this.data[k].set(channel.subarray(0, n), this.taken);
        }
        this.taken += n;
        if (this.taken < this.frames) return true;
        this.port.postMessage(this.data);
        return false;
      }
    });`;
    const url = URL.createObjectURL(new Blob([source], { type: 'text/javascript' }));
    await ctx.audioWorklet.addModule(url);
    URL.revokeObjectURL(url);
    const recorder = new AudioWorkletNode(ctx, name, {
      numberOfInputs: 2,
      numberOfOutputs: 1,
      channelCount: 2,
      channelCountMode: 'explicit',
      processorOptions: { frames },
    });
    const recorded = new Promise<Float32Array[]>(resolve => {
      recorder.port.onmessage = event => resolve(event.data as Float32Array[]);
    });
    // A node is rendered only on a path to the destination; the silent gain keeps the recorder unheard.
    const sink = new GainNode(ctx, { gain: 0 });
    recorder.connect(sink).connect(ctx.destination);
    rawAnalyser.connect(recorder, 0, 0);
    outAnalyser.connect(recorder, 0, 1);
    const data = await recorded;
    rawAnalyser.disconnect(recorder);
    outAnalyser.disconnect(recorder);
    recorder.disconnect();
    sink.disconnect();
    const [patchL, patchR, speakersL, speakersR] = data.map(channel => Array.from(channel));
    return { patch: [patchL!, patchR!], speakers: [speakersL!, speakersR!] };
  }, frames);
}

/** The loudest frequency of the output over the next half second, from the engine's analyser. */
export async function outputLoudest(page: Page): Promise<{ hz: number; db: number }> {
  return page.evaluate(async () => {
    const a = (window as unknown as { __kit: { engine: { outAnalyser: AnalyserNode } } }).__kit
      .engine.outAnalyser;
    const bins = new Float32Array(a.frequencyBinCount);
    await new Promise(r => setTimeout(r, 500));
    a.getFloatFrequencyData(bins);
    let best = 0;
    for (let i = 1; i < bins.length; i++) if (bins[i]! > bins[best]!) best = i;
    return { hz: (best * a.context.sampleRate) / a.fftSize, db: bins[best]! };
  });
}

export async function waitCompiled(page: Page, timeout = 60000) {
  await page.waitForFunction(
    () => {
      // A page just loaded may not have its session yet (the host starts it after reading its records).
      const k = (window as unknown as { __kit?: { compile: { value: { is: string } } } }).__kit;
      return !!k && ['ok', 'error', 'empty'].includes(k.compile.value.is);
    },
    null,
    { timeout },
  );
  return page.evaluate(() => {
    const now = (
      window as unknown as { __kit: { compile: { value: { is: string; message?: string } } } }
    ).__kit.compile.value;
    return { status: now.is, message: now.message ?? '' };
  });
}
