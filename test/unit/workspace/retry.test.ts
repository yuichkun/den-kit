import { shallowRef, watch, type Ref } from 'vue';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vite-plus/test';
import { catalog } from '../../../src/sound/blocks/index.ts';
import { commit, History } from '../../../src/work/history.ts';
import { starter } from '../../../src/work/starters.ts';
import type { PatchDocument } from '../../../src/work/schema.ts';
import type { PodHost, PodProcess } from '../../../src/host/workspace.ts';
import {
  PodSession,
  statusFix,
  statusMessage,
  type WorkspaceSession,
} from '../../../src/workspace/pod-session.ts';
import { templateFiles } from '../../../src/workspace/template.ts';
import { textFiles } from '../../../src/work/files.ts';
import { kitFiles } from '../../../src/screen/kit-files.ts';

class PreviewProcess implements PodProcess {
  readonly name = 'dev';
  readonly done: Promise<void>;
  running = true;
  private finish!: () => void;
  constructor() {
    this.done = new Promise(resolve => {
      this.finish = resolve;
    });
  }
  output() {
    return this.running ? 'preview running' : 'preview stopped';
  }
  crash() {
    if (this.running) {
      this.running = false;
      this.finish();
    }
  }
  async stop() {
    this.crash();
  }
}

function harness(initial: 'ready' | 'hang' = 'ready') {
  const doc = starter('bass', catalog);
  doc.files = Object.fromEntries(
    Object.entries({
      ...templateFiles(),
      'src/parts/mine.ts': 'export default { mount() {} };',
    }).map(([path, text]) => [path, { text }]),
  );
  const session = {
    catalog,
    doc: shallowRef(doc),
  } as unknown as WorkspaceSession;
  const files = new Map<string, string>([
    ['/home/test/work/node_modules/preserved-package/index.js', 'installed package kept'],
  ]);
  const starts: PreviewProcess[] = [];
  const commands: Array<{ script: string; cwd?: string }> = [];
  let next = initial;
  let earlyExits = 0;
  let installationFails = false;
  let stopFails = false;
  const network: boolean[] = [];
  const unrelated = new PreviewProcess();
  const host: PodHost = {
    kind: 'fake',
    home: '/home/test',
    network(open) {
      network.push(open);
    },
    stopAll: async () => {
      if (stopFails)
        throw new Error("The project's processes could not be stopped. Still running: 77");
    },
    async run(script, options) {
      commands.push({ script, cwd: options?.cwd });
      const output = script.includes('find .')
        ? [...files.keys()]
            .filter(path => path.startsWith('/home/test/work/') && !path.includes('/node_modules/'))
            .map(path => `./${path.slice('/home/test/work/'.length)}`)
            .join('\n')
        : script.includes('npm install')
          ? 'packages are up to date'
          : '';
      return {
        exitCode: installationFails && script.includes('npm install') ? 1 : 0,
        output,
        timedOut: false,
        ms: 1,
      };
    },
    start(_name, _script, options) {
      const process = new PreviewProcess();
      starts.push(process);
      if (earlyExits > 0) {
        earlyExits--;
        setTimeout(() => process.crash(), 5);
      } else if (next === 'ready')
        queueMicrotask(() => options?.onOutput?.('Project builder ready.\n'));
      return process;
    },
    async writeFile(path, content) {
      files.set(path, typeof content === 'string' ? content : new TextDecoder().decode(content));
    },
    async readFile(path) {
      return files.get(path) ?? null;
    },
    dispose() {
      for (const process of starts) process.crash();
    },
  };
  const create = vi.fn(async () => host);
  const pod = new PodSession(
    session,
    { is: 'available', workspace: { kind: 'fake', create } },
    kitFiles(),
  );
  return {
    session,
    files,
    starts,
    commands,
    create,
    host,
    pod,
    unrelated,
    setNext(value: 'ready' | 'hang') {
      next = value;
    },
    stopBeforeReady(count: number) {
      earlyExits = count;
    },
    failInstallation(value: boolean) {
      installationFails = value;
    },
    failStop(value: boolean) {
      stopFails = value;
    },
    network,
  };
}

