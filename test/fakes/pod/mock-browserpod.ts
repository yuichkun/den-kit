// Models BrowserPod 4 commands, streamed terminal output and file access using a synthetic home.
import { spawn, type ChildProcess } from 'node:child_process';
import {
  closeSync,
  existsSync,
  fstatSync,
  mkdirSync,
  openSync,
  readSync,
  writeSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';

interface Terminal {
  write(data: string): void;
}
/** A resizable ArrayBuffer (ES2024: den-kit's types stop at ES2023). */
export const resizableBuffer = (length: number, maxByteLength: number): ArrayBuffer =>
  new (ArrayBuffer as unknown as new (
    length: number,
    options: { maxByteLength: number },
  ) => ArrayBuffer)(length, { maxByteLength });
export class MockBrowserPod {
  /** Every run: the program, its arguments and the environment it got (for tests). */
  readonly runs: Array<{ executable: string; args: string[]; env?: string[]; cwd?: string }> = [];
  private children = new Set<ChildProcess>();
  private readonly home: string;
  private readonly path: string;
  /** Output pieces are cut at this size (to split lines and characters). */
  private readonly chunk: number;

  constructor(options: { home: string; path?: string; chunk?: number }) {
    this.home = options.home;
    this.path = options.path ?? process.env.PATH ?? '/usr/bin:/bin';
    this.chunk = options.chunk ?? 7;
  }

  terminals = 0;
  async createCustomTerminal(opts: {
    cols?: number;
    rows?: number;
    onOutput: (buffer: ArrayBuffer) => void;
  }): Promise<Terminal & { attach(child: ChildProcess): void; output: (b: Buffer) => void }> {
    this.terminals++;
    let child: ChildProcess | null = null;
    return {
      write: (data: string) => {
        if (data.includes('\x03') && child?.pid) {
          try {
            process.kill(-child.pid, 'SIGINT');
          } catch {
            /* gone */
          }
        }
      },
      attach: (c: ChildProcess) => {
        child = c;
      },
      output: (b: Buffer) => {
        for (let i = 0; i < b.length; i += this.chunk) {
          const piece = b.subarray(i, i + this.chunk);
          const data = resizableBuffer(piece.byteLength, piece.byteLength + 64);
          new Uint8Array(data).set(piece);
          opts.onOutput(data);
        }
      },
    };
  }

  run(
    executable: string,
    args: string[],
    opts: { terminal: Terminal; env?: string[]; cwd?: string; echo?: boolean },
  ): PromiseLike<number> {
    const ran = this.start(executable, args, opts);
    // BrowserPod's calls may answer with a bare thenable; the adapter must take one.
    return {
      // eslint-disable-next-line unicorn/no-thenable -- a thenable is what this stands in for
      then: ((ok?: (v: number) => unknown, fail?: (e: unknown) => unknown) => {
        void ran.then(ok, fail);
      }) as PromiseLike<number>['then'],
    };
  }
  private async start(
    executable: string,
    args: string[],
    opts: { terminal: Terminal; env?: string[]; cwd?: string; echo?: boolean },
  ): Promise<number> {
    this.runs.push({ executable, args, env: opts.env, cwd: opts.cwd });
    // The pod's own environment is this machine's (its network settings too: npm needs them here), with the pod's home.
    const own = { HOME: this.home, PATH: this.path, USER: 'user' };
    const env = {
      ...own,
      HTTPS_PROXY: process.env.HTTPS_PROXY,
      HTTP_PROXY: process.env.HTTP_PROXY,
      NO_PROXY: process.env.NO_PROXY,
      NODE_EXTRA_CA_CERTS: process.env.NODE_EXTRA_CA_CERTS,
      npm_config_cache: join(tmpdir(), 'den-kit-fake-pod-npm-cache'),
      ...Object.fromEntries(
        (opts.env ?? []).map(kv => [kv.slice(0, kv.indexOf('=')), kv.slice(kv.indexOf('=') + 1)]),
      ),
    };
    const terminal = opts.terminal as Terminal & {
      attach(child: ChildProcess): void;
      output: (b: Buffer) => void;
    };
    // A terminal has one output stream. Separate pipes can deliver the stdout
    // exit marker before earlier stderr bytes, making the adapter finish too soon.
    const child = spawn('bash', ['-c', 'exec "$@" 2>&1', 'mock-browserpod', executable, ...args], {
      cwd: opts.cwd ?? '/',
      env,
      detached: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    this.children.add(child);
    terminal.attach(child);
    child.stdout!.on('data', terminal.output);
    child.stderr!.on('data', terminal.output);
    return new Promise((resolve, reject) => {
      child.once('error', reject);
      child.once('close', code => {
        this.children.delete(child);
        resolve(code ?? 1);
      });
    });
  }

  async createDirectory(path: string, opts?: { recursive?: boolean }): Promise<void> {
    mkdirSync(path, { recursive: !!opts?.recursive });
  }

  async createFile(path: string, mode: string) {
    if (mode !== 'binary' && mode !== 'utf-8') throw new Error(`createFile: bad mode "${mode}"`);
    if (!existsSync(dirname(path))) throw new Error(`createFile: no directory ${dirname(path)}`);
    return this.file(openSync(path, 'w+'));
  }
  async openFile(path: string, mode: string) {
    if (mode !== 'binary' && mode !== 'utf-8') throw new Error(`openFile: bad mode "${mode}"`);
    if (!existsSync(path)) throw new Error(`openFile: no file ${path}`);
    return this.file(openSync(path, 'r+'));
  }
  private file(fd: number) {
    let position = 0;
    return {
      write: async (data: ArrayBuffer) => {
        const n = writeSync(fd, new Uint8Array(data), 0, data.byteLength, position);
        position += n;
        return n;
      },
      // Never more than 1000 bytes at a time: callers must loop.
      read: async (length: number) => {
        const buf = Buffer.alloc(Math.min(length, 1000));
        const n = readSync(fd, buf, 0, buf.length, position);
        position += n;
        return buf.buffer.slice(buf.byteOffset, buf.byteOffset + n);
      },
      getSize: async () => fstatSync(fd).size,
      close: async () => {
        closeSync(fd);
      },
    };
  }

  /** Stop everything it started (the tab closing). */
  dispose() {
    for (const c of this.children) {
      try {
        process.kill(-c.pid!, 'SIGKILL');
      } catch {
        /* gone */
      }
    }
  }
}
