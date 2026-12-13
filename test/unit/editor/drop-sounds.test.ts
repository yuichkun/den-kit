// Sound files dropped on the patch: each becomes an asset and a Sampler that plays
// it, labelled with the file's name; the whole drop is one undo step, and a file
// that is not a sound is left out with a reason.
import { describe, expect, it } from 'vite-plus/test';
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
/** A file with a WAV's first bytes (and one more byte, so that two files differ). */
const wav = (name: string, last = 0) =>
  new File([new TextEncoder().encode('RIFF\0\0\0\0WAVE'), new Uint8Array([last])], name, {
    type: 'audio/wav',
  });
const samplers = (k: KitSession) =>
  Object.values(k.doc.value.nodes).filter(n => n.type === 'den.samplePlayer');
const assets = (k: KitSession) =>
  Object.keys(k.doc.value.files).filter(path => path.startsWith('assets/'));

describe('sound files dropped on the patch', () => {
  it('undoing a starter while the last sound is being read cancels the entire drop', async () => {
    const k = session();
    k.restore('bass');
    k.loadStarter('percussion');
    const last = wav('snare.wav', 2);
    const read = last.arrayBuffer.bind(last);
    last.arrayBuffer = () => {
      k.undo();
      return read();
    };
    const created = await k.addSamplers([wav('kick.wav', 1), last], { x: 0, y: 0 });
    expect(k.doc.value.name).toBe('Bass');
    expect(created).toEqual([]);
    expect(assets(k)).toEqual([]);
    expect(samplers(k)).toEqual([]);
    expect(k.history.canRedo).toBe(true);
  });

  it('each becomes an asset and a Sampler that plays it, where it was dropped; one undo takes the drop back', async () => {
    const k = session();
    const steps = k.history.size;
    const created = await k.addSamplers([wav('kick.wav', 1), wav('snare.wav', 2)], {
      x: 120,
      y: 240,
    });
    expect(assets(k)).toEqual(['assets/kick.wav', 'assets/snare.wav']);
    expect(
      samplers(k).map(n => ({ id: n.id, label: n.label, config: n.config, pos: n.pos })),
    ).toEqual([
      {
        id: created[0],
        label: 'kick',
        config: { sound: 'assets/kick.wav', loop: false, releaseMs: 5 },
        pos: { x: 120, y: 240 },
      },
      {
        id: created[1],
        label: 'snare',
        config: { sound: 'assets/snare.wav', loop: false, releaseMs: 5 },
        pos: { x: 120, y: 384 },
      },
    ]);
    expect(k.history.size).toBe(steps + 1);
    k.undo();
    expect(samplers(k)).toEqual([]);
    expect(assets(k)).toEqual([]);
    k.redo();
    expect(samplers(k)).toHaveLength(2);
    expect(assets(k)).toHaveLength(2);
  });

  it('files of one name get paths of their own, and the label keeps the name as it was written', async () => {
    const k = session();
    await k.addSamplers([wav('hat.wav', 1), wav('hat.wav', 2), wav('キック.wav', 3)], {
      x: 0,
      y: 0,
    });
    expect(samplers(k).map(n => [n.label, n.config.sound])).toEqual([
      ['hat', 'assets/hat.wav'],
      ['hat', 'assets/hat-2.wav'],
      ['キック', 'assets/file.wav'],
    ]);
  });

  it('a file that is not a sound is left out with a reason, and the others still land', async () => {
    const k = session();
    const created = await k.addSamplers(
      [
        new File(['notes'], 'notes.txt', { type: 'text/plain' }),
        new File(['not a wav'], 'broken.wav', { type: 'audio/wav' }),
        wav('tone.wav'),
      ],
      { x: 0, y: 0 },
    );
    expect(created).toHaveLength(1);
    expect(assets(k)).toEqual(['assets/tone.wav']);
    expect(samplers(k).map(n => n.pos)).toEqual([{ x: 0, y: 0 }]);
    const said = k.toasts.value.map(t => t.text);
    expect(said).toHaveLength(2);
    expect(said[0]).toMatch(/"notes\.txt" is not a sound file/);
    expect(said[1]).toMatch(/broken\.wav/);
  });

  it('inside a part, the Samplers land in that part', async () => {
    const k = session();
    const made = k.commit([{ op: 'addNode', node: { type: 'den.oscillator' } }]);
    if (!made.ok) throw new Error(made.error.message);
    const part = k.commit([{ op: 'makePart', ids: made.created }]);
    if (!part.ok) throw new Error(part.error.message);
    expect(k.enterPart(part.created[0]!)).toBe(true);
    await k.addSamplers([wav('tone.wav')], { x: 0, y: 0 }, k.scope.value);
    expect(k.scope.value).toBeTruthy();
    expect(samplers(k).map(n => n.inside)).toEqual([k.scope.value]);
  });
});

describe('adding files to the work', () => {
  it('keeps the valid files together, without creating modules or overwriting names', async () => {
    const k = session();
    const sounds = await k.addAssetFiles([
      wav('hat.wav', 1),
      new File(['no audio'], 'broken.wav'),
      wav('hat.wav', 2),
      wav('other.wav', 1),
      new File(['FORM'], 'drum.aiff'),
    ]);
    expect(sounds.map(s => s.id)).toEqual([
      'assets/hat.wav',
      'assets/hat-2.wav',
      'assets/other.wav',
      'assets/drum.aiff',
    ]);
    expect(sounds[0].hash).not.toBe(sounds[1].hash);
    expect(sounds[0].hash).toBe(sounds[2].hash);
    expect(samplers(k)).toEqual([]);
    expect(k.toasts.value.map(t => t.text)).toEqual([
      expect.stringContaining('broken.wav'),
      expect.stringContaining('drum.aiff'),
    ]);
    expect(k.history.size).toBe(1);
    k.undo();
    expect(assets(k)).toEqual([]);
    k.redo();
    expect(assets(k)).toEqual(sounds.map(s => s.id));
    expect(samplers(k)).toEqual([]);
  });

  it('leaves the redo stack intact if someone undoes an ordinary edit during a read', async () => {
    const k = session();
    await k.addAssetFile(wav('first.wav'));
    const late = wav('late.wav');
    const read = late.arrayBuffer.bind(late);
    late.arrayBuffer = () => {
      k.undo();
      return read();
    };
    expect(await k.addAssetFiles([wav('second.wav'), late])).toEqual([]);
    expect(assets(k)).toEqual([]);
    expect(k.history.canRedo).toBe(true);
    k.redo();
    expect(assets(k)).toEqual(['assets/first.wav']);
  });

  it('keeps an intervening edit at the path and resolves the whole batch against it', async () => {
    const k = session();
    const late = wav('kick.wav', 3);
    const read = late.arrayBuffer.bind(late);
    late.arrayBuffer = async () => {
      await k.addAssetFile(wav('kick.wav', 1));
      return read();
    };
    await k.addAssetFiles([wav('kick.wav', 2), late]);
    expect(assets(k)).toEqual(['assets/kick.wav', 'assets/kick-2.wav', 'assets/kick-3.wav']);
    k.undo();
    expect(assets(k)).toEqual(['assets/kick.wav']);
  });

  it('adds no history for an empty or fully rejected selection', async () => {
    const k = session();
    expect(await k.addAssetFiles([])).toEqual([]);
    expect(await k.addAssetFiles([new File(['no audio'], 'broken.wav')])).toEqual([]);
    expect(k.history.size).toBe(0);
  });
});
