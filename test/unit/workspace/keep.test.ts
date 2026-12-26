// Reading text files back from the pod: what a command changed, what the person
// saved while it ran, and what stays in the work when a change cannot be kept.
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vite-plus/test';
import { LlmController, type LlmTransport } from '../../../src/ai/llm.ts';
import { AiRequests } from '../../../src/ai/requests.ts';
import { textFiles, WORK_LIMITS } from '../../../src/work/files.ts';
import type { PodHost, PodRunResult } from '../../../src/host/workspace.ts';
import { PodSession } from '../../../src/workspace/pod-session.ts';
import { kitFiles } from '../../../src/screen/kit-files.ts';
import { FakeLlmTransport } from '../../helpers/fake-llm-transport.ts';
import { testSession } from '../../helpers/test-session.ts';

const success = (output = ''): PodRunResult => ({ exitCode: 0, output, timedOut: false, ms: 1 });
const pods: PodSession[] = [];
beforeEach(() =>
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date', 'performance'] }),
);
afterEach(() => {
  for (const pod of pods.splice(0)) pod.dispose();
  vi.useRealTimers();
});

/** A pod whose disk is a map: it lists the project's files (as git does, without .git) and removes files; other commands just succeed. */
async function harness(project: Record<string, string>) {
  const session = testSession();
  session.loadStarter('bass');
  expect(session.commit([{ op: 'setProjectFiles', files: project }]).ok).toBe(true);
  const files = new Map<string, string>();
  const host: PodHost = {
    kind: 'fake',
    home: '/home/test',
    network() {},
    stopAll: async () => undefined,
    run: async (command, options) => {
      const dir = `${options?.cwd ?? '/home/test'}/`;
      if (command.includes('ls-files -co'))
        return success(
          [...files.keys()]
            .filter(p => p.startsWith(dir))
            .map(p => p.slice(dir.length))
            .filter(p => !p.startsWith('.git/') && !p.startsWith('node_modules/'))
            .join('\n'),
        );
      if (command.includes('fs.lstatSync')) {
        const paths = [...command.matchAll(/'([^']*)'/g)].slice(1).map(m => m[1]);
        return success(paths.flatMap((path, i) => (files.has(dir + path) ? [] : [i])).join('\n'));
      }
      if (command.startsWith('rm -f -- '))
        for (const [, path] of command.matchAll(/'([^']*)'/g)) files.delete(`${dir}${path}`);
      return success();
    },
    start(name, _script, options) {
      queueMicrotask(() => options?.onOutput?.('Project builder ready.\n'));
      return {
        name,
        done: new Promise<void>(() => {}),
        running: true,
        output: () => '',
        stop: async () => undefined,
      };
    },
    async writeFile(path, content) {
      files.set(path, typeof content === 'string' ? content : new TextDecoder().decode(content));
    },
    async readFile(path) {
      return files.get(path) ?? null;
    },
  };
  const pod = new PodSession(
    session,
    { is: 'available', workspace: { kind: 'fake', create: async () => host } },
    kitFiles(),
  );
  pods.push(pod);
  const ready = pod.ensure();
  await vi.advanceTimersByTimeAsync(1000);
  await ready;
  session.pod = pod;
  return { pod, files, host, session, work: () => textFiles(session.doc.value.files) };
}

function connectAI(session: ReturnType<typeof testSession>) {
  vi.useRealTimers();
  const ai = new FakeLlmTransport();
  const llm = new LlmController(session, new AiRequests(session), ai as unknown as LlmTransport);
  onTestFinished(() => llm.dispose());
  return { ai, llm };
}

