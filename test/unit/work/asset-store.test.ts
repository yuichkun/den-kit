// The path a dropped file gets in the work: plain characters the work's paths take, its
// extension kept, so den-kit still knows what the file is. Memory holds only the contents
// the open work names, and a start removes from the storage the contents no record names.
import { describe, expect, it, vi } from 'vite-plus/test';
import {
  AssetStore,
  UNNAMED_CONTENTS_KEY,
  assetName,
  freeAssetPath,
  sweepContents,
} from '../../../src/work/asset-store.ts';
import { checkPath, typeOfPath } from '../../../src/work/files.ts';

const paths = (names: string[]) => {
  const taken = new Set<string>();
  return names.map(name => {
    const path = freeAssetPath(name, p => taken.has(p));
    taken.add(path);
    return path;
  });
};

describe('the path of a dropped file', () => {
  it('keeps the extension of a name with no plain characters, so each file stays what it is', () => {
    expect(paths(['キック.wav', 'スネア.wav', '背景.png', '写真.png'])).toEqual([
      'assets/file.wav',
      'assets/file-2.wav',
      'assets/file.png',
      'assets/file-2.png',
    ]);
    expect(typeOfPath('assets/file-2.wav').as).toBe('audio');
    expect(typeOfPath('assets/file-2.png').as).toBe('image');
  });

  it('keeps the plain part of a name, without the characters left at its ends', () => {
    expect(assetName('ピクチャ 1.png')).toBe('1.png');
    expect(assetName('Kick キック.wav')).toBe('Kick.wav');
    expect(assetName('wood grain.JPG')).toBe('wood grain.JPG');
    expect(assetName('.hidden')).toBe('hidden');
    expect(assetName('曲.ワブ')).toBe('file');
  });

  it('gives a path the work accepts for a name starting with + and for a long name', () => {
    const long =
      'Old pier field recording - harbour on a rainy Sunday morning with two microphones - take 3.wav';
    for (const name of ['+12dB kick.wav', long, '-  - take.wav', `${'a'.repeat(200)}.flac`]) {
      const path = freeAssetPath(name, () => false);
      expect(checkPath(path), path).toBeNull();
      expect(path.endsWith(name.slice(name.lastIndexOf('.'))), path).toBe(true);
      expect(path.length).toBeLessThanOrEqual('assets/'.length + 80);
    }
    expect(assetName('+12dB kick.wav')).toBe('12dB kick.wav');
    expect(assetName(long).endsWith('two microphones - take 3.wav')).toBe(true);
  });
});

/** A host storage in memory that counts the contents read from it. */
function hostStorage() {
  const contents = new Map<string, Uint8Array>();
  const records = new Map<string, string>();
  const reads: string[] = [];
  return {
    contents,
    records,
    reads,
    readContent: async (hash: string) => {
      reads.push(hash);
      return contents.get(hash) ?? null;
    },
    writeContent: async (hash: string, bytes: Uint8Array) => void contents.set(hash, bytes),
    listContents: async () => [...contents.keys()],
    removeContent: async (hash: string) => void contents.delete(hash),
    keys: async (prefix: string) => [...records.keys()].filter(k => k.startsWith(prefix)),
    read: async (key: string) => records.get(key) ?? null,
    write: async (key: string, value: string) => void records.set(key, value),
    remove: async (key: string) => void records.delete(key),
  };
}
const bytesOf = (text: string) => new TextEncoder().encode(text);

// A 2×2 red PNG and a single silent PCM sample.
const png = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAEUlEQVR42mP4z8DwH4QZYAwAR8oH+Rq28akAAAAASUVORK5CYII=',
  'base64',
);
const wav = Buffer.from(
  'UklGRiYAAABXQVZFZm10IBAAAAABAAEAQB8AAIA+AAACABAAZGF0YQIAAAAAAA==',
  'base64',
);

const asset = (name: string, hash: string, bytes: number) => ({
  id: `assets/${name}`,
  name,
  hash,
  bytes,
  mime: 'application/x-sample',
});

