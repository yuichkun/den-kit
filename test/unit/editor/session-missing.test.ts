// A work whose record names a file whose contents its storage no longer holds:
// it opens and says which files are missing, and it still exports, without them.
// A playable build leaves out what it cannot read, and says so apart from the work file.
import { describe, expect, it, vi } from 'vite-plus/test';
import { KitSession, listPaths, type StorageLike } from '../../../src/editor/session.ts';
import { catalog } from '../../../src/sound/blocks/index.ts';
import { AssetStore } from '../../../src/work/asset-store.ts';
import { sha256 } from '../../../src/work/files.ts';
import { readWorkFile } from '../../../src/work/work-file.ts';
import { PLAYABLE_MANIFEST } from '../../../src/work/playable.ts';
import type { WorkerLike } from '../../../src/sound/compile/compile-client.ts';
import type { Artifact } from '../../../src/sound/compile/protocol.ts';

function memoryStorage(): StorageLike {
  const data = new Map<string, string>();
  return {
    getItem: key => data.get(key) ?? null,
    setItem: (key, value) => void data.set(key, value),
    removeItem: key => void data.delete(key),
  };
}
const session = (storage: StorageLike, assets: AssetStore) =>
  new KitSession({
    storage,
    assets,
    createWorker: () => {
      const worker: WorkerLike = {
        postMessage({ id }) {
          // The compiler loads, then the compile itself times out.
          worker.onmessage?.({ data: { id, phase: 'compiling' } });
        },
        terminate() {},
        onmessage: null,
        onerror: null,
      };
      return worker as unknown as Worker;
    },
    compileTimeoutMs: 50,
    engine: { setParam() {}, setAssets() {}, unload() {}, running: false } as never,
  });

const png = (n: number) =>
  new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 1, n]);

async function savedWork() {
  const kept = png(1);
  const keptHash = await sha256(kept);
  const lostHash = await sha256(png(2));
  const lost2Hash = await sha256(png(3));
  const asset = (name: string, hash: string) => ({
    id: `assets/${name}`,
    name,
    mime: 'image/png',
    bytes: 14,
    hash,
  });
  const storage = memoryStorage();
  const before = session(storage, new AssetStore());
  before.restore('bass');
  before.commit([
    { op: 'addAsset', asset: asset('kept.png', keptHash) },
    { op: 'addAsset', asset: asset('lost.png', lostHash) },
    { op: 'addAsset', asset: asset('gone.png', lost2Hash) },
  ]);
  before.saveNow();
  // The record is kept; the storage holds the contents of one file only.
  const assets = new AssetStore({
    readContent: async hash => (hash === keptHash ? kept : null),
    writeContent: async () => {},
  });
  return { storage, assets, keptHash, lostHash };
}

describe('a work whose storage lost the contents of some files', () => {
  it('opens and says which files are missing', async () => {
    const { storage, assets } = await savedWork();
    const s = session(storage, assets);
    expect(s.restore('bass')).toBe(true);
    await expect
      .poll(() => s.toasts.value.map(t => t.text))
      .toContain(
        'assets/gone.png and assets/lost.png have lost their contents, so they do not show or play; exporting the work leaves them out.',
      );
  });

  it('exports the rest, says once which files are left out, and the file opens', async () => {
    const { storage, assets, keptHash, lostHash } = await savedWork();
    const s = session(storage, assets);
    s.restore('bass');
    await expect.poll(() => s.toasts.value.length).toBe(1);
    s.toasts.value = [];
    const bytes = await s.exportWork();
    const texts = s.toasts.value.map(t => t.text);
    expect(texts.filter(t => t.includes('assets/lost.png'))).toEqual([
      'The work file leaves out assets/gone.png and assets/lost.png, whose contents are missing.',
    ]);
    const read = await readWorkFile(bytes, catalog);
    if (!read.ok) throw new Error(read.error);
    expect(read.contents.has(keptHash)).toBe(true);
    expect(read.contents.has(lostHash)).toBe(false);
    expect(Object.keys(read.doc.files)).toContain('assets/kept.png');
    expect(read.report.map(i => i.message)).toContain(
      'assets/lost.png: its contents are not in the work file; left out.',
    );
  });

  it('makes the playable build without what it cannot read, and says what only the build left out', async () => {
    const shipped = {
      id: 'assets/den-kit/brass-knob.svg',
      name: 'brass-knob.svg',
      mime: 'image/svg+xml',
      bytes: 10,
      url: '/showcase/brass-knob.svg',
    };
    const { storage, assets, keptHash, lostHash } = await savedWork();
    const s = session(storage, assets);
    s.restore('bass');
    s.commit([{ op: 'addAsset', asset: shipped }]);
    await expect.poll(() => s.toasts.value.length).toBe(1);
    s.toasts.value = [];
    s.compileApart = async () =>
      ({
        hash: 'h',
        meta: {},
        moduleSource: '',
        wasm: new ArrayBuffer(1),
        processorName: 'p',
        sampleRate: 48000,
        compileMs: 1,
      }) as unknown as Artifact;
    // The build's read of the kept file fails, as storage may; the work file, written after, has it.
    const read = assets.read.bind(assets);
    let failed = false;
    assets.read = async meta => {
      if (meta.id !== 'assets/kept.png' || failed) return read(meta);
      failed = true;
      throw new Error('The storage could not be read.');
    };
    // den-kit's player is there; its own picture cannot be fetched.
    vi.stubGlobal('location', { href: 'http://den-kit.test/' });
    vi.stubGlobal('fetch', async (url: URL | string) => {
      const path = new URL(String(url), 'http://den-kit.test/').pathname;
      if (path === '/player/manifest.json')
        return new Response(JSON.stringify({ 'player.html': { file: 'player.html' } }));
      if (path === '/player/player.html') return new Response('<!doctype html>');
      return new Response(null, { status: 404 });
    });
    try {
      const bytes = await s.exportWork();
      expect(s.toasts.value.map(t => t.text)).toEqual([
        'The work file leaves out assets/gone.png and assets/lost.png, whose contents are missing.',
        'The playable build leaves out assets/den-kit/brass-knob.svg and assets/kept.png: they could not be read (export again).',
      ]);
      const read = await readWorkFile(bytes, catalog);
      if (!read.ok) throw new Error(read.error);
      expect(read.contents.has(keptHash)).toBe(true);
      expect(read.contents.has(lostHash)).toBe(false);
      expect(Object.keys(read.build)).toContain(PLAYABLE_MANIFEST);
      expect(Object.keys(read.build).filter(path => path.startsWith('assets/'))).toEqual([]);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('names the files in one message, the rest counted after five', () => {
    expect(listPaths(['a'])).toBe('a');
    expect(listPaths(['a', 'b', 'c'])).toBe('a, b and c');
    expect(listPaths(['a', 'b', 'c', 'd', 'e', 'f', 'g'])).toBe('a, b, c, d, e and 2 more');
  });
});