const pods: PodSession[] = [];
beforeEach(() =>
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date', 'performance'] }),
);
afterEach(() => {
  for (const pod of pods.splice(0)) pod.dispose();
  vi.useRealTimers();
});
async function boot(h: ReturnType<typeof harness>, ms = 1000) {
  pods.push(h.pod);
  const ready = h.pod.ensure();
  await vi.advanceTimersByTimeAsync(ms);
  await ready;
}
async function exhaustCrashBudget(h: ReturnType<typeof harness>) {
  for (let i = 0; i < 3; i++) {
    h.starts.at(-1)!.crash();
    await vi.advanceTimersByTimeAsync(1000);
  }
  expect(h.pod.status.value.is).toBe('failed');
}

describe('edits during project startup', () => {
  it('does not admit commands if the pod cannot stop its processes for installation', async () => {
    const h = harness();
    pods.push(h.pod);
    h.failStop(true);
    await expect(h.pod.ensure()).rejects.toThrow(/could not be stopped/);
    await expect(h.pod.retry()).rejects.toThrow(/could not be stopped/);
    await expect(h.pod.bash('ls')).rejects.toThrow(/could not be stopped/);
    expect(h.commands.some(c => c.script === 'ls')).toBe(false);
    expect(h.network).toEqual([]);
  });

  it('keeps the project open for commands after npm fails and retries on the same disk', async () => {
    const h = harness();
    h.failInstallation(true);
    await boot(h);
    expect(h.pod.status.value.is).toBe('failed');
    expect(h.pod.retryable).toBe(true);
    const failure = h.pod.status.value;
    expect(statusFix(failure)).toMatch(/internet connection/);
    expect(await h.pod.buildParts(h.session.doc.value)).toBeNull();
    expect((await h.pod.bash('ls')).exitCode).toBe(0);
    expect(await h.pod.readFile('package.json')).toBe(templateFiles()['package.json']);
    expect(h.network).toEqual([true, false]);
    expect(h.starts).toHaveLength(0);
    expect(h.pod.status.value).toEqual(failure);

    h.failInstallation(false);
    const retry = h.pod.retry();
    await vi.advanceTimersByTimeAsync(1000);
    await retry;
    expect(h.pod.status.value.is).toBe('ready');
    expect(h.network).toEqual([true, false, true, false]);
    expect(h.starts).toHaveLength(1);
    expect(h.create).toHaveBeenCalledTimes(1);
  });

  it.each([0, 1, 2])(
    'keeps the repaired builder when a save and Retry arrive together (%i early exits)',
    async exits => {
      const h = harness();
      h.failInstallation(true);
      await boot(h);
      h.failInstallation(false);
      h.stopBeforeReady(exits);
      const doc = h.session.doc as Ref<PatchDocument>;
      const manifest = textFiles(doc.value.files)['package.json']! + '\n';
      doc.value = {
        ...doc.value,
        files: { ...doc.value.files, 'package.json': { text: manifest } },
      };
      await Promise.all([
        expect(h.pod.retry()).resolves.toBe(h.host),
        vi.advanceTimersByTimeAsync(1000),
      ]);
      expect(h.pod.status.value.is).toBe('ready');
      expect(h.network).toEqual([true, false, true, false]);
      expect(h.starts).toHaveLength(1 + exits);
      expect(await h.pod.readFile('package.json')).toBe(manifest);
    },
  );

  it('picks up a manifest corrected during the failed first install', async () => {
    const h = harness();
    const doc = h.session.doc as Ref<PatchDocument>;
    const original = doc.value;
    doc.value = {
      ...original,
      files: { ...original.files, 'package.json': { text: 'invalid' } },
    };
    const run = h.host.run.bind(h.host);
    h.host.run = async (script, options) => {
      const result = await run(script, options);
      if (script.includes('npm install') && doc.value !== original) {
        doc.value = original;
        return { ...result, exitCode: 1 };
      }
      return result;
    };
    await boot(h);
    expect(h.pod.status.value.is).toBe('ready');
    expect(h.network).toEqual([true, false, true, false]);
    expect(h.starts).toHaveLength(1);
    expect(await h.pod.readFile('package.json')).toBe(templateFiles()['package.json']);
  });

  it.each(['first start', 'switch', 'retry'])(
    'writes edits made during installation before reporting ready on %s',
    async phase => {
      const h = harness();
      if (phase === 'first start') pods.push(h.pod);
      else await boot(h);
      if (phase === 'retry') await exhaustCrashBudget(h);
      const doc = h.session.doc as Ref<PatchDocument>;
      const part = 'src/parts/mine.ts';
      const path = '/home/test/work/' + part;
      const initial = textFiles(doc.value.files)[part]!;
      const changed = 'export default { mount() { console.log("edited"); } };';
      let finish!: () => void;
      const install = new Promise<void>(resolve => {
        finish = resolve;
      });
      const run = h.host.run.bind(h.host);
      h.host.run = async (command, options) => {
        if (command.includes('npm install')) await install;
        return run(command, options);
      };
      const atReady: Array<string | undefined> = [];
      const stop = watch(
        h.pod.status,
        status => {
          if (status.is === 'ready') atReady.push(h.files.get(path));
        },
        { flush: 'sync' },
      );
      if (phase === 'switch') doc.value = { ...doc.value, id: 'another' };
      const ready = phase === 'retry' ? h.pod.retry() : h.pod.ensure();
      await vi.advanceTimersByTimeAsync(1000);
      expect(h.pod.status.value.is).toBe('installing');
      doc.value = { ...doc.value, files: { ...doc.value.files, [part]: { text: changed } } };
      await vi.advanceTimersByTimeAsync(1000);
      expect(h.files.get(path)).toBe(initial);
      finish();
      await vi.advanceTimersByTimeAsync(1000);
      await ready;
      stop();
      expect(atReady).toEqual([changed]);
      expect(await h.pod.readFile(part)).toBe(changed);
      doc.value = { ...doc.value, files: { ...doc.value.files, [part]: { text: initial } } };
      await vi.advanceTimersByTimeAsync(1000);
      expect(await h.pod.readFile(part)).toBe(initial);
    },
  );
});