describe('asset preview URLs', () => {
  it('lets the panel ask again after a preview read never answered', async () => {
    const storage = hostStorage();
    const meta = asset('sound.wav', 'hash', 4);
    storage.readContent = () => new Promise(() => {});
    const store = new AssetStore(storage);
    vi.useFakeTimers();
    try {
      const failed = expect(store.url(meta)).rejects.toMatchObject({ name: 'TimeoutError' });
      store.use([]); // Undo can drop the entry while its preview is still on the way.
      await vi.advanceTimersByTimeAsync(60_000);
      await failed;
      store.use([meta.hash]);
      storage.readContent = async () => bytesOf('data');
      expect(await store.url(meta)).toMatch(/^blob:/);
    } finally {
      store.use([]);
      vi.useRealTimers();
    }
  });
  it('gives a static SVG an opaque origin and preserves its bytes', async () => {
    const store = new AssetStore();
    const svg = bytesOf('<svg xmlns="http://www.w3.org/2000/svg"><title>音</title></svg>');
    const hash = await store.put(svg);
    const url = (await store.url(asset('label.SVG', hash, svg.length)))!;
    expect(url).toMatch(/^data:image\/svg\+xml;base64,/);
    expect(new URL(url).origin).toBe('null');
    expect(new Uint8Array(await (await fetch(url)).arrayBuffer())).toEqual(svg);
  });

  it.each([
    ['dot.png', 'image/png', png],
    ['silence.wav', 'audio/wav', wav],
    ['sample.bin', 'application/octet-stream', png],
    ['notes.txt', 'application/octet-stream', bytesOf('sample notes')],
    ['score.mid', 'application/octet-stream', wav],
  ] as const)('serves %s with type %s', async (name, type, bytes) => {
    const store = new AssetStore(hostStorage());
    const hash = await store.put(bytes);
    const url = (await store.url(asset(name, hash, bytes.length)))!;
    expect(url).toMatch(/^blob:/);
    const response = await fetch(url);
    expect(response.headers.get('content-type')).toBe(type);
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(new Uint8Array(bytes));
    store.use([]);
  });
});

describe('the contents held in memory', () => {
  it('are those the open work names; the rest is read from the storage again when wanted', async () => {
    const host = hostStorage();
    const store = new AssetStore(host);
    const kept = await store.put(bytesOf('kick'));
    const removed = await store.put(bytesOf('old snare'));
    store.use([kept]);
    expect(await store.bytes(kept)).toEqual(bytesOf('kick'));
    expect(host.reads).toEqual([]);
    // Undo may bring the removed file back: its contents come from the storage, and stay out of memory.
    expect(await store.bytes(removed)).toEqual(bytesOf('old snare'));
    expect(await store.bytes(removed)).toEqual(bytesOf('old snare'));
    expect(host.reads).toEqual([removed, removed]);
  });

  it('let go of contents the work does not take up, such as a refused file, once the change has had its turn', async () => {
    const host = hostStorage();
    const store = new AssetStore(host);
    store.use([]);
    const refused = await store.put(bytesOf('too much'));
    expect(await store.bytes(refused)).toEqual(bytesOf('too much'));
    expect(host.reads).toEqual([]);
    await new Promise(resolve => setTimeout(resolve, 0));
    await store.bytes(refused);
    expect(host.reads).toEqual([refused]);
  });

  it('share URLs by content and preview type, and let go of every object URL for removed contents', async () => {
    const store = new AssetStore(hostStorage());
    const hash = await store.put(png);
    const meta = asset('dot.png', hash, png.length);
    store.use([hash]);
    const url = (await store.url(meta))!;
    expect(await store.url(asset('copy.PNG', hash, png.length))).toBe(url);
    const other = (await store.url(asset('copy.bin', hash, png.length)))!;
    expect(other).not.toBe(url);
    expect((await fetch(other)).headers.get('content-type')).toBe('application/octet-stream');
    store.use([]);
    await Promise.resolve();
    for (const released of [url, other]) {
      expect(store.shows(released)).toBe(false);
      await expect(fetch(released)).rejects.toThrow();
    }
    // Brought back, the contents get a URL again.
    store.use([hash]);
    expect(await store.url(meta)).toMatch(/^blob:/);
  });

  it('are all of them without a storage, where memory is the only place they are', async () => {
    const store = new AssetStore(null);
    const hash = await store.put(bytesOf('kick'));
    store.use([]);
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(await store.bytes(hash)).toEqual(bytesOf('kick'));
  });
});

