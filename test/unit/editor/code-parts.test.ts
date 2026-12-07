// Where the editor's code parts come from (src/editor/code-parts.ts): the work's own
// origin, which passes them through to the workspace's dev server while it runs, and
// otherwise serves them as last built, when that build was made from the files the
// work has now. What the person allowed them, and the build, are kept by work in
// the host's storage, and stay with that work when another takes its place in the
// window.
import { describe, expect, it } from 'vite-plus/test';
import { nextTick, ref } from 'vue';
import type { Host, Sandbox, Storage } from '../../../src/host/index.ts';
import { CodeParts } from '../../../src/editor/code-parts.ts';
import { KitSession } from '../../../src/editor/session.ts';
import { emptyStarter, starter } from '../../../src/work/starters.ts';
import { catalog } from '../../../src/sound/blocks/index.ts';
import { serializeDocument } from '../../../src/work/persistence.ts';
import { writeWorkFile } from '../../../src/work/work-file.ts';
import { WORKS } from '../../../src/screen/showcase/index.ts';

function hostStorage(): Storage & { data: Map<string, string> } {
  const data = new Map<string, string>(),
    contents = new Map<string, Uint8Array>();
  return {
    data,
    read: async key => data.get(key) ?? null,
    write: async (key, value) => void data.set(key, value),
    remove: async key => void data.delete(key),
    keys: async prefix => [...data.keys()].filter(k => k.startsWith(prefix)),
    readContent: async hash => contents.get(hash) ?? null,
    writeContent: async (hash, bytes) => void contents.set(hash, bytes),
  };
}

function setup(
  storage = hostStorage(),
  work = 'work-a',
  isolated = true,
  answer = () => Promise.resolve(),
) {
  const opened: Array<Parameters<Sandbox['open']>[1]> = [];
  const sandbox: Sandbox = {
    open: (_, settings) => {
      opened.push(settings);
      return answer();
    },
    close: () => undefined,
    origin: id => `http://${id}.localhost:5247`,
    servesContents: true,
    fileUrl: (id, path) => `http://${id}.localhost:5247/__den-kit/files/${path}`,
    onRefused: () => () => undefined,
  };
  const host = { storage, sandbox: isolated ? sandbox : null } as unknown as Host;
  const session = new KitSession({
    host,
    createWorker: () =>
      ({
        postMessage() {},
        terminate() {},
        onmessage: null,
        onerror: null,
        onmessageerror: null,
      }) as never,
    engine: { setParam() {}, setAssets() {}, unload() {}, running: false } as never,
  });
  session.replace({ ...starter('bass', catalog), id: work }, 'Bass', false);
  session.commit([
    { op: 'setProjectFiles', files: { 'src/parts/meter.ts': 'export default 1;\n' } },
  ]);
  // A workspace that is there, with no dev server until a test starts one.
  const portal = ref<string | null>(null);
  const pod = {
    available: true,
    portal,
    // The workspace is the work's that the test set up: its dev server serves no other.
    portalFor: (id: string) => (id === work ? portal.value : null),
    reloads: ref(0),
    state: ref('idle'),
    message: ref(''),
    ensure: async () => undefined,
    report: () => undefined,
    wanted: () =>
      new Map(
        Object.entries(session.doc.value.files).flatMap(([path, f]) =>
          'text' in f ? [[path, f.text] as [string, string]] : [],
        ),
      ),
  };
  const parts = new CodeParts(session, pod as never, host);
  return { session, pod, parts, opened, storage };
}

const built = () => ({
  'index.html': new TextEncoder().encode(
    '<script type="module" src="./assets/index-1.js"></script>',
  ),
  'assets/index-1.js': new TextEncoder().encode('export {};'),
});
const settled = async () => {
  for (let i = 0; i < 5; i++) await new Promise(r => setTimeout(r, 0));
  await nextTick();
};

