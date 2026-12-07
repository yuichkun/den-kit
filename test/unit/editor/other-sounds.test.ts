// A sound file den-kit does not play (AIFF, CAF, WMA and the like) added to the work's
// files: it is kept, and the person is told that a Sampler cannot play it.
import { describe, expect, it } from 'vite-plus/test';
import { KitSession } from '../../../src/editor/session.ts';
import { isOtherSound } from '../../../src/work/files.ts';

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
  it('is told apart by its name, or by the type it arrives with when the name says nothing', () => {
    for (const name of ['kick.aif', 'Kick.AIFF', 'assets/loop.caf', 'voice.wma', 'pad.opus'])
      expect(isOtherSound(name), name).toBe(true);
    expect(isOtherSound('take.xyz', 'audio/x-something')).toBe(true);
    expect(isOtherSound('take', 'audio/x-something')).toBe(true);
    for (const name of ['kick.wav', 'kick.mp3', 'kick.ogg', 'kick.flac', 'kick.m4a'])
      expect(isOtherSound(name, 'audio/aiff'), name).toBe(false);
    // Files that are not sound to play, whatever type they arrive with.
    for (const name of ['song.mid', 'notes.txt', 'data.json', 'photo.png', 'table.bin'])
      expect(isOtherSound(name, 'audio/midi'), name).toBe(false);
    expect(isOtherSound('table.dat', 'application/octet-stream')).toBe(false);
    expect(isOtherSound('table.dat')).toBe(false);
  });

  it('added to the files, is kept, and the person is told a Sampler cannot play it', async () => {
    const k = session();
    const steps = k.history.size;
    const meta = await k.addAssetFile(aiff('kick.aif'));
    expect(meta).toMatchObject({ id: 'assets/kick.aif', mime: 'application/octet-stream' });
    expect(Object.keys(k.doc.value.files)).toContain('assets/kick.aif');
    expect(k.history.size).toBe(steps + 1);
    expect(said(k)).toEqual([
      [
        'warn',
        '"kick.aif" was added to the work\'s files, but it is not a sound file den-kit reads (WAV, MP3, OGG, FLAC, M4A): a Sampler cannot play it.',
      ],
    ]);
  });

  it('is said on the patch too, where it is left out', async () => {
    const k = session();
    expect(await k.addSamplers([aiff('snare.aiff')], { x: 0, y: 0 })).toEqual([]);
    expect(said(k)).toEqual([
      ['warn', '"snare.aiff" is not a sound file den-kit reads (WAV, MP3, OGG, FLAC, M4A).'],
    ]);
  });

  it('a file den-kit plays, or one that is not sound, is added without the notice', async () => {
    const k = session();
    await k.addAssetFile(
      new File([new TextEncoder().encode('RIFF\0\0\0\0WAVE')], 'kick.wav', { type: 'audio/wav' }),
    );
    await k.addAssetFile(new File([new Uint8Array([1, 2, 3])], 'table.bin'));
    expect(Object.keys(k.doc.value.files)).toEqual(
      expect.arrayContaining(['assets/kick.wav', 'assets/table.bin']),
    );
    expect(said(k)).toEqual([]);
  });
});
