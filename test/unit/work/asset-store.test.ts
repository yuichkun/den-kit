// The path a dropped file gets in the work: plain characters the work's paths take, its
// extension kept, so den-kit still knows what the file is. The URL the page shows an asset
// with is typed by that name, whatever type the work gives, and an SVG's is never a blob:
// URL of den-kit's own origin.
import { describe, expect, it } from 'vite-plus/test';
import { AssetStore, assetName, freeAssetPath } from '../../../src/work/asset-store.ts';
import { checkPath, typeOfPath } from '../../../src/work/files.ts';
import type { AssetMeta } from '../../../src/work/ui.ts';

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

const SVG = new TextEncoder().encode(
  '<svg xmlns="http://www.w3.org/2000/svg" width="4" height="4"><rect width="4" height="4"/></svg>',
);
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]);
/** An asset at `path` with these contents, of the type a work file gives it. */
async function asset(
  store: AssetStore,
  path: string,
  bytes: Uint8Array,
  mime: string,
): Promise<AssetMeta> {
  const hash = await store.put(bytes);
  return { id: path, name: path.split('/').at(-1)!, mime, bytes: bytes.length, hash };
}
/** What a URL serves: its type and its bytes. */
async function served(url: string | null): Promise<{ type: string | null; bytes: Uint8Array }> {
  const r = await fetch(url!);
  return { type: r.headers.get('content-type'), bytes: new Uint8Array(await r.arrayBuffer()) };
}

describe('the URL the page shows an asset with', () => {
  it("shows an SVG from a data: URL, never a blob: URL of den-kit's origin", async () => {
    const store = new AssetStore(null);
    const url = await store.url(await store.keep('assets/logo.svg', SVG));
    expect(url).toMatch(/^data:image\/svg\+xml;base64,/);
    expect(await served(url)).toEqual({ type: 'image/svg+xml', bytes: SVG });
  });

  it('serves a file den-kit does not show itself as plain bytes, whatever type the work gives', async () => {
    const store = new AssetStore(null);
    const page = new TextEncoder().encode('<!doctype html><title>data</title>');
    const url = await store.url(await asset(store, 'assets/data.bin', page, 'text/html'));
    expect(url).toMatch(/^blob:/);
    expect(await served(url)).toEqual({ type: 'application/octet-stream', bytes: page });
  });

  it("serves a picture as what its path's name says, whatever type the work gives", async () => {
    for (const mime of ['image/png', 'image/svg+xml']) {
      const store = new AssetStore(null);
      const url = await store.url(await asset(store, 'assets/dot.png', PNG, mime));
      expect(url, mime).toMatch(/^blob:/);
      expect(await served(url), mime).toEqual({ type: 'image/png', bytes: PNG });
    }
  });

  it("gives the same contents at paths of other types URLs of each path's own type", async () => {
    const store = new AssetStore(null);
    const bin = await store.url(await asset(store, 'assets/shape.bin', SVG, 'image/svg+xml'));
    const svg = await store.url(await asset(store, 'assets/shape.svg', SVG, 'image/svg+xml'));
    const png = await store.url(await asset(store, 'assets/shape.png', SVG, 'image/svg+xml'));
    expect((await served(bin)).type).toBe('application/octet-stream');
    expect(svg).toMatch(/^data:image\/svg\+xml;base64,/);
    expect((await served(png)).type).toBe('image/png');
    // One URL per contents and type.
    expect(await store.url(await asset(store, 'assets/copy.bin', SVG, 'text/html'))).toBe(bin);
  });
});
