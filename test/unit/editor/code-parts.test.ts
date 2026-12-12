// Each work's origin serves its last completed build. The host keeps the build
// and the person's choices about network and devices by work.
import { describe, expect, it } from 'vite-plus/test';
import { nextTick, ref } from 'vue';
import type { Host, Sandbox, Storage } from '../../../src/host/index.ts';
import { CodeParts } from '../../../src/editor/code-parts.ts';
import { KitSession } from '../../../src/editor/session.ts';
import { PARTS_FOLDER } from '../../../src/work/playable.ts';
import { writeWorkFile } from '../../../src/work/work-file.ts';
import { starter } from '../../../src/work/starters.ts';
import { catalog } from '../../../src/sound/blocks/index.ts';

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
    listContents: async () => [...contents.keys()],
    removeContent: async hash => void contents.delete(hash),
  };
}

function setup(
  storage = hostStorage(),
  work = 'work-a',
  isolated = true,
  answer = () => Promise.resolve(),
) {
  const opened: Array<Parameters<Sandbox['open']>[1]> = [];
  const closed: string[] = [];
  const sandbox: Sandbox = {
    open: (_, settings) => {
      opened.push(settings);
      return answer();
    },
    close: id => void closed.push(id),
    origin: id => `http://${id}.localhost:5247`,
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
  const pod = {
    available: true,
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
  return { session, pod, parts, opened, closed, storage };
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
  it('closes a failed diagnostic preview without publishing it or borrowing work permissions', async () => {
    const { parts, opened, closed, storage } = setup();
    parts.set({ origin: 'https://api.example.com', on: true });
    parts.set({ device: 'microphone', on: true });
    await parts.keep(built(), parts.builtFrom());
    await settled();
    const before = parts.built.value;
    const saved = new Map(storage.data);
    let preview = '';
    await expect(
      parts.previewCheck({ 'index.html': new TextEncoder().encode('check') }, async origin => {
        preview = new URL(origin).hostname.split('.')[0];
        throw new Error('part failed to mount');
      }),
    ).rejects.toThrow('part failed to mount');
    expect(preview).not.toBe('work-a');
    expect(opened.at(-1)).toMatchObject({ files: {}, origins: [], devices: [] });
    expect(closed).toContain(preview);
    expect(parts.source.baseUrl.value).toBe('http://work-a.localhost:5247/');
    expect(parts.built.value).toBe(before);
    expect(storage.data).toEqual(saved);
  });

  it('publishes the last completed build before loading its frame and retains it while the pod is off', async () => {
    const answers: Array<() => void> = [];
    const { parts, opened, session } = setup(
      hostStorage(),
      'work-a',
      true,
      () => new Promise(resolve => answers.push(resolve)),
    );
    await parts.keep(built(), parts.builtFrom());
    await settled();
    expect(parts.source.baseUrl.value).toBeNull();
    answers.at(-1)!();
    await settled();
    expect(parts.source.baseUrl.value).toBe('http://work-a.localhost:5247/');
    const build = opened.at(-1)!.build;
    expect(build['index.html']).toMatchObject({ type: 'text/html' });
    expect(build['assets/index-1.js']).toMatchObject({ type: 'text/javascript' });
    session.commit([
      { op: 'setProjectFiles', files: { 'src/parts/meter.ts': 'export default 2;' } },
    ]);
    await settled();
    expect(opened.at(-1)!.build).toEqual(build);
  });

  it('keeps a published part visible when a source edit produces the same output', async () => {
    const { parts, session, opened } = setup();
    await parts.keep(built(), parts.builtFrom());
    await settled();
    const before = parts.source.baseUrl.value;
    expect(before).toBeTruthy();
    const count = opened.length;
    session.commit([
      { op: 'setProjectFiles', files: { 'src/parts/meter.ts': '// A note\nexport default 1;\n' } },
    ]);
    const from = parts.builtFrom();
    expect(parts.built.value?.from).not.toBe(from);
    await parts.keep(built(), from);
    await settled();
    expect(parts.built.value?.from).toBe(from);
    expect(opened.length).toBe(count);
    expect(parts.source.baseUrl.value).toBe(before);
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
    const { parts } = setup(hostStorage(), 'work-a', false);
    await settled();
    expect(parts.source.available).toBe(false);
    expect(parts.source.baseUrl.value).toBeNull();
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

  it('shows the imported playable build until the workspace builds the actual sources', async () => {
    const { session, parts, pod, opened } = setup();
    session.codeParts = parts;
    await settled();
    parts.set({ device: 'camera', on: true });
    const playable = Object.fromEntries(
      Object.entries(built()).map(([path, bytes]) => [PARTS_FOLDER + path, bytes]),
    );
    const { bytes } = await writeWorkFile(session.doc.value, async () => null, playable);
    expect(await session.importWork(bytes)).toBe(true);
    await settled();
    const imported = session.doc.value.id;
    expect(imported).not.toBe('work-a');
    expect(pod.state.value).toBe('idle');
    expect(parts.source.baseUrl.value).toBe(`http://${imported}.localhost:5247/`);
    expect(opened.at(-1)).toMatchObject({
      devices: [],
      build: {
        'index.html': { type: 'text/html' },
        'assets/index-1.js': { type: 'text/javascript' },
      },
    });
    // A supplied build need not match the sources in the same file.
    const supplied = parts.built.value!.files['index.html']!.hash;
    Object.assign(pod, {
      buildParts: async () => ({ 'index.html': new TextEncoder().encode('Local build') }),
    });
    pod.state.value = 'ready';
    await settled();
    expect(parts.built.value?.from).toBe(parts.builtFrom());
    const local = opened.at(-1)!.build['index.html']!;
    expect(local.type).toBe('text/html');
    expect(local.hash).not.toBe(supplied);
  });

  it('never publishes permissions or a cached build to an import claiming the open work’s ID', async () => {
    const { session, parts, opened } = setup();
    session.codeParts = parts;
    await settled();
    parts.set({ origin: 'https://api.example.com', on: true });
    parts.set({ device: 'microphone', on: true });
    await parts.keep(built(), parts.builtFrom());
    await settled();
    const original = opened.at(-1)!;
    expect(original.origins).toEqual(['https://api.example.com']);
    expect(original.devices).toEqual(['microphone']);
    expect(original.build).toHaveProperty(['index.html']);
    const before = opened.length;
    const { bytes } = await writeWorkFile(session.doc.value, async () => null);
    expect(await session.importWork(bytes)).toBe(true);
    await settled();
    const imported = session.doc.value.id;
    expect(imported).not.toBe('work-a');
    expect(opened.length).toBeGreaterThan(before);
    for (const settings of opened.slice(before))
      expect(settings).toMatchObject({ origins: [], devices: [], build: {} });
    expect(parts.source.baseUrl.value).toBeNull();
    session.undo();
    await settled();
    expect(session.doc.value.id).toBe('work-a');
    expect(opened.at(-1)).toEqual(original);
    session.redo();
    await settled();
    expect(session.doc.value.id).toBe(imported);
    expect(opened.at(-1)).toMatchObject({ origins: [], devices: [], build: {} });
  });

  it('keep the build by work in the host storage: it is there after a restart, and not for another work', async () => {
    const first = setup();
    await first.parts.keep(built(), first.parts.builtFrom());
    const again = setup(first.storage);
    await settled();
    expect(again.parts.source.baseUrl.value).toBe('http://work-a.localhost:5247/');
    const other = setup(first.storage, 'work-b');
    await settled();
    expect(other.parts.source.baseUrl.value).toBeNull();
  });
});