describe('project file synchronization', () => {
  const part = 'src/parts/mine.ts';
  const text = 'export default { mount() { return 1; } };';

  async function failEdit(h: ReturnType<typeof harness>) {
    const doc = h.session.doc as Ref<PatchDocument>;
    vi.spyOn(h.host, 'writeFile').mockRejectedValueOnce(new Error('Disk full'));
    doc.value = { ...doc.value, files: { ...doc.value.files, [part]: { text } } };
    await vi.advanceTimersByTimeAsync(1000);
    expect(h.pod.status.value).toMatchObject({ is: 'failed', retry: 'sync' });
    expect(h.files.get('/home/test/work/' + part)).not.toBe(text);
  }

  it('keeps stale files blocked across a builder restart until the edit reaches disk', async () => {
    const h = harness();
    await boot(h);
    await failEdit(h);
    h.starts.at(-1)!.crash();
    await vi.advanceTimersByTimeAsync(1000);
    expect(h.starts).toHaveLength(2);
    const land = vi.fn(() => ({ ok: true as const }));
    h.session.commit = land;
    await expect(h.pod.readFile(part)).rejects.toThrow(/update the project files/);
    await expect(h.pod.runForYou('cat ' + part)).rejects.toThrow(/update the project files/);
    expect(land).not.toHaveBeenCalled();
    expect(h.pod.status.value).toMatchObject({ is: 'failed', retry: 'sync' });
    expect(h.pod.retryable).toBe(true);
    await h.pod.retry();
    expect(await h.pod.readFile(part)).toBe(text);
    expect(h.pod.status.value.is).toBe('ready');
    expect(h.starts).toHaveLength(2);
  });

  it('restores a builder timeout after retrying a failed document write', async () => {
    const h = harness('hang');
    await boot(h, 181_000);
    const timeout = h.pod.status.value;
    expect(statusMessage(timeout)).toMatch(/builder did not start/);
    await failEdit(h);
    await h.pod.retry();
    expect(await h.pod.readFile(part)).toBe(text);
    expect(h.pod.status.value).toEqual(timeout);
    expect(h.pod.retryable).toBe(false);
    expect(h.starts).toHaveLength(1);
  });

  it('blocks queued commands and readback when a pending write fails, until retry', async () => {
    const h = harness();
    await boot(h);
    const doc = h.session.doc as Ref<PatchDocument>;
    const write = h.host.writeFile.bind(h.host);
    let fail!: (error: Error) => void;
    h.host.writeFile = () =>
      new Promise<void>((_, reject) => {
        fail = reject;
      });
    doc.value = { ...doc.value, files: { ...doc.value.files, [part]: { text } } };
    await vi.advanceTimersByTimeAsync(400);
    expect(h.pod.status.value.is).toBe('syncing');

    const command = 'cat ' + part;
    const land = vi.fn(() => ({ ok: true as const }));
    h.session.commit = land;
    const queued = Promise.allSettled([
      h.pod.runForYou(command),
      h.pod.readFile(part),
      h.pod.keepChanges(land),
    ]);
    await vi.advanceTimersByTimeAsync(0);
    fail(new Error('Disk full'));
    const results = await queued;
    for (const result of results)
      expect(result).toMatchObject({
        status: 'rejected',
        reason: { message: expect.stringMatching(/could not update the project files/i) },
      });
    expect(h.commands.some(c => c.script === command)).toBe(false);
    expect(h.pod.log.value.some(e => e.command === command)).toBe(false);
    expect(land).not.toHaveBeenCalled();
    expect(textFiles(doc.value.files)[part]).toBe(text);
    h.host.writeFile = write;
    await h.pod.retry();
    expect(await h.pod.readFile(part)).toBe(text);
    expect(h.starts).toHaveLength(1);
  });

  it.each(['listing', 'removal'])(
    'retries initial file %s before starting the builder',
    async step => {
      const h = harness();
      pods.push(h.pod);
      const stale = '/home/test/work/src/parts/old.ts';
      h.files.set(stale, 'old');
      const run = h.host.run.bind(h.host);
      let fail = true;
      h.host.run = async (script, options) => {
        const result = await run(script, options);
        const removal = script.startsWith('rm -f --') && script.includes('old.ts');
        if (fail && (step === 'listing' ? script.includes('find .') : removal))
          return { ...result, exitCode: 1 };
        if (removal) h.files.delete(stale);
        return result;
      };
      await expect(h.pod.ensure()).rejects.toThrow(/update the project files/);
      expect(h.pod.retryable).toBe(true);
      await expect(h.pod.retry()).rejects.toThrow(/update the project files/);
      expect(h.starts).toHaveLength(0);
      fail = false;
      const retry = h.pod.retry();
      await vi.advanceTimersByTimeAsync(1000);
      await retry;
      expect(h.files.has(stale)).toBe(false);
      expect(h.commands.some(c => c.script.includes('init -q'))).toBe(true);
      expect(h.create).toHaveBeenCalledTimes(1);
      expect(h.starts).toHaveLength(1);
      expect(h.pod.status.value.is).toBe('ready');
    },
  );
});