describe('reading the project back', () => {
  it.each(['kit_bash', 'kit_write_file'])(
    'keeps %s from the next request after Stop',
    async tool => {
      const { pod, host, session, files, work } = await harness({ 'a.ts': 'saved' });
      const { ai, llm } = connectAI(session);
      const run = host.run;
      let finish!: () => void;
      host.run = async (command, options) => {
        if (command === 'first') {
          await new Promise<void>(resolve => (finish = resolve));
          files.set(pod.projectDir + '/discard.ts', 'stopped');
        }
        if (command === 'second') files.set(pod.projectDir + '/b.ts', 'next');
        return run(command, options);
      };
      const first = llm.run('start').id;
      ai.emit({
        t: 'tool.call',
        id: first,
        callId: '1',
        tool: 'kit_bash',
        args: { command: 'first' },
      });
      await vi.waitFor(() => expect(finish).toBeDefined());
      llm.stop();
      ai.done(first, 'interrupted');
      const next = llm.run('continue').id;
      const answer = ai.call(
        next,
        '2',
        tool,
        tool === 'kit_bash' ? { command: 'second' } : { path: 'b.ts', content: 'next' },
      );
      await new Promise(resolve => setTimeout(resolve, 0));
      finish();
      expect((await answer).success).toBe(true);
      expect(work()).toEqual({ 'a.ts': 'saved', 'b.ts': 'next' });
      expect(await pod.readFile('discard.ts')).toBeNull();
      expect(await pod.readFile('b.ts')).toBe('next');
      ai.done(next);
    },
  );

  it('refuses only the conflicting write in a pair of concurrent AI calls', async () => {
    const { pod, session, work } = await harness({ 'a.ts': 'old', 'b.ts': 'old' });
    const { ai, llm } = connectAI(session);
    const { id } = llm.run('edit both');
    session.commit([{ op: 'setProjectFiles', files: { 'a.ts': 'saved' } }]);
    expect(await pod.readFile('a.ts')).toBe('saved');
    const write = (path: string) => ai.call(id, path, 'kit_write_file', { path, content: 'AI' });
    const [a, b] = await Promise.all([write('a.ts'), write('b.ts')]);
    expect(a.success).toBe(false);
    expect(b.success).toBe(true);
    expect(work()).toEqual({ 'a.ts': 'saved', 'b.ts': 'AI' });
    expect(await pod.readFile('a.ts')).toBe('saved');
    ai.done(id);
  });

  it.each(['command', 'write', 'list', 'read', 'land'])(
    'rolls back a failed %s before the next command',
    async failure => {
      const { pod, host, files, work } = await harness({ 'a.ts': 'saved', 'b.ts': 'other' });
      const path = pod.projectDir + '/a.ts';
      const controls = pod.projectDir + '/src/kit/controls.ts';
      const generated = files.get(controls);
      const fail = () => {
        throw Error('Interrupted');
      };
      const land = vi.fn(fail);
      if (failure === 'command')
        vi.spyOn(host, 'run').mockImplementationOnce(async () => {
          files.set(path, 'partial');
          files.set(pod.projectDir + '/new.ts', 'partial');
          files.delete(controls);
          return fail();
        });
      if (failure === 'list')
        vi.spyOn(host, 'run').mockResolvedValueOnce({
          ...success(),
          timedOut: true,
          exitCode: null,
        });
      if (failure === 'write')
        vi.spyOn(host, 'writeFile').mockImplementationOnce(async () => {
          files.set(path, 'partial');
          fail();
        });
      if (failure === 'read')
        vi.spyOn(host, 'readFile')
          .mockResolvedValueOnce('partial')
          .mockRejectedValueOnce(Error('Interrupted'));
      const change =
        failure === 'command'
          ? pod.access().bash('build', 1000, land)
          : pod.access().writeFile('a.ts', 'partial', land);
      const next = pod.runForYou('ls');
      await expect(change).rejects.toThrow(failure === 'list' ? 'Could not update' : 'Interrupted');
      expect((await next).changed).toEqual([]);
      expect(work()).toEqual({ 'a.ts': 'saved', 'b.ts': 'other' });
      expect(await pod.readFile('a.ts')).toBe('saved');
      expect(await pod.readFile('new.ts')).toBeNull();
      expect(files.get(controls)).toBe(generated);
      expect(pod.pendingChanges).toBe(false);
      expect(pod.log.value.some(entry => entry.running && entry.command === 'build')).toBe(false);
      expect(land).toHaveBeenCalledTimes(failure === 'land' ? 1 : 0);
    },
  );

  it('retries a failed removal before the next command can keep the refused file', async () => {
    const { pod, host, work } = await harness({ 'a.ts': 'saved' });
    const run = host.run;
    host.run = async (command, options) =>
      command.startsWith('rm -f --') ? { ...success(), exitCode: 1 } : run(command, options);
    await expect(
      pod.access().writeFile('new.ts', 'AI', () => ({ ok: false, message: 'Stopped' })),
    ).rejects.toThrow('Could not update');
    await expect(pod.runForYou('ls')).rejects.toThrow('could not update');
    host.run = run;
    await pod.retry();
    expect(await pod.readFile('new.ts')).toBeNull();
    expect((await pod.runForYou('ls')).changed).toEqual([]);
    expect(work()).toEqual({ 'a.ts': 'saved' });
  });

  it('blocks subsequent commands until a failed rollback succeeds on retry', async () => {
    const { pod, host, work } = await harness({ 'a.ts': 'saved' });
    const write = host.writeFile;
    host.writeFile = async (path, text) => {
      if (text === 'saved') throw Error('Disk full');
      return write(path, text);
    };
    await expect(
      pod.access().writeFile('a.ts', 'AI', () => ({ ok: false, message: 'Stopped' })),
    ).rejects.toThrow('Disk full');
    expect(pod.status.value).toMatchObject({ is: 'failed', retry: 'sync' });
    await expect(pod.runForYou('ls')).rejects.toThrow('could not update');
    host.writeFile = write;
    await pod.retry();
    expect(await pod.readFile('a.ts')).toBe('saved');
    expect((await pod.runForYou('ls')).changed).toEqual([]);
    expect(work()).toEqual({ 'a.ts': 'saved' });
  });

  it('never takes a missing write for a deletion', async () => {
    const { pod, host, files, work } = await harness({ 'a.ts': 'saved' });
    vi.spyOn(host, 'writeFile').mockImplementationOnce(async path => void files.delete(path));
    const land = vi.fn(() => ({ ok: true as const }));
    const result = await pod.access().writeFile('a.ts', 'AI', land);
    expect(result.skipped).toEqual([expect.stringContaining('a.ts (could not be read')]);
    expect(land).not.toHaveBeenCalled();
    expect(work()).toEqual({ 'a.ts': 'saved' });
    expect(await pod.readFile('a.ts')).toBe('saved');
  });

  it('keeps an unreadable new file out of the next command', async () => {
    const { pod, files, host, work } = await harness({ 'a.ts': 'saved' });
    const path = pod.projectDir + '/partial.ts';
    const read = host.readFile;
    files.set(path, 'unfinished');
    host.readFile = async file => (file === path ? null : read(file));
    await pod.keepChanges(() => ({ ok: false, message: 'Stopped' }));
    host.readFile = read;
    expect((await pod.runForYou('ls')).changed).toEqual([]);
    expect(work()).toEqual({ 'a.ts': 'saved' });
    expect(await pod.readFile('partial.ts')).toBeNull();
  });

  it.each(['you', 'ai'] as const)(
    'keeps edits made while a second command runs for %s',
    async who => {
      const { pod, host, session, work } = await harness({ 'a.ts': 'one', 'b.ts': 'two' });
      const run = host.run;
      host.run = async (command, options) => {
        if (command === 'second') {
          session.commit([
            { op: 'setProjectFiles', files: { 'a.ts': 'saved', 'b.ts': null, 'c.ts': 'new' } },
          ]);
        }
        return run(command, options);
      };
      const first = pod.runForYou('first');
      const second =
        who === 'you'
          ? pod.runForYou('second')
          : pod.access().bash('second', 1000, () => {
              throw Error('No command changes to keep');
            });
      expect(await first).toMatchObject({ changed: [], skipped: [] });
      expect(await second).toMatchObject(
        who === 'you' ? { changed: [], skipped: [] } : { changes: {}, skipped: [] },
      );
      expect(work()).toEqual({ 'a.ts': 'saved', 'c.ts': 'new' });
      expect(await pod.readFile('a.ts')).toBe('saved');
      expect(await pod.readFile('b.ts')).toBeNull();
      expect(await pod.readFile('c.ts')).toBe('new');
    },
  );

  it('keeps a save made while the command’s changes are being read', async () => {
    const { pod, files, host, session, work } = await harness({ 'a.ts': 'one' });
    files.set(pod.projectDir + '/a.ts', 'command');
    const read = host.readFile;
    host.readFile = async path => {
      if (path.endsWith('/a.ts')) {
        host.readFile = read;
        session.commit([{ op: 'setProjectFiles', files: { 'a.ts': 'saved' } }]);
      }
      return read(path);
    };
    const result = await pod.runForYou('update');
    expect(result.changed).toEqual([]);
    expect(result.skipped).toEqual([expect.stringContaining('a.ts changed in the work')]);
    expect(work()['a.ts']).toBe('saved');
    expect(await pod.readFile('a.ts')).toBe('saved');
  });

  it('leaves an AI write to its own conflict check before a queued Terminal command', async () => {
    const { pod, work } = await harness({ 'a.ts': 'saved' });
    const write = pod.access().writeFile('a.ts', 'AI', () => ({ ok: false, message: 'Conflict.' }));
    const next = pod.runForYou('ls');
    expect(await write).toMatchObject({ changes: { 'a.ts': 'changed' }, refused: 'Conflict.' });
    expect((await next).changed).toEqual([]);
    expect(work()['a.ts']).toBe('saved');
    expect(await pod.readFile('a.ts')).toBe('saved');
  });

  it('reports each command’s own changes when two commands are queued together', async () => {
    const { pod, files, host, work } = await harness({ 'a.ts': 'one', 'b.ts': 'two' });
    const run = host.run;
    host.run = async (command, options) => {
      if (command === 'first') files.set(pod.projectDir + '/a.ts', 'changed');
      if (command === 'second') {
        files.delete(pod.projectDir + '/b.ts');
        files.set(pod.projectDir + '/c.ts', 'three');
      }
      return run(command, options);
    };
    const first = pod.runForYou('first');
    const second = pod.runForYou('second');
    expect((await first).changed).toEqual(['a.ts']);
    expect((await second).changed.sort()).toEqual(['b.ts', 'c.ts']);
    expect(work()).toEqual({ 'a.ts': 'changed', 'c.ts': 'three' });
  });

  it('keeps unreadable text, restores rejected writes, and leaves unchanged text alone', async () => {
    const original = { 'a.ts': 'one', 'b.ts': 'two', 'c.ts': 'three', 'd.ts': 'a \uFFFD' };
    const { pod, host, files, work } = await harness(original);
    files.set(pod.projectDir + '/a.ts', 'x'.repeat(WORK_LIMITS.textBytes + 1));
    files.set(pod.projectDir + '/b.ts', 'a\0b');
    files.set(pod.projectDir + '/c.ts', 'unreadable change');
    const read = host.readFile;
    host.readFile = async path => (path.endsWith('/c.ts') ? null : read(path));
    const result = await pod.runForYou('check');
    expect(result.changed).toEqual([]);
    expect(result.skipped).toEqual([
      'a.ts (over 1 MB)',
      expect.stringContaining('b.ts (not text'),
      'c.ts (could not be read)',
    ]);
    expect(work()).toEqual(original);
    host.readFile = read;
    for (const [path, text] of Object.entries(original))
      expect(await pod.readFile(path)).toBe(text);
    expect(await pod.runForYou('check again')).toMatchObject({ changed: [], skipped: [] });
  });

  it("when the work refuses what changed, the project's text files go back to the work's, and nothing of it lands later", async () => {
    const { pod, files } = await harness({ 'src/main.ts': 'work\n', 'src/gone.ts': 'stays\n' });
    const at = (path: string) => `${pod.projectDir}/${path}`;
    expect(files.get(at('src/main.ts'))).toBe('work\n');
    // A command changes one file, makes one and deletes one.
    files.set(at('src/main.ts'), 'ai\n');
    files.set(at('src/new.ts'), 'new\n');
    files.delete(at('src/gone.ts'));
    const reloads = pod.reloads.value;
    expect(await pod.keepChanges(() => ({ ok: false, message: 'Refused.' }))).toEqual({
      changes: { 'src/main.ts': 'changed', 'src/new.ts': 'new', 'src/gone.ts': 'deleted' },
      skipped: [],
      refused: 'Refused.',
    });
    expect(files.get(at('src/main.ts'))).toBe('work\n');
    expect(files.has(at('src/new.ts'))).toBe(false);
    expect(files.get(at('src/gone.ts'))).toBe('stays\n');
    // Code parts show the work's version again.
    expect(pod.reloads.value).toBeGreaterThan(reloads);
    const land = vi.fn(() => ({ ok: true as const }));
    expect(await pod.keepChanges(land)).toEqual({ changes: {}, skipped: [] });
    expect(land).not.toHaveBeenCalled();
  });
});
