// Reading the project back when the work refuses what changed: the project's text
// files go back to the work's version, so the preview shows the work and no later
// read-back keeps what was refused.
import { shallowRef } from 'vue';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vite-plus/test';
import { catalog } from '../../../src/sound/blocks/index.ts';
import { starter } from '../../../src/work/starters.ts';
import { applyIntents } from '../../../src/work/ops.ts';
import type { PodHost, PodRunResult, Portal } from '../../../src/host/workspace.ts';
import { DEV_PORT, PodSession, type WorkspaceSession } from '../../../src/workspace/pod-session.ts';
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
function harness(project: Record<string, string>) {
  const doc = applyIntents(
    starter('bass', catalog),
    [{ op: 'setProjectFiles', files: project }],
    catalog,
  ).doc;
  const session = {
    catalog,
    doc: shallowRef(doc),
    assets: { read: async () => null },
    soundAssets: () => [],
  } as unknown as WorkspaceSession;
  const files = new Map<string, string>();
  let portal: ((p: Portal) => void) | null = null;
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
            .filter(p => !p.startsWith('.git/'))
            .join('\n'),
        );
      if (command.startsWith('rm -f -- '))
        for (const [, path] of command.matchAll(/'([^']*)'/g)) files.delete(`${dir}${path}`);
      return success();
    },
    start(name) {
      queueMicrotask(() => portal?.({ port: DEV_PORT, url: 'https://preview.example.test/' }));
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
    onPortal(listener) {
      portal = listener;
      return () => {
        portal = null;
      };
    },
  };
  const pod = new PodSession(session, { kind: 'fake', create: async () => host }, kitFiles());
  pods.push(pod);
  return { pod, files, host, session };
}

describe('reading the project back', () => {
  it("when the work refuses what changed, the project's text files go back to the work's, and nothing of it lands later", async () => {
    const { pod, files } = harness({ 'src/main.ts': 'work\n', 'src/gone.ts': 'stays\n' });
    const ready = pod.ensure();
    await vi.advanceTimersByTimeAsync(1000);
    await ready;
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

  it('another work opened while the project is read back: nothing lands there, and once its work is back the change is neither written over nor lost', async () => {
    const { pod, files, host, session } = harness({ 'src/main.ts': 'work\n' });
    const ready = pod.ensure();
    await vi.advanceTimersByTimeAsync(1000);
    await ready;
    const at = (path: string) => `${pod.projectDir}/${path}`;
    const mine = session.doc.value;
    // A command changed a file; another work opens (an import) while den-kit reads the project.
    files.set(at('src/main.ts'), 'command\n');
    const run = host.run.bind(host);
    let open = true;
    host.run = async (command, options) => {
      const result = await run(command, options);
      if (open && command.includes('ls-files -co')) {
        open = false;
        (session.doc as { value: typeof mine }).value = { ...mine, id: 'another-work' };
      }
      return result;
    };
    const land = vi.fn(() => ({ ok: true as const }));
    expect(await pod.keepChanges(land)).toMatchObject({ changes: {}, refused: expect.any(String) });
    expect(land).not.toHaveBeenCalled();
    // Undo: its work comes back, and den-kit writes the work into the project, but not over the command's change.
    (session.doc as { value: typeof mine }).value = mine;
    await vi.advanceTimersByTimeAsync(1000);
    expect(files.get(at('src/main.ts'))).toBe('command\n');
    // The next read back brings it into the work.
    expect(await pod.keepChanges(land)).toEqual({
      changes: { 'src/main.ts': 'changed' },
      skipped: [],
    });
    expect(land).toHaveBeenCalledWith([
      { op: 'setProjectFiles', files: { 'src/main.ts': 'command\n' } },
    ]);
  });
});
