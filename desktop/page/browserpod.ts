// The BrowserPod runtime inside a work's own frame. Each live process leases a
// terminal until exit. Later commands reuse it, including after a timeout.
import type { BrowserPod as Pod, Terminal, FetchInit } from '@leaningtech/browserpod';
import { withDeadline } from '../../src/work/deadline.ts';
import type { PodHost, PodProcess, PodRunOptions, PodRunResult } from '../../src/host/workspace.ts';
import { MAX_OUTPUT, PodUnavailable, cleanOutput, keepEnd } from '../../src/workspace/pod-io.ts';

// BrowserPod's timeout can terminate even a short command before it produces
// output. Let the pod's Bash supervise both jobs and reap them before the
// terminal is reused. Job control gives the command its own process group.
// Start an executable for each job so the background command does not
// depend on forking a running shell inside the WebAssembly runtime.
// A named wait keeps an already completed command's status. The command
// cancels the timer, so only a normal exit from sleep means the deadline won.
const TIMED_COMMAND = `set -m
sleep "$0" &
timer=$!
bash -c '
  bash "$@"
  status=$?
  kill "$0" 2>/dev/null
  exit "$status"
' "$timer" "$@" &
task=$!
if wait "$timer" 2>/dev/null; then
  kill -TERM -- "-$task" 2>/dev/null || kill -TERM "$task" 2>/dev/null
  sleep 2
  kill -KILL -- "-$task" 2>/dev/null || kill -KILL "$task" 2>/dev/null
  wait "$task" 2>/dev/null
  exit 124
fi
wait "$task" 2>/dev/null
exit "$?"`;

/**
 * Stop every process in the pod but den-kit's own, then make sure none is left (exit 1 and the
 * ones left when some are). Kept: this script's shell, the runner line it runs under
 * (DEN_KIT_RUNNER, which only that line sets), the ps it lists with, process 0 and init, and
 * those with no command line (ps shows them in brackets: they have exited, or are the
 * machine's own). On BrowserPod's machine (CheerpOS) every process has parent 0, so den-kit's
 * cannot be told by their parents, and a name can be anything a process says, brackets
 * included: only its command line in /proc tells. Elsewhere (a test running this adapter on its
 * own computer) it does nothing.
 */
export const STOP_ALL = `case "$(uname -r)" in *cheerpos*) ;; *) exit 0 ;; esac
listing=$(mktemp "\${TMPDIR:-/tmp}/den-kit-processes.XXXXXX" 2>/dev/null ||
  mktemp "$HOME/.den-kit/processes.XXXXXX") || exit 1
trap 'rm -f "$listing"' EXIT
pass() {
  ps -o pid,args > "$listing" & lister=$!
  # Nothing listed is not nothing running.
  wait "$lister" && [ -s "$listing" ] || { echo "The processes could not be listed."; exit 1; }
  left=""
  while read -r pid args || [ -n "$pid" ]; do
    case "$pid" in '' | *[!0-9]*) continue ;; esac
    case "$args" in '['*) [ "$(head -c 1 "/proc/$pid/cmdline" 2>/dev/null | wc -c)" -gt 0 ] || continue ;; esac
    case " $$ \${DEN_KIT_RUNNER:-} $lister 0 1 " in *" $pid "*) continue ;; esac
    left="$left $pid"
    [ -n "$1" ] && kill "$1" "$pid" 2>/dev/null
  done < "$listing"
}
pass -TERM
sleep 0.5
if [ -n "$left" ]; then
  pass -KILL
  sleep 0.2
fi
pass ""
[ -z "$left" ] || { echo "Still running:$left"; exit 1; }`;

export interface BrowserPodOptions {
  /** The work the pod is for: its disk is kept in this browser under a key of its own, so installed packages survive a reload. */
  work: string;
  log?: (line: string) => void;
}

/** The key BrowserPod keeps a work's disk under. */
export const diskKey = (work: string) => `den-kit-work-${work}`;

/** The folder of the origin-private file system where BrowserPod keeps disks, or null when there is none. */
export async function diskDirectory() {
  if (!globalThis.navigator?.storage?.getDirectory) return null;
  const root = await navigator.storage.getDirectory();
  return root.getDirectoryHandle('cheerpos').catch(error => {
    if (error?.name === 'NotFoundError') return null;
    throw error;
  });
}

