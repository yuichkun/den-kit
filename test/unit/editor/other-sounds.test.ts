// A sound file den-kit does not play (AIFF, CAF, WMA and the like) added to the work's
// files: it is kept, and the person is told that a Sampler cannot play it.
import { describe, expect, it, vi } from 'vite-plus/test';
import { KitSession } from '../../../src/editor/session.ts';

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
/** A file with an AIFF's first bytes. */
const aiff = (name: string, type = 'audio/aiff') =>
  new File([new TextEncoder().encode('FORM\0\0\0\0AIFF')], name, { type });
const said = (k: KitSession) => k.toasts.value.map(t => [t.kind, t.text]);

describe('a sound file den-kit does not play', () => {
  it.each([
    ['kick.aif', 'audio/aiff'],
    ['kick.aif', ''],
    ['kick.AIFF', ''],
    ['kick.aifc', ''],
    ['kick.caf', ''],
    ['kick.wma', ''],
    ['kick.opus', ''],
    ['take.bin', 'audio/x-something'],
    ['take', 'audio/x-something'],
  ])('keeps %s (%j) and explains once why it cannot play', async (name, type) => {
    const k = session();
    const steps = k.history.size;
    const meta = await k.addAssetFile(aiff(name, type));
    expect(meta?.id).toBe(`assets/${name}`);
    expect(k.doc.value.files).toHaveProperty(['assets/' + name]);
    expect(k.history.size).toBe(steps + 1);
    expect(said(k)).toEqual([
      [
        'warn',
        `"${name}" was added to the work's files. A Sampler can't play it (WAV, MP3, OGG, FLAC, M4A only).`,
      ],
    ]);
  });

  it('is said on the patch too, where it is left out', async () => {
    const k = session();
    expect(await k.addSamplers([aiff('snare.aiff')], { x: 0, y: 0 })).toEqual([]);
    expect(k.doc.value.files).not.toHaveProperty(['assets/snare.aiff']);
    expect(said(k)).toEqual([
      ['warn', '"snare.aiff" is not a sound file den-kit reads (WAV, MP3, OGG, FLAC, M4A).'],
    ]);
  });

  it('a file den-kit plays, or one that is not sound, is added without the notice', async () => {
    const k = session();
    const files = [
      new File(['RIFF\0\0\0\0WAVE'], 'kick.wav', { type: 'audio/wav' }),
      new File(
        [
          Buffer.from(
            'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=',
            'base64',
          ),
        ],
        'photo.png',
        { type: 'image/png' },
      ),
      new File(['MThd'], 'song.mid', { type: 'audio/midi' }),
      new File(['MThd'], 'sequence', { type: 'audio/midi' }),
      new File([new Uint8Array([1, 2, 3])], 'table.bin'),
    ];
    vi.stubGlobal('createImageBitmap', async () => ({ width: 1, height: 1, close() {} }));
    try {
      for (const file of files) {
        expect((await k.addAssetFile(file))?.id).toBe(`assets/${file.name}`);
      }
      expect(said(k)).toEqual([]);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
