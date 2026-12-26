// Reading text files back from the pod: what a command changed, what the person
// saved while it ran, and what stays in the work when a change cannot be kept.
import { shallowRef } from 'vue';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vite-plus/test';
import { catalog } from '../../../src/sound/blocks/index.ts';
import { starter } from '../../../src/work/starters.ts';
import { applyIntents, type Intent } from '../../../src/work/ops.ts';
import { textFiles, WORK_LIMITS } from '../../../src/work/files.ts';
import type { PodHost, PodRunResult } from '../../../src/host/workspace.ts';
import { PodSession, type WorkspaceSession } from '../../../src/workspace/pod-session.ts';
import { kitFiles } from '../../../src/screen/kit-files.ts';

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
  const doc = applyIntents(
    starter('bass', catalog),
    [{ op: 'setProjectFiles', files: project }],
    catalog,
  ).doc;
  const live = shallowRef(doc);
  const session = {
    catalog,
    doc: live,
    commit(intents: Intent[]) {
      live.value = applyIntents(live.value, intents, catalog).doc;
      return { ok: true };
    },
    assets: { read: async () => null },
    soundAssets: () => [],
  } as unknown as WorkspaceSession;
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
  return { pod, files, host, session, work: () => textFiles(live.value.files) };
}

describe('reading the project back', () => {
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
