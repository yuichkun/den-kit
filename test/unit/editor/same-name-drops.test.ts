// Files dropped one after another whose names give the same path (a name only in
// Japanese gives file.png, as does every other such name): a file dropped while
// the one before is still being kept gets a path of its own when it goes into the
// work, so neither file is lost, refused or shown in place of the other.
import { describe, expect, it } from 'vite-plus/test';
import { KitSession } from '../../../src/editor/session.ts';
import { assetsOf } from '../../../src/work/ui.ts';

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
const picture = (name: string, color: string) =>
  new File(
    [
      `<svg xmlns="http://www.w3.org/2000/svg" width="4" height="4"><rect width="4" height="4" fill="${color}"/></svg>`,
    ],
    name,
    { type: 'image/svg+xml' },
  );
/** A file with a WAV's first bytes and `length` more, so that files differ in contents and size. */
const wav = (name: string, length: number) =>
  new File([new TextEncoder().encode('RIFF\0\0\0\0WAVE'), new Uint8Array(length)], name, {
    type: 'audio/wav',
  });
/** Both drops choose the same free path. Finish the second read after the first drop has taken it. */
function readAfter(file: File, first: Promise<unknown>): File {
  const read = file.arrayBuffer.bind(file);
  file.arrayBuffer = async () => {
    await first;
    return read();
  };
  return file;
}
/** The text behind the URL the page shows a path with. */
async function shown(k: KitSession, path: string): Promise<string | null> {
  const url = k.assetUrls.value[path];
  return url ? (await fetch(url)).text() : null;
}
const warnings = (k: KitSession) => k.toasts.value.filter(t => t.kind !== 'info').map(t => t.text);

describe('files dropped one after another whose names give the same path', () => {
  it('a picture dropped while the one before is kept gets a path of its own and shows itself', async () => {
    const k = session();
    const photo = k.addAssetFile(picture('写真.svg', 'red'));
    const [red, blue] = await Promise.all([
      photo,
      k.addAssetFile(readAfter(picture('背景.svg', 'blue'), photo)),
    ]);
    expect([red?.id, blue?.id]).toEqual(['assets/file.svg', 'assets/file-2.svg']);
    expect(red?.hash).not.toBe(blue?.hash);
    expect(Object.keys(assetsOf(k.doc.value.files))).toEqual([
      'assets/file.svg',
      'assets/file-2.svg',
    ]);
    expect(await shown(k, red!.id)).toContain('red');
    expect(await shown(k, blue!.id)).toContain('blue');
    expect(warnings(k)).toEqual([]);
  });

  it('sounds dropped while the drop before is kept each get their Sampler and their own file', async () => {
    const k = session();
    const kick = k.addSamplers([wav('キック.wav', 300)], { x: 0, y: 0 });
    const [first, second] = await Promise.all([
      kick,
      k.addSamplers([readAfter(wav('スネア.wav', 200), kick), wav('ハット.wav', 100)], {
        x: 200,
        y: 0,
      }),
    ]);
    expect(first).toHaveLength(1);
    expect(second).toHaveLength(2);
    const files = assetsOf(k.doc.value.files);
    const sounds = Object.values(k.doc.value.nodes)
      .filter(n => n.type === 'den.samplePlayer')
      .map(n => [n.label, files[n.config.sound as string]?.bytes]);
    expect(sounds).toEqual([
      ['キック', 312],
      ['スネア', 212],
      ['ハット', 112],
    ]);
    expect(Object.keys(files).sort()).toEqual([
      'assets/file-2.wav',
      'assets/file-3.wav',
      'assets/file.wav',
    ]);
    expect(warnings(k)).toEqual([]);
  });
});
