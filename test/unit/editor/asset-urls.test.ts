// The URLs the editor shows the work's pictures and fonts with: a path that holds
// other contents (the file removed and added again, that undone) shows those
// contents, and a font at that path is registered again under the path's families.
// A removed file's URL is let go of, and undo finds one again, as it does for a file whose
// contents are replaced and that undone before the new ones show.
// A file den-kit ships comes only from den-kit's own origin.
import { resolveObjectURL } from 'node:buffer';
import { afterEach, describe, expect, it, vi } from 'vite-plus/test';
import { KitSession } from '../../../src/editor/session.ts';
import { AssetStore } from '../../../src/work/asset-store.ts';
import { assetFontFamilies } from '../../../src/work/ui.ts';

afterEach(() => vi.unstubAllGlobals());

const session = () =>
  new KitSession({
    storage: null,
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
const picture = (color: string) =>
  new File(
    [
      `<svg xmlns="http://www.w3.org/2000/svg" width="4" height="4"><rect width="4" height="4" fill="${color}"/></svg>`,
    ],
    'logo.svg',
    { type: 'image/svg+xml' },
  );
const font = (last: number) =>
  new File([new Uint8Array([0x77, 0x4f, 0x46, 0x46, last])], 'title.woff', { type: 'font/woff' });
/** The bytes behind the URL the page shows a path with. */
async function shown(k: KitSession, path: string): Promise<Uint8Array | null> {
  const url = k.assetUrls.value[path];
  return url ? new Uint8Array(await (await fetch(url)).arrayBuffer()) : null;
}
const text = (bytes: Uint8Array | null) => (bytes ? new TextDecoder().decode(bytes) : null);

describe("the URLs of the work's pictures and fonts", () => {
  it("shows a file den-kit ships from den-kit's own origin, and nothing for another host", async () => {
    const fetched = vi.fn(async () => new Response(new Uint8Array([1])));
    vi.stubGlobal('fetch', fetched);
    const store = new AssetStore(null);
    const meta = (url: string) => ({
      id: 'assets/a.png',
      name: 'a.png',
      mime: 'image/png',
      bytes: 1,
      url,
    });
    expect(await store.url(meta('/showcase/wood.jpg'))).toBe('/showcase/wood.jpg');
    expect(await store.url(meta('//attacker.example/probe.png'))).toBeNull();
    expect(await store.read(meta('//attacker.example/probe.png'))).toBeNull();
    expect(fetched).not.toHaveBeenCalled();
  });

  it('a path that holds other contents shows them, and the earlier ones again on undo', async () => {
    const k = session();
    expect((await k.addAssetFile(picture('red')))?.id).toBe('assets/logo.svg');
    expect(text(await shown(k, 'assets/logo.svg'))).toContain('red');
    expect(k.commit([{ op: 'removeAsset', id: 'assets/logo.svg' }]).ok).toBe(true);
    expect((await k.addAssetFile(picture('blue')))?.id).toBe('assets/logo.svg');
    expect(text(await shown(k, 'assets/logo.svg'))).toContain('blue');
    k.undo();
    k.undo();
    await k.syncAssets();
    expect(text(await shown(k, 'assets/logo.svg'))).toContain('red');
  });

  it('a removed file leaves memory and lets go of its URL; undo shows it again, read from the storage', async () => {
    const contents = new Map<string, Uint8Array>();
    const reads: string[] = [];
    const k = new KitSession({
      storage: null,
      createWorker: () =>
        ({
          postMessage() {},
          terminate() {},
          onmessage: null,
          onerror: null,
          onmessageerror: null,
        }) as never,
      engine: { setParam() {}, setAssets() {}, unload() {}, running: false } as never,
      assets: new AssetStore({
        readContent: async hash => (reads.push(hash), contents.get(hash) ?? null),
        writeContent: async (hash, bytes) => void contents.set(hash, bytes),
      }),
    });
    k.restore('bass');
    const file = font(1);
    const meta = await k.addAssetFile(file);
    const path = meta!.id;
    const url = k.assetUrls.value[path]!;
    expect(resolveObjectURL(url)).toBeDefined();
    expect(k.commit([{ op: 'removeAsset', id: path }]).ok).toBe(true);
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(k.assetUrls.value[path]).toBeUndefined();
    expect(resolveObjectURL(url)).toBeUndefined();
    k.undo();
    await k.syncAssets();
    expect(await shown(k, path)).toEqual(new Uint8Array(await file.arrayBuffer()));
    expect(reads).toEqual([meta!.hash]);
  });

  it('a URL let go of while its contents were read is not shown once undo brings them back', async () => {
    const contents = new Map<string, Uint8Array>();
    /** Lets the read that is held go on; the next read is held while `holdNext` says so. */
    let release = () => {};
    let holdNext = false;
    const k = new KitSession({
      storage: null,
      createWorker: () =>
        ({
          postMessage() {},
          terminate() {},
          onmessage: null,
          onerror: null,
          onmessageerror: null,
        }) as never,
      engine: { setParam() {}, setAssets() {}, unload() {}, running: false } as never,
      assets: new AssetStore({
        readContent: async hash => {
          if (holdNext) {
            holdNext = false;
            await new Promise<void>(resolve => (release = resolve));
          }
          return contents.get(hash) ?? null;
        },
        writeContent: async (hash, bytes) => void contents.set(hash, bytes),
      }),
    });
    k.restore('bass');
    await k.addAssetFile(picture('red'));
    const remove = () =>
      expect(k.commit([{ op: 'removeAsset', id: 'assets/logo.svg' }]).ok).toBe(true);
    remove();
    await new Promise(resolve => setTimeout(resolve, 0));
    // Undo brings the file back, and its contents are read from the storage, slowly.
    holdNext = true;
    k.undo();
    const slow = k.syncAssets();
    // Removed again and brought back again while that read is on its way: this time they come at once.
    remove();
    k.undo();
    await k.syncAssets();
    expect(text(await shown(k, 'assets/logo.svg'))).toContain('red');
    // The slow read ends: what the page shows still shows the file.
    release();
    await slow;
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(text(await shown(k, 'assets/logo.svg'))).toContain('red');
  });

  it('a file whose contents are replaced, and that undone before the new ones show, shows its own contents again', async () => {
    const contents = new Map<string, Uint8Array>();
    const k = new KitSession({
      storage: null,
      createWorker: () =>
        ({
          postMessage() {},
          terminate() {},
          onmessage: null,
          onerror: null,
          onmessageerror: null,
        }) as never,
      engine: { setParam() {}, setAssets() {}, unload() {}, running: false } as never,
      assets: new AssetStore({
        readContent: async hash => contents.get(hash) ?? null,
        writeContent: async (hash, bytes) => void contents.set(hash, bytes),
      }),
    });
    k.restore('bass');
    await k.addAssetFile(picture('red'));
    const blue = new Uint8Array(await picture('blue').arrayBuffer());
    const hash = await k.assets.put(blue);
    expect(
      k.commit([
        {
          op: 'replaceAsset',
          id: 'assets/logo.svg',
          contents: { hash, bytes: blue.length, width: 4, height: 4 },
        },
      ]).ok,
    ).toBe(true);
    // Undone at once, while the new contents' URL is still being found.
    k.undo();
    await k.syncAssets();
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(text(await shown(k, 'assets/logo.svg'))).toContain('red');
  });

  it("a font at a path that holds other contents is registered again, once, under the path's families", async () => {
    const k = session();
    const fonts = new Set<object>();
    vi.stubGlobal('document', { fonts });
    vi.stubGlobal(
      'FontFace',
      class {
        family: string;
        source: string;
        constructor(family: string, source: string) {
          this.family = family;
          this.source = source;
        }
        async load() {
          return this;
        }
      },
    );
    await k.addAssetFile(font(1));
    expect(k.commit([{ op: 'removeAsset', id: 'assets/title.woff' }]).ok).toBe(true);
    await k.addAssetFile(font(2));
    const url = k.assetUrls.value['assets/title.woff']!;
    expect((await fetch(url)).headers.get('content-type')).toBe('font/woff');
    expect([...fonts]).toEqual(
      assetFontFamilies('assets/title.woff').map(family => ({ family, source: `url("${url}")` })),
    );
    expect(await shown(k, 'assets/title.woff')).toEqual(
      new Uint8Array([0x77, 0x4f, 0x46, 0x46, 2]),
    );
  });
});