/** The file that holds the home of a work's pod as its disk keeps it, or null when BrowserPod keeps it elsewhere. */
export async function homeImage(work: string): Promise<FileSystemFileHandle | null> {
  const dir = await diskDirectory();
  return (
    dir?.getFileHandle(`${diskKey(work)}-user`).catch(error => {
      if (error?.name === 'NotFoundError') return null;
      throw error;
    }) ?? null
  );
}

/** Files start at a block of the disk, whose size is a multiple of this. */
const BLOCK = 1024;
const READ = 4 * 1024 * 1024;
/** Whether a file on the disk in `image` starts with `text`. */
async function holdsFile(image: File, text: string): Promise<boolean> {
  const start = new TextEncoder().encode(text);
  for (let at = 0; at < image.size; at += READ) {
    const part = new Uint8Array(await image.slice(at, at + READ).arrayBuffer());
    for (let block = 0; block < part.length; block += BLOCK)
      if (start.every((byte, i) => part[block + i] === byte)) return true;
  }
  return false;
}
/** How long to look for a write on the disk, and how often. */
const SETTLE_LIMIT_MS = 20_000;
const SETTLE_POLL_MS = 50;

/** Quiet, colourless tools (their output goes to den-kit's log and to the AI). */
const QUIET = {
  CI: '1',
  NO_COLOR: '1',
  FORCE_COLOR: '0',
  TERM: 'dumb',
  npm_config_progress: 'false',
  npm_config_fund: 'false',
  npm_config_audit: 'false',
  npm_config_update_notifier: 'false',
};
/** Set by the shell itself; not carried over from the pod's environment. */
const SHELL_OWN = new Set(['PWD', 'OLDPWD', 'SHLVL', '_']);
/** `env` lines (KEY=value), or `export -p` lines (declare -x KEY="value") when there is no env. */
export function parseEnv(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of text.split('\n')) {
    const plain = /^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/.exec(line);
    const declared = /^declare -x ([A-Za-z_][A-Za-z0-9_]*)="(.*)"$/.exec(line);
    if (declared) out[declared[1]!] = declared[2]!.replace(/\\(["\\$`])/g, '$1');
    else if (plain) out[plain[1]!] = plain[2]!;
  }
  for (const k of SHELL_OWN) delete out[k];
  return out;
}

/** What decides whether this tab can be cross-origin isolated. */
export interface PageFacts {
  href: string;
  /** A secure context (https, or http on 127.0.0.1 / localhost). */
  secure: boolean;
  /** Shown inside another page (an app's preview, a frame). */
  framed: boolean;
  /** The isolation headers the server sends with this page (null: it could not be read). */
  headers: { coop: string | null; coep: string | null } | null;
  /** A service worker answers this page's loads (den-kit has none: one left here by another app). */
  serviceWorker: boolean;
}
/** Why this tab is not cross-origin isolated, and what fixes it (the checks in the order that decides). */
export function isolationProblem(f: PageFacts): { reason: string; fix: string } {
  const origin = new URL(f.href).origin;
  if (!f.secure)
    return {
      reason: `${origin} is not a secure address, so the browser ignores the isolation headers`,
      fix: 'Open http://127.0.0.1:5180/ (or http://localhost:5180/) on the computer running `vp run dev`, not a network address.',
    };
  if (f.framed)
    return {
      reason:
        "den-kit is shown inside another page (an app's preview or a frame), which cannot be isolated",
      fix: `Open ${origin}/ in a tab of its own (Chrome recommended).`,
    };
  if (!f.headers)
    return {
      reason: 'den-kit could not read its own page from the server',
      fix: 'Check that `vp run dev` is still running, then reload.',
    };
  if (
    f.headers.coop !== 'same-origin' ||
    !/^(require-corp|credentialless)$/.test(f.headers.coep ?? '')
  )
    return {
      reason: `the server sends COOP "${f.headers.coop ?? 'none'}" and COEP "${f.headers.coep ?? 'none'}" with this page`,
      fix: `Another server may be answering on ${origin}: stop it, start \`vp run dev\` (from the den-kit folder) and reload.`,
    };
  if (f.serviceWorker)
    return {
      reason:
        "a service worker left on this address by another app answers den-kit's page without its isolation headers",
      fix: `Reload: den-kit removes it. If this stays, open Chrome DevTools ▸ Application ▸ Service workers, press Unregister for ${origin}, then reload.`,
    };
  return {
    reason: 'the server sends the isolation headers, but this tab was not isolated',
    fix: `Open ${origin}/ in an incognito window. If it works there, a browser extension changes den-kit's headers: turn it off for 127.0.0.1.`,
  };
}
async function pageFacts(): Promise<PageFacts> {
  let headers: PageFacts['headers'] = null;
  try {
    const res = await withDeadline(10_000, signal =>
      fetch(location.href, { method: 'HEAD', cache: 'no-store', signal }),
    );
    headers = {
      coop: res.headers.get('cross-origin-opener-policy'),
      coep: res.headers.get('cross-origin-embedder-policy'),
    };
  } catch {
    /* the server is gone */
  }
  let framed = false;
  try {
    framed = window.top !== window;
  } catch {
    framed = true;
  }
  return {
    href: location.href,
    secure: globalThis.isSecureContext,
    framed,
    headers,
    serviceWorker: !!navigator.serviceWorker?.controller,
  };
}

/**
 * den-kit uses no service worker. One left on its address by another app (a dev
 * server that ran on the same port) answers page loads itself, without den-kit's
 * isolation headers, so the tab is never isolated and BrowserPod cannot start.
 * When the tab is not isolated, remove such workers and load the page again (once).
 */
export async function clearForeignServiceWorkers(): Promise<boolean> {
  if (globalThis.crossOriginIsolated || !navigator.serviceWorker?.getRegistrations) return false;
  const registrations = await navigator.serviceWorker.getRegistrations().catch(() => []);
  if (!registrations.length) return false;
  await Promise.all(registrations.map(r => r.unregister().catch(() => false)));
  const key = 'den-kit:service-workers-cleared';
  try {
    if (sessionStorage.getItem(key)) return false;
    sessionStorage.setItem(key, String(Date.now()));
  } catch {
    return false;
  }
  console.info(
    `den-kit: removed ${registrations.length} service worker(s) left on this address by another app; loading again.`,
  );
  location.reload();
  return true;
}

/** What BrowserPod needs from the browser besides isolation (without it, it fails to start with an obscure error), or null. */
export function missingBrowserFeature(): string | null {
  if (
    typeof (
      globalThis.WebAssembly?.Memory?.prototype as { toResizableBuffer?: unknown } | undefined
    )?.toResizableBuffer !== 'function'
  )
    return 'resizable WebAssembly memory';
  if (typeof (Atomics as { waitAsync?: unknown }).waitAsync !== 'function')
    return 'Atomics.waitAsync';
  return null;
}

/** BrowserPod's calls return thenables that are not always real Promises (no .catch): make them Promises. */
const promise = <T>(work: () => PromiseLike<T> | T): Promise<T> => {
  try {
    return Promise.resolve(work());
  } catch (error) {
    return Promise.reject(error);
  }
};
/** BrowserPod hands terminal output over in resizable buffers (its WebAssembly memory), which TextDecoder refuses: copy the bytes. */
export const plainBytes = (data: ArrayBuffer | ArrayBufferView): Uint8Array =>
  (ArrayBuffer.isView(data)
    ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength)
    : new Uint8Array(data)
  ).slice();

export function registryFetch(
  installation: () => AbortSignal | undefined,
  adapt: (url: string, init: FetchInit) => Promise<Response>,
) {
  const blocked = () =>
    new Response(null, { status: 403, headers: { 'x-den-kit-network': 'blocked' } });
  return async (url: string, init: FetchInit) => {
    const signal = installation();
    const allowed = (target: URL, method: string) =>
      signal &&
      !signal.aborted &&
      target.origin === 'https://registry.npmjs.org' &&
      !target.username &&
      !target.password &&
      (method === 'GET' || method === 'HEAD');
    const target = new URL(url);
    if (!signal || !allowed(target, init.method ?? 'GET')) return blocked();
    return adapt(target.href, {
      ...init,
      redirect: 'error',
      credentials: 'omit',
      defaultFetch: (input, options) => {
        const address = new URL(input instanceof Request ? input.url : String(input));
        const method = options?.method ?? (input instanceof Request ? input.method : 'GET');
        if (!allowed(address, method)) return Promise.resolve(blocked());
        const other = options?.signal ?? (input instanceof Request ? input.signal : null);
        return init.defaultFetch(input, {
          ...options,
          signal: other ? AbortSignal.any([signal, other]) : signal,
          redirect: 'error',
          credentials: 'omit',
          referrerPolicy: 'no-referrer',
        });
      },
    });
  };
}

export async function requireBrowserFeatures() {
  if (!globalThis.crossOriginIsolated) {
    const problem = isolationProblem(await pageFacts());
    throw new PodUnavailable(
      `This page is not cross-origin isolated. ${problem.reason}.`,
      problem.fix,
    );
  }
  const missing = missingBrowserFeature();
  if (missing)
    throw new PodUnavailable(
      `This browser lacks ${missing}.`,
      'Update the browser and open den-kit again.',
    );
}

export async function bootBrowserPod(options: BrowserPodOptions): Promise<PodHost> {
  if (!(await claimPod(options.work)))
    throw new PodUnavailable(
      'This work is open in another window.',
      'Close that window and try again.',
    );
  options.log?.('Loading code tools…');
  const { BrowserPod } = await import('@leaningtech/browserpod');
  if (!BrowserPod)
    throw new PodUnavailable(
      'The BrowserPod runtime could not be loaded.',
      'Check the network connection and try again.',
    );
  let installing: AbortController | undefined;
  let pod: Pod;
  try {
    const network = await BrowserPod.createFetchNetwork({
      fetch: registryFetch(
        () => installing?.signal,
        (url, init) => BrowserPod.opinionatedFetch(url, init),
      ),
    });
    pod = await BrowserPod.boot({ network, storageKey: diskKey(options.work) });
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    if (/device already opened/i.test(detail))
      throw new PodUnavailable(
        'This work is open in another window.',
        'Close that window and try again.',
      );
    throw new PodUnavailable(
      `BrowserPod did not start: ${detail}`,
      'Check your connection and try again.',
    );
  }
  const host = new BrowserPodHost(
    pod,
    options.log,
    open => {
      // An install may leave a pending registry fetch. Revoke it before resuming project code.
      installing?.abort();
      installing = open ? new AbortController() : undefined;
    },
    () => homeImage(options.work),
  );
  options.log?.('Preparing the terminal…');
  await host.init();
  return host;
}

/** Keep the work's disk locked for the lifetime of its frame. */
function claimPod(work: string): Promise<boolean> {
  const locks = (globalThis.navigator as Navigator | undefined)?.locks;
  if (!locks?.request) return Promise.resolve(true);
  return new Promise(resolve => {
    void locks
      .request(`den-kit:browserpod:${work}`, { ifAvailable: true }, lock => {
        if (!lock) {
          resolve(false);
          return null;
        }
        resolve(true);
        return new Promise<void>(() => undefined);
      })
      .catch(() => resolve(false));
  });
}

/** Exported for the tests (test/fakes/pod/mock-browserpod.ts stands in for BrowserPod there). */
export class BrowserPodHost implements PodHost {
  readonly kind = 'browserpod' as const;
  home = '/home/user';
  private base: Record<string, string> = {};
  private scripts = 0;
  private readonly pod: Pod;
  private readonly log?: (line: string) => void;
  private readonly gate: (open: boolean) => void;
  private readonly image: () => Promise<FileSystemFileHandle | null>;
  private readonly idle: Array<{ terminal: Terminal; output: (bytes: Uint8Array) => void }> = [];

  constructor(
    pod: Pod,
    log?: (line: string) => void,
    gate: (open: boolean) => void = () => {},
    image: () => Promise<FileSystemFileHandle | null> = async () => null,
  ) {
    this.pod = pod;
    this.log = log;
    this.gate = gate;
    this.image = image;
  }

  private async terminal(output: (bytes: Uint8Array) => void) {
    const slot =
      this.idle.pop() ??
      (await (async () => {
        const created = { terminal: null as unknown as Terminal, output };
        created.terminal = await this.pod.createCustomTerminal({
          cols: 200,
          rows: 50,
          onOutput: bytes => created.output(bytes),
        });
        return created;
      })());
    slot.output = output;
    return {
      terminal: slot.terminal,
      release: () => {
        slot.output = () => {};
        this.idle.push(slot);
      },
    };
  }

  network(open: boolean) {
    this.gate(open);
  }

  /**
   * In BrowserPod, `sync` hands the disk's writes to a worker and returns before the worker has
   * made them, and closing the page drops those still waiting: on a slow disk, seconds of them. The
   * worker makes them in order, so write one more file and wait until the disk holds it. The file is
   * the script this runs, which starts with a mark of its own.
   */
  async settle(): Promise<void> {
    const image = await this.image();
    // No file to look in: allow the time BrowserPod takes on a disk that keeps up.
    if (!image) return new Promise(resolve => setTimeout(resolve, 1000));
    const mark = `: den-kit-settled-${crypto.randomUUID()}`;
    const started = performance.now();
    const { exitCode } = await this.run(`${mark}\nsync`, { cwd: this.home, timeoutMs: 5000 });
    if (exitCode !== 0) throw new Error('The project disk could not be synchronized.');
    while (performance.now() - started < SETTLE_LIMIT_MS) {
      const held = await image
        .getFile()
        .then(file => holdsFile(file, mark))
        .catch(error => {
          // The worker wrote to the file while it was read.
          if (error?.name === 'NotReadableError') return false;
          throw error;
        });
      if (held) return;
      await new Promise(resolve => setTimeout(resolve, SETTLE_POLL_MS));
    }
    throw new Error('The project disk did not keep up.');
  }

  /** Stop every process in the pod but den-kit's own (STOP_ALL); throws when some keep running. */
  async stopAll(): Promise<void> {
    const r = await this.exec(['-c', STOP_ALL], { cwd: this.home });
    if (r.exitCode !== 0)
      throw new Error(`The project's processes could not be stopped. ${r.output}`.trim());
  }

  /**
   * The pod's own environment (read once without passing one: run's env may replace the
   * environment rather than add to it, so every command gets it back) and where home is.
   */
  async init() {
    const r = await this.exec(['-c', 'env'], { cwd: '/', timeoutMs: 60_000 }, null);
    if (r.timedOut) throw new Error('Reading the project environment took too long.');
    if (r.exitCode !== 0) throw new Error('Could not read the project environment.');
    this.base = parseEnv(r.output);
    if (this.base.HOME?.startsWith('/')) this.home = this.base.HOME;
    else this.base.HOME = this.home;
    // Without one, the usual places (Node and npm live in one of them).
    this.base.PATH ??= '/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin';
    this.log?.(`pod environment: ${Object.keys(this.base).join(', ')}; home ${this.home}`);
    const dir = `${this.home}/.den-kit/run`;
    await promise(() => this.pod.createDirectory(dir, { recursive: true })).catch(() => undefined);
  }
  /** The environment a command runs with: the pod's own, quiet tools, then the command's. */
  private env(vars?: Record<string, string>): string[] {
    return Object.entries({ ...this.base, ...QUIET, ...vars }).map(([k, v]) => `${k}=${v}`);
  }

  async run(script: string, options: PodRunOptions = {}): Promise<PodRunResult> {
    const path = `${this.home}/.den-kit/run/${++this.scripts % 64}.sh`;
    await this.writeFile(path, `${script.trimEnd()}\n`);
    return this.exec([path], options);
  }

  private async exec(
    args: string[],
    options: PodRunOptions,
    env: string[] | null = this.env(options.env),
  ): Promise<PodRunResult> {
    const started = performance.now();
    const decoder = new TextDecoder();
    let output = '';
    const lease = await this.terminal(bytes => {
      const chunk = decoder.decode(plainBytes(bytes), { stream: true });
      output = keepEnd(output + chunk, MAX_OUTPUT);
      options.onOutput?.(cleanOutput(chunk));
    });
    const deadline = options.timeoutMs;
    try {
      const exitCode = await this.pod.run(
        'bash',
        deadline ? ['-c', TIMED_COMMAND, String(deadline / 1000), ...args] : args,
        {
          terminal: lease.terminal,
          cwd: options.cwd ?? this.home,
          ...(env ? { env } : {}),
          echo: false,
        },
      );
      const timedOut = !!deadline && (exitCode === 124 || exitCode === 137);
      return {
        exitCode: timedOut ? null : exitCode,
        output: cleanOutput(output + decoder.decode()).trim(),
        timedOut,
        ms: Math.round(performance.now() - started),
      };
    } finally {
      lease.release();
    }
  }

  start(name: string, script: string, options: Omit<PodRunOptions, 'timeoutMs'> = {}): PodProcess {
    let out = '',
      running = true;
    const decoder = new TextDecoder();
    const file = `${this.home}/.den-kit/run/${name.replace(/[^a-z0-9-]/gi, '')}`;
    const done = (async () => {
      const path = `${file}.sh`;
      // The script says which process it runs as, so stop() can end it.
      await this.writeFile(path, `echo $$ > '${file}.pid'\n${script.replace(/\s+$/, '')}\n`);
      const lease = await this.terminal(buffer => {
        const text = cleanOutput(decoder.decode(plainBytes(buffer), { stream: true }));
        out = keepEnd(out + text, 64_000);
        if (text) options.onOutput?.(text);
      });
      try {
        await this.pod.run('bash', [path], {
          terminal: lease.terminal,
          cwd: options.cwd ?? this.home,
          env: this.env(options.env),
          echo: false,
        });
      } finally {
        lease.release();
      }
    })()
      .catch(error => {
        out += `\n${error instanceof Error ? error.message : String(error)}`;
      })
      .finally(() => {
        running = false;
        this.log?.(`${name} ended`);
      });
    return {
      name,
      done,
      get running() {
        return running;
      },
      output: () => out,
      stop: async () => {
        if (!running) return;
        await this.run(`kill "$(cat '${file}.pid')" 2>/dev/null; true`, {
          cwd: this.home,
          timeoutMs: 10_000,
        });
        await Promise.race([done, new Promise(r => setTimeout(r, 10_000))]);
      },
    };
  }

  async writeFile(path: string, content: string | Uint8Array): Promise<void> {
    const dir = path.slice(0, path.lastIndexOf('/'));
    if (dir)
      await promise(() => this.pod.createDirectory(dir, { recursive: true })).catch(
        () => undefined,
      );
    const bytes = typeof content === 'string' ? new TextEncoder().encode(content) : content;
    const write = async () => {
      const file = (await this.pod.createFile(
        path,
        'binary',
      )) as import('@leaningtech/browserpod').BinaryFile;
      try {
        await file.write(
          bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer,
        );
        return await file.getSize();
      } finally {
        await file.close();
      }
    };
    // If creating a file does not empty an existing one, a shorter file would keep the old tail: remove it and write again.
    if ((await write()) !== bytes.byteLength) {
      await this.run(`rm -f -- ${JSON.stringify(path)}`, { timeoutMs: 20_000 });
      if ((await write()) !== bytes.byteLength)
        throw new Error(`Writing ${path} left a file of the wrong size.`);
    }
  }

  async readFile(path: string): Promise<string | null> {
    let file: import('@leaningtech/browserpod').BinaryFile;
    try {
      file = (await this.pod.openFile(
        path,
        'binary',
      )) as import('@leaningtech/browserpod').BinaryFile;
    } catch {
      return null;
    }
    try {
      const size = await file.getSize();
      if (size === 0) return '';
      const chunks: Uint8Array[] = [];
      let got = 0;
      while (got < size) {
        const part = new Uint8Array(await file.read(size - got));
        if (!part.byteLength) break;
        chunks.push(part);
        got += part.byteLength;
      }
      const all = new Uint8Array(got);
      let at = 0;
      for (const c of chunks) {
        all.set(c, at);
        at += c.byteLength;
      }
      return new TextDecoder().decode(all);
    } catch {
      return null;
    } finally {
      await promise(() => file.close()).catch(() => undefined);
    }
  }

  dispose() {}
}