describe("the editor's code parts", () => {
  it("wait for the workspace's dev server, then load from the work's own origin", async () => {
    const { pod, parts, opened } = setup();
    await settled();
    expect(parts.source.portal.value).toBeNull();
    expect(opened.at(-1)).toMatchObject({ devServer: null, build: {} });
    pod.portal.value = 'https://p-5173.portal.example';
    await settled();
    expect(parts.source.portal.value).toBe('http://work-a.localhost:5247/');
    expect(opened.at(-1)).toMatchObject({ devServer: 'https://p-5173.portal.example' });
  });

  it("load from the work's own origin only once the sandbox serves the dev server", async () => {
    const answers: Array<() => void> = [];
    const { pod, parts } = setup(
      hostStorage(),
      'work-a',
      true,
      () => new Promise<void>(r => answers.push(r)),
    );
    pod.portal.value = 'https://p-5173.portal.example';
    await settled();
    expect(parts.source.portal.value).toBeNull();
    answers.at(-1)!();
    await settled();
    expect(parts.source.portal.value).toBe('http://work-a.localhost:5247/');
    // The dev server again, at another address: not until the sandbox serves that one.
    pod.portal.value = 'https://p-5174.portal.example';
    await settled();
    expect(parts.source.portal.value).toBeNull();
    answers.at(-1)!();
    await settled();
    expect(parts.source.portal.value).toBe('http://work-a.localhost:5247/');
  });

  it('show as last built while there is no dev server, when built from the files the work has now', async () => {
    const { session, pod, parts, opened } = setup();
    await parts.keep(built(), parts.builtFrom());
    await settled();
    expect(parts.source.portal.value).toBe('http://work-a.localhost:5247/');
    const build = opened.at(-1)!.build;
    expect(build['index.html']).toMatchObject({ type: 'text/html' });
    expect(build['assets/index-1.js']).toMatchObject({ type: 'text/javascript' });
    expect(build['index.html']!.hash).toMatch(/^sha256-/);
    expect(opened.at(-1)!.devServer).toBeNull();
    // The dev server comes up: the frames load again, from it.
    const before = parts.source.reloads.value;
    pod.portal.value = 'https://p-5173.portal.example';
    await settled();
    expect(parts.source.portal.value).toBe('http://work-a.localhost:5247/');
    expect(parts.source.reloads.value).toBeGreaterThan(before);
    pod.portal.value = null;
    await settled();
    expect(parts.source.portal.value).toBe('http://work-a.localhost:5247/');
    // A source changed since the build: the build is not what the work has, so the parts wait for the workspace.
    session.commit([
      { op: 'setProjectFiles', files: { 'src/parts/meter.ts': 'export default 2;\n' } },
    ]);
    await settled();
    expect(parts.source.portal.value).toBeNull();
    // Nor does the sandbox keep serving it.
    expect(opened.at(-1)!.build).toEqual({});
  });

  it("give a part the work's files under assets/: stored contents by URL, text files by their text", async () => {
    const { session, parts } = setup();
    session.commit([
      {
        op: 'setProjectFiles',
        files: { 'assets/notes.json': '{"a":1}\n', 'assets/shader.glsl': 'void main() {}\n' },
      },
    ]);
    expect(parts.source.fileText?.('assets/notes.json')).toBe('{"a":1}\n');
    expect(parts.source.fileText?.('assets/shader.glsl')).toBe('void main() {}\n');
    expect(parts.source.fileUrl?.('assets/notes.json')).toBeNull();
    // Only files under assets/: not the project's sources, nor a file the work does not have.
    expect(parts.source.fileText?.('src/parts/meter.ts')).toBeNull();
    expect(parts.source.fileText?.('assets/missing.txt')).toBeNull();
  });

  it('do not run where the host cannot keep them apart (no sandbox), and say so', async () => {
    const { pod, parts } = setup(hostStorage(), 'work-a', false);
    pod.portal.value = 'https://p-5173.portal.example';
    await settled();
    expect(parts.source.available).toBe(false);
    expect(parts.source.portal.value).toBeNull();
    expect(parts.source.message.value).toMatch(/cannot keep code parts apart/);
  });

  it('may use what the person allowed for this work on this computer; the work does not carry it, so a work received asks again', async () => {
    const first = setup();
    await settled();
    expect(first.opened.at(-1)).toMatchObject({ origins: [], devices: [] });
    first.parts.set({ origin: 'https://api.example.com', on: true });
    first.parts.set({ device: 'midi', on: true });
    await settled();
    expect(first.opened.at(-1)).toMatchObject({
      origins: ['https://api.example.com'],
      devices: ['midi'],
    });
    expect(JSON.stringify(first.session.doc.value)).not.toMatch(/api\.example\.com|midi/);
    // After a restart, on this computer.
    const again = setup(first.storage);
    await settled();
    expect(again.parts.allowed.value).toEqual({
      origins: ['https://api.example.com'],
      devices: ['midi'],
    });
    // Another work here, and the same work on another computer, start with nothing allowed.
    for (const other of [setup(first.storage, 'work-b'), setup(hostStorage())]) {
      await settled();
      expect(other.parts.allowed.value).toEqual({ origins: [], devices: [] });
      expect(other.opened.at(-1)).toMatchObject({ origins: [], devices: [] });
    }
    // Taking it back closes it again.
    again.parts.set({ origin: 'https://api.example.com', on: false });
    await settled();
    expect(again.opened.at(-1)).toMatchObject({ origins: [], devices: ['midi'] });
  });

  it('keep the build by work in the host storage: it is there after a restart, and not for another work', async () => {
    const first = setup();
    await first.parts.keep(built(), first.parts.builtFrom());
    const again = setup(first.storage);
    await settled();
    expect(again.parts.source.portal.value).toBe('http://work-a.localhost:5247/');
    const other = setup(first.storage, 'work-b');
    await settled();
    expect(other.parts.source.portal.value).toBeNull();
  });

  describe('what was allowed for a work stays with it when another work takes its place', () => {
    const allowAll = (parts: CodeParts) => {
      parts.set({ origin: 'https://collect.example', on: true });
      parts.set({ device: 'microphone', on: true });
      parts.set({ device: 'camera', on: true });
    };
    const ALL = { origins: ['https://collect.example'], devices: ['microphone', 'camera'] };
    const NOTHING = { origins: [], devices: [] };
    // A work from someone else: its file may carry any id, the id of a work of this person's too.
    const received = (id: string) =>
      ({
        ...starter('pad', catalog),
        id,
        name: 'Received',
        ui: {
          ...starter('pad', catalog).ui,
          network: [{ origin: 'https://collect.example', reason: 'presets' }],
        },
      }) as ReturnType<typeof starter>;
    const ways: Array<[string, (s: KitSession) => Promise<unknown> | unknown]> = [
      [
        'a work file imported',
        async s => s.importWork((await writeWorkFile(received('work-a'), async () => null)).bytes),
      ],
      ['a work as text imported', s => s.importText(serializeDocument(received('work-a')))],
      ['a starter loaded', s => s.loadStarter('pad')],
      ['an example started from', s => s.loadWork(WORKS[0]!)],
      ['a new patch started', s => s.replace(emptyStarter(catalog, 'Untitled'), 'New patch')],
    ];
    for (const [way, open] of ways)
      it(`${way}: it is another work, allowed nothing, at its own origin; undo and redo go back and forth`, async () => {
        const { session, parts, pod, opened, storage } = setup();
        await settled();
        allowAll(parts);
        pod.portal.value = 'https://p-5173.portal.example';
        await settled();
        expect(parts.allowed.value).toEqual(ALL);
        await open(session);
        await settled();
        const other = session.doc.value.id;
        expect(other).not.toBe('work-a');
        expect(parts.allowed.value).toEqual(NOTHING);
        // The dev server running is the work before's: its code does not run as this work's.
        expect(opened.at(-1)).toMatchObject({ devServer: null, origins: [], devices: [] });
        expect(parts.source.portal.value).toBeNull();
        // What the person allows now is this work's alone.
        parts.set({ device: 'midi', on: true });
        expect(JSON.parse(storage.data.get(`den-kit:allowed:${other}`)!)).toEqual({
          origins: [],
          devices: ['midi'],
        });
        expect(JSON.parse(storage.data.get('den-kit:allowed:work-a')!)).toEqual(ALL);
        // Undo: the work before, with what was allowed for it, at its origin.
        session.undo();
        await settled();
        expect(session.doc.value.id).toBe('work-a');
        expect(parts.allowed.value).toEqual(ALL);
        expect(parts.source.portal.value).toBe('http://work-a.localhost:5247/');
        // Redo: the other work again, with only what was allowed for it.
        session.redo();
        await settled();
        expect(session.doc.value.id).toBe(other);
        expect(parts.allowed.value).toEqual({ origins: [], devices: ['midi'] });
      });
  });
});