describe('sweeping the storage at a start', () => {
  it('removes contents no record named at this start and the one before, and leaves named ones', async () => {
    const host = hostStorage();
    const store = new AssetStore(host);
    const named = await store.put(bytesOf('kick'));
    const built = await store.put(bytesOf('part.js'));
    const gone = await store.put(bytesOf('old snare'));
    host.records.set(
      'den-kit:editor:work',
      JSON.stringify({ files: { 'assets/k.wav': { hash: named } } }),
    );
    host.records.set(
      'den-kit:built-parts:w',
      JSON.stringify({ files: { 'a.js': { hash: built } } }),
    );
    // A first start only notes what no record names: another window may not have saved its record yet.
    expect(await sweepContents(host)).toEqual([]);
    expect([...host.contents.keys()]).toEqual([named, built, gone]);
    expect(host.records.get(UNNAMED_CONTENTS_KEY)).toContain(gone);
    expect(await sweepContents(host)).toEqual([gone]);
    expect([...host.contents.keys()]).toEqual([named, built]);
    expect(host.records.has(UNNAMED_CONTENTS_KEY)).toBe(false);
  });

  it('leaves contents named again since the last start, and those kept this session', async () => {
    const host = hostStorage();
    const store = new AssetStore(host);
    const saved = await store.put(bytesOf('kick'));
    const fresh = await store.put(bytesOf('snare'));
    expect(await sweepContents(host)).toEqual([]);
    // Another window saved a record that names it meanwhile.
    host.records.set('den-kit:editor:work', `{"hash":"${saved}"}`);
    expect(await sweepContents(host, hash => hash === fresh)).toEqual([]);
    expect([...host.contents.keys()]).toEqual([saved, fresh]);
  });

  it('leaves contents kept while it removes others, and counts a file as kept from the moment its hash is known', async () => {
    const host = hostStorage();
    const first = await new AssetStore(host).put(bytesOf('old snare'));
    const second = await new AssetStore(host).put(bytesOf('old kick'));
    expect(await sweepContents(host)).toEqual([]);
    // The next start: the first removal waits while the person adds the second file again.
    const store = new AssetStore(host);
    let release = () => {};
    const held = {
      ...host,
      removeContent: async (hash: string) => {
        if (hash === first) await new Promise<void>(resolve => (release = resolve));
        host.contents.delete(hash);
      },
    };
    const sweep = sweepContents(held, hash => store.keptThisSession(hash));
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(await store.put(bytesOf('old kick'))).toBe(second);
    release();
    expect(await sweep).toEqual([first]);
    expect([...host.contents.keys()]).toEqual([second]);
    // A file still on its way to the storage counts as kept already.
    const hat = await new AssetStore(null).put(bytesOf('new hat'));
    let written: (() => void) | null = null;
    const slow = new AssetStore({
      ...host,
      writeContent: async (hash, bytes) => {
        await new Promise<void>(resolve => (written = resolve));
        host.contents.set(hash, bytes);
      },
    });
    const putting = slow.put(bytesOf('new hat'));
    await vi.waitFor(() => expect(written).not.toBeNull());
    expect(slow.keptThisSession(hat)).toBe(true);
    written!();
    expect(await putting).toBe(hat);
  });

  it('removes nothing when the storage cannot list its contents or read a record', async () => {
    const host = hostStorage();
    const store = new AssetStore(host);
    await store.put(bytesOf('old snare'));
    await sweepContents(host);
    const unreadable = {
      ...host,
      read: async (key: string) => {
        if (key === 'den-kit:editor:work') throw new Error('EBUSY');
        return host.records.get(key) ?? null;
      },
    };
    host.records.set('den-kit:editor:work', 'unreadable');
    expect(await sweepContents(unreadable)).toEqual([]);
    const unlisted = {
      ...host,
      listContents: async () => {
        throw new Error('The kept files could not be listed.');
      },
    };
    expect(await sweepContents(unlisted)).toEqual([]);
    expect(host.contents.size).toBe(1);
  });
});
