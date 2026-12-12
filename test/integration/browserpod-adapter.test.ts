import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vite-plus/test';
import type { BrowserPod } from '@leaningtech/browserpod';
import {
  BrowserPodHost,
  isolationProblem,
  parseEnv,
  plainBytes,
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
    root = mkdtempSync(join(tmpdir(), 'den-kit-mock-bp-'));
    home = join(root, 'home', 'user');
    const { mkdirSync } = await import('node:fs');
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
  it('gives the exit status, the output (both streams) and works in the folder asked', async () => {
    expect(await host.run('echo out; echo err >&2; exit 3', { cwd: home })).toMatchObject({
      exitCode: 3,
      output: 'out\nerr',
    });
    expect((await host.run('pwd', { cwd: root })).output).toBe(root);
    // A command's own exit or cd ends in its own shell; the marker still comes.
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
});