describe('explicit project preview retry', () => {
  it('reports an unwritable builder and recovers on the same project disk', async () => {
    const h = harness();
    const write = h.host.writeFile.bind(h.host);
    h.host.writeFile = async (path, content) => {
      if (path.endsWith('/.den-kit-builder.mjs')) throw new Error('No space left on disk');
      await write(path, content);
    };
    await boot(h);
    expect(h.pod.status.value.is).toBe('failed');
    expect(h.pod.retryable).toBe(true);
    expect(statusMessage(h.pod.status.value)).toMatch(/builder could not start/i);
    expect(statusFix(h.pod.status.value)).toMatch(/terminal/i);
    expect(h.pod.log.value.at(-1)?.command).toContain('No space left on disk');
    expect(h.starts).toHaveLength(0);
    await expect(h.pod.buildParts(h.session.doc.value)).rejects.toThrow(/builder could not start/i);
    h.host.writeFile = write;
    const ready = h.pod.retry();
    await vi.advanceTimersByTimeAsync(1000);
    await ready;
    expect(h.pod.status.value.is).toBe('ready');
    expect(h.pod.retryable).toBe(false);
    expect(h.create).toHaveBeenCalledTimes(1);
    expect(h.starts).toHaveLength(1);
  });

  it('repairs a preview after cached ensure has completed and preserves the work and installed disk', async () => {
    const h = harness();
    await boot(h);
    await exhaustCrashBudget(h);
    const document = JSON.stringify(h.session.doc.value);
    const files = new Map(h.files);
    const starts = h.starts.length;
    expect(h.pod.retryable).toBe(true);
    expect(statusFix(h.pod.status.value)).toMatch(/check the project.*terminal output/i);
    // This is the failure the Retry action must recover: ensure has a fulfilled cached boot.
    expect(await h.pod.ensure()).toBe(h.host);
    expect(h.starts.length).toBe(starts);
    const retry = h.pod.retry();
    await vi.advanceTimersByTimeAsync(1000);
    await retry;
    expect(h.pod.status.value.is).toBe('ready');
    expect(h.pod.retryable).toBe(false);
    expect(statusFix(h.pod.status.value)).toBeUndefined();
    expect(h.starts.length).toBe(starts + 1);
    expect(h.create).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(h.session.doc.value)).toBe(document);
    expect(h.files).toEqual(files);
  });

  it('resets the crash budget and deduplicates simultaneous retries', async () => {
    const h = harness();
    await boot(h);
    await exhaustCrashBudget(h);
    const starts = h.starts.length;
    const retries = [h.pod.retry(), h.pod.retry(), h.pod.retry()];
    await vi.advanceTimersByTimeAsync(1000);
    await Promise.all(retries);
    expect(h.starts.length).toBe(starts + 1);
    expect(h.pod.status.value.is).toBe('ready');
    h.starts.at(-1)!.crash();
    await vi.advanceTimersByTimeAsync(1000);
    expect(h.starts.length).toBe(starts + 2);
    expect(h.pod.status.value.is).toBe('ready');
  });

  it('requires reopening for a preview startup timeout instead of interrupting or duplicating it', async () => {
    const h = harness('hang');
    await boot(h, 181_000);
    expect(h.pod.status.value.is).toBe('failed');
    expect(h.starts[0]!.running).toBe(true);
    expect(h.pod.retryable).toBe(false);
    expect(statusFix(h.pod.status.value)).toMatch(/Close and reopen den-kit/);
    h.setNext('ready');
    const before = JSON.stringify(h.session.doc.value);
    const retry = h.pod.retry().then(
      () => null,
      error => error as Error & { fix?: string },
    );
    await vi.advanceTimersByTimeAsync(1000);
    const error = await retry;
    expect(error).toBeInstanceOf(Error);
    expect(`${error?.message} ${error?.fix}`).toMatch(/reopen|restart/i);
    expect(h.pod.status.value.is).toBe('failed');
    expect(h.starts[0]!.running).toBe(true);
    expect(h.starts.length).toBe(1);
    await h.pod.ensure();
    expect(h.starts.length).toBe(1);
    expect(h.unrelated.running).toBe(true);
    expect(h.commands.some(command => /\b(?:kill|pkill)\b/.test(command.script))).toBe(false);
    expect(h.create).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(h.session.doc.value)).toBe(before);
  });

  it('installs nothing while something in the project keeps running, says so, and runs the preview again', async () => {
    const h = harness();
    await boot(h);
    const preview = h.starts[0]!;
    h.network.length = 0;
    const doc = h.session.doc.value;
    const pkg = JSON.parse(textFiles(doc.files)['package.json']!);
    h.failStop(true);
    (h.session.doc as Ref<PatchDocument>).value = {
      ...doc,
      files: {
        ...doc.files,
        'package.json': { text: JSON.stringify({ ...pkg, name: 'stubborn' }) },
      },
    };
    await vi.advanceTimersByTimeAsync(1000);
    expect(h.pod.status.value.is).toBe('failed');
    expect(statusMessage(h.pod.status.value)).toMatch(/not installed.*could not be stopped.*77/);
    expect(h.network).toEqual([]);
    expect(preview.running).toBe(false);
    expect(h.starts).toHaveLength(2);
    expect(h.starts[1]!.running).toBe(true);
  });

  it('keeps dependency repair guidance after an installation failure; the preview, stopped while installing, runs again', async () => {
    const h = harness();
    await boot(h);
    const preview = h.starts[0]!;
    const originalPackage = JSON.parse(textFiles(h.session.doc.value.files)['package.json']!);
    const changePackage = (name: string) => {
      const doc = h.session.doc.value;
      (h.session.doc as Ref<PatchDocument>).value = {
        ...doc,
        files: {
          ...doc.files,
          'package.json': { text: JSON.stringify({ ...originalPackage, name }) },
        },
      };
    };
    h.failInstallation(true);
    changePackage('installation-fails');
    await vi.advanceTimersByTimeAsync(1000);
    expect(h.pod.status.value.is).toBe('failed');
    expect(statusMessage(h.pod.status.value)).toMatch(/dependency installation failed/i);
    expect(statusFix(h.pod.status.value)).toMatch(/internet connection.*project dependencies/i);
    expect(statusFix(h.pod.status.value)).not.toMatch(/reopen/i);
    // Nothing else runs while the pod installs: the preview stopped for the install, and a new one runs.
    expect(preview.running).toBe(false);
    expect(h.starts).toHaveLength(2);
    expect(h.starts[1]!.running).toBe(true);
    expect(h.pod.retryable).toBe(false);
    h.failInstallation(false);
    changePackage('installation-repaired');
    await vi.advanceTimersByTimeAsync(1000);
    expect(h.pod.status.value.is).toBe('ready');
    expect(statusFix(h.pod.status.value)).toBeUndefined();
    expect(h.starts).toHaveLength(3);
    expect(h.starts[2]!.running).toBe(true);
    expect(h.create).toHaveBeenCalledTimes(1);
  });

  it('recovers when Undo restores the last installed manifest after a failed AI dependency edit', async () => {
    const h = harness();
    await boot(h);
    const doc = h.session.doc as Ref<PatchDocument>;
    const original = textFiles(doc.value.files)['package.json']!;
    const pkg = JSON.parse(original);
    pkg.dependencies = { ...pkg.dependencies, three: '0.180.0' };
    const history = new History();
    h.failInstallation(true);
    await h.pod.writeFile('package.json', JSON.stringify(pkg));
    const keeping = h.pod.keepChanges(intents => {
      const edit = commit(history, doc.value, intents, catalog, {
        author: { kind: 'ai-llm', take: 'screen' },
      });
      if (!edit.ok) throw edit.error;
      doc.value = edit.doc;
      return { ok: true };
    });
    await vi.advanceTimersByTimeAsync(1000);
    expect((await keeping).changes).toEqual({ 'package.json': 'changed' });
    expect(h.pod.status.value.is).toBe('failed');
    expect(h.pod.retryable).toBe(false);

    h.failInstallation(false);
    const restored = history.undo(doc.value);
    if (!restored || 'error' in restored) throw new Error('Expected to undo the manifest edit');
    doc.value = restored.doc;
    await vi.advanceTimersByTimeAsync(1000);
    expect(await h.pod.readFile('package.json')).toBe(original);
    expect(h.pod.status.value.is).toBe('ready');
    expect(statusFix(h.pod.status.value)).toBeUndefined();
    expect(h.starts.filter(p => p.running)).toHaveLength(1);
    expect(h.create).toHaveBeenCalledTimes(1);
  });

  it.each([true, false])(
    'waits for the install result when a resumed builder exits before it is ready (npm fails: %s)',
    async fails => {
      const h = harness();
      await boot(h);
      const doc = h.session.doc as Ref<PatchDocument>;
      h.failInstallation(fails);
      h.stopBeforeReady(1);
      const manifest = textFiles(doc.value.files)['package.json']! + '\n';
      doc.value = {
        ...doc.value,
        files: { ...doc.value.files, 'package.json': { text: manifest } },
      };
      await vi.advanceTimersByTimeAsync(1000);
      if (fails) {
        expect(statusMessage(h.pod.status.value)).toMatch(/dependency installation failed/i);
        expect(h.pod.retryable).toBe(true);
        expect(h.starts).toHaveLength(2);
      } else {
        expect(h.pod.status.value.is).toBe('ready');
        expect(h.starts).toHaveLength(3);
      }
    },
  );

  it('keeps the install error if the resumed builder also stops', async () => {
    const h = harness();
    await boot(h);
    const doc = h.session.doc as Ref<PatchDocument>;
    const original = doc.value;
    h.failInstallation(true);
    doc.value = {
      ...original,
      files: { ...original.files, 'package.json': { text: 'invalid' } },
    };
    await vi.advanceTimersByTimeAsync(1000);
    const failure = h.pod.status.value;
    expect(statusMessage(failure)).toMatch(/dependency installation failed/i);
    h.starts.at(-1)!.crash();
    await vi.advanceTimersByTimeAsync(1000);
    expect(h.pod.status.value).toEqual(failure);
    expect(h.pod.retryable).toBe(true);
    expect(h.starts).toHaveLength(2);
    h.failInstallation(false);
    doc.value = original;
    await vi.advanceTimersByTimeAsync(1000);
    expect(h.pod.status.value.is).toBe('ready');
  });

  it('rechecks the restored manifest after a failed edit in the file editor', async () => {
    const h = harness();
    await boot(h);
    const doc = h.session.doc as Ref<PatchDocument>;
    const initial = doc.value;
    const pkg = JSON.parse(textFiles(initial.files)['package.json']!);
    pkg.dependencies = { ...pkg.dependencies, three: '0.180.0' };
    h.failInstallation(true);
    doc.value = {
      ...initial,
      files: { ...initial.files, 'package.json': { text: JSON.stringify(pkg) } },
    };
    await vi.advanceTimersByTimeAsync(1000);
    expect(h.pod.status.value.is).toBe('failed');
    h.failInstallation(false);
    doc.value = initial;
    await vi.advanceTimersByTimeAsync(1000);
    expect(h.pod.status.value.is).toBe('ready');
  });
});
