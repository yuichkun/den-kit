// Audio assets in the sound, without audio: a codebox names the assets it reads
// by their paths written out, a sampler's sound must be an audio asset of the
// work and follows it when it is renamed, the samples a slot gets are mixed,
// picked and cut as the slot says, and newer assets are never overwritten by
// older ones still being read.
import { describe, expect, it, vi } from 'vite-plus/test';
import { catalog } from '../../../src/sound/blocks/index.ts';
import {
  ASSET_CHUNK_FRAMES,
  MAX_ASSET_FRAMES,
  MIN_ASSET_FRAMES,
  assetCapacity,
  audioChunks,
  decodedAsset,
  slotSamples,
  type AssetLoad,
} from '../../../src/sound/assets.ts';
import { AudioEngine } from '../../../src/sound/audio-engine.ts';
import { generate } from '../../../src/sound/codegen.ts';
import { inlineCodebox } from '../../../src/sound/codebox.ts';
import { sha256 } from '../../../src/work/files.ts';
import { assetReads, moveAssetReads } from '../../../src/work/codebox-assets.ts';
import { OpError } from '../../../src/work/op-error.ts';
import { applyIntents, type Intent } from '../../../src/work/ops.ts';
import type { PatchDocument } from '../../../src/work/schema.ts';
import { emptyDocument } from '../../../src/work/schema.ts';
import { validate } from '../../../src/work/validate.ts';

describe('a codebox reads assets through @den-kit/assets', () => {
  it('takes the asset API from the processor and names the assets it reads', () => {
    const code = [
      "import { defineSubgraph } from '@unworklet/core';",
      "import { audio, bytes as raw, type AssetAudio } from '@den-kit/assets';",
      'export default defineSubgraph(() => {',
      '  const kick = audio(\'assets/kick.wav\'), snare = audio("assets/snare.wav");',
      "  const table = raw( 'assets/table.bin' );",
      '  return { tick: () => ({ out: kick.read(0, table.length()) }) };',
      '});',
    ].join('\n');
    const r = inlineCodebox('box1', code);
    expect(r.issues).toEqual([]);
    expect(r.lines[0]).toBe(
      'const { defineSubgraph } = boxCore; const { audio, bytes: raw } = assets;',
    );
    expect(r.assets).toEqual({
      audio: ['assets/kick.wav', 'assets/snare.wav'],
      bytes: ['assets/table.bin'],
    });
  });

  it('refuses a path that is not written out, and names the API has not', () => {
    const r = inlineCodebox(
      'box1',
      [
        "import { audio } from '@den-kit/assets';",
        "const name = 'assets/kick.wav';",
        'export default audio(name);',
      ].join('\n'),
    );
    expect(r.issues).toEqual([
      expect.objectContaining({
        code: 'codebox-asset',
        line: 3,
        message: expect.stringMatching(/written out/),
      }),
    ]);
    expect(
      inlineCodebox('box1', "import { video } from '@den-kit/assets';\nexport default 1;")
        .issues[0],
    ).toMatchObject({ code: 'codebox-import', message: expect.stringMatching(/audio and bytes/) });
    expect(
      inlineCodebox('box1', "import { x } from 'lodash';\nexport default 1;").issues[0]!.message,
    ).toMatch(/@unworklet\/core and @den-kit\/assets/);
  });
});

describe("a codebox's assets", () => {
  it('follow an asset that is renamed, and keep it from being removed', async () => {
    const bytes = new TextEncoder().encode('kick');
    const code = [
      "import { defineSubgraph } from '@unworklet/core';",
      "import { audio as clip } from '@den-kit/assets';",
      'export default defineSubgraph(() => {',
      '  const kick = clip(\'assets/kick.wav\'), spare = clip("assets/kick.wav.bak");',
      '  // assets/kick.wav, named in a comment, stays as it is',
      '  return { tick: () => ({ out: kick.read(0, spare.length()) }) };',
      '});',
    ].join('\n');
    const doc = applyIntents(
      emptyDocument('t', 't'),
      [
        {
          op: 'addAsset',
          asset: {
            id: 'assets/kick.wav',
            name: 'kick.wav',
            mime: 'audio/wav',
            bytes: bytes.length,
            hash: await sha256(bytes),
          },
        },
        { op: 'addNode', node: { id: 'box1', type: 'kit.codebox' } },
        { op: 'setCode', node: 'box1', code },
      ],
      catalog,
    ).doc;
    const renamed = applyIntents(
      doc,
      [{ op: 'updateAsset', id: 'assets/kick.wav', set: { name: 'boom.wav' } }],
      catalog,
    ).doc;
    const moved = renamed.nodes.box1!.code!;
    expect(inlineCodebox('box1', moved).assets.audio).toEqual([
      'assets/boom.wav',
      'assets/kick.wav.bak',
    ]);
    expect(moved).toContain('// assets/kick.wav, named in a comment');
    const removed = attempt(renamed, [{ op: 'removeAsset', id: 'assets/boom.wav' }]);
    expect(removed.ok).toBe(false);
    if (!removed.ok) expect(removed.error.message).toMatch(/box1's code/);
  });

  it('protects and moves only calls, leaving examples in strings and comments alone', () => {
    const code = [
      "import { audio as clip } from '@den-kit/assets';",
      "// clip('assets/ignored.wav')",
      "/* clip('assets/kick.wav') */",
      'const example = "clip(\'assets/kick.wav\')";',
      "export default clip('assets/kick.wav');",
    ].join('\n');
    expect(assetReads(code)).toEqual(new Set(['assets/kick.wav']));
    const moved = moveAssetReads(code, 'assets/kick.wav', 'assets/new.wav');
    expect(moved).toBe(
      code.replace("default clip('assets/kick.wav')", "default clip('assets/new.wav')"),
    );
    expect(inlineCodebox('box', moved).assets.audio).toEqual(['assets/new.wav']);
  });

  it('that are not in the work are a warning on the codebox, with its line and the name the work has', async () => {
    const bytes = new TextEncoder().encode('kick');
    const reads = (...paths: string[]) =>
      [
        "import { defineSubgraph } from '@unworklet/core';",
        "import { audio, bytes } from '@den-kit/assets';",
        'export default defineSubgraph(() => {',
        ...paths.map(
          (p, i) => `  const a${i} = ${p.endsWith('.bin') ? 'bytes' : 'audio'}('${p}');`,
        ),
        '  return { tick: () => ({ out: 0 }) };',
        '});',
      ].join('\n');
    const doc = applyIntents(
      emptyDocument('t', 't'),
      [
        {
          op: 'addAsset',
          asset: {
            id: 'assets/Kick.wav',
            name: 'Kick.wav',
            mime: 'audio/wav',
            bytes: bytes.length,
            hash: await sha256(bytes),
          },
        },
        { op: 'addNode', node: { id: 'box1', type: 'kit.codebox' } },
        {
          op: 'setCode',
          node: 'box1',
          code: reads('assets/Kick.wav', 'assets/kick.wav', 'Kick.wav', 'assets/table.bin'),
        },
      ],
      catalog,
    ).doc;
    const missing = validate(doc, catalog).issues.filter(i => i.code === 'missing-asset');
    expect(missing).toEqual([
      {
        severity: 'warning',
        code: 'missing-asset',
        node: 'box1',
        line: 5,
        message:
          'box1 reads "assets/kick.wav", which is not in the work, so it reads nothing. Did you mean "assets/Kick.wav"?',
      },
      expect.objectContaining({
        line: 6,
        message: expect.stringMatching(
          /^box1 reads "Kick\.wav".*Did you mean "assets\/Kick\.wav"\?$/,
        ),
      }),
      expect.objectContaining({
        line: 7,
        message: 'box1 reads "assets/table.bin", which is not in the work, so it reads nothing.',
      }),
    ]);

    // Inside a part, and copied (×N): once, on the module the patch shows, with the path inside.
    const part = applyIntents(
      doc,
      [
        { op: 'setCode', node: 'box1', code: reads('assets/kick.wav') },
        { op: 'makePart', ids: ['box1'], name: 'Reader', node: 'reader1' },
        { op: 'setCount', node: 'reader1', count: 3 },
      ],
      catalog,
    ).doc;
    const inPart = validate(part, catalog).issues.filter(i => i.code === 'missing-asset');
    expect(inPart).toEqual([
      expect.objectContaining({
        node: 'reader1',
        line: 4,
        message: expect.stringMatching(/"assets\/kick\.wav".*Did you mean "assets\/Kick\.wav"\?/),
      }),
    ]);
    expect(inPart[0]!.path?.at(-1)).toBe('box1');
  });
});

/** applyIntents, with a refusal as a value. */
function attempt(doc: PatchDocument, intents: Intent[]) {
  try {
    return { ok: true as const, doc: applyIntents(doc, intents, catalog).doc };
  } catch (error) {
    if (error instanceof OpError) return { ok: false as const, error };
    throw error;
  }
}

describe("a sampler's sound", () => {
  async function work(extra: Intent[] = []) {
    const add = async (id: string, mime: string): Promise<Intent> => {
      const bytes = new TextEncoder().encode(id);
      return {
        op: 'addAsset',
        asset: { id, name: id.slice(7), mime, bytes: bytes.length, hash: await sha256(bytes) },
      };
    };
    return applyIntents(
      emptyDocument('t', 't'),
      [
        await add('assets/kick.wav', 'audio/wav'),
        await add('assets/logo.png', 'image/png'),
        { op: 'addNode', node: { id: 'sampler1', type: 'den.samplePlayer' } },
        ...extra,
      ],
      catalog,
    );
  }
  const set = (value: unknown): Intent =>
    ({ op: 'setConfig', node: 'sampler1', key: 'sound', value }) as Intent;

  it('refuses a rename that would take a codebox over the source limit without moving the sampler', async () => {
    const code =
      "import { audio } from '@den-kit/assets';\nexport default audio('assets/kick.wav');".padEnd(
        64_000,
      );
    const { doc } = await work([
      set('assets/kick.wav'),
      { op: 'addNode', node: { id: 'box1', type: 'kit.codebox', code } },
    ]);
    const result = attempt(doc, [
      { op: 'updateAsset', id: 'assets/kick.wav', set: { name: 'long kick' } },
    ]);
    expect(result).toMatchObject({ ok: false, error: { code: 'too-large' } });
    expect(doc.files['assets/kick.wav']).toBeDefined();
    expect(doc.nodes.sampler1!.config.sound).toBe('assets/kick.wav');
    expect(doc.nodes.box1!.code).toBe(code);
  });

  it('has a resident that holds its sound: only a sound longer than it holds changes the code', async () => {
    const { doc } = await work([
      set('assets/kick.wav'),
      { op: 'addNode', node: { id: 'out1', type: 'kit.out' } },
      {
        op: 'connect',
        from: { node: 'sampler1', port: 'out' },
        to: { node: 'out1', port: 'left' },
      },
    ] as Intent[]);
    const sized = (frames?: number) =>
      generate(doc, catalog, { assetFrames: (_, path) => (path ? frames : undefined) });
    const short = sized(1000);
    expect(short.assets.map(a => [a.kind, a.capacity])).toEqual([
      ['left', MIN_ASSET_FRAMES],
      ['right', MIN_ASSET_FRAMES],
    ]);
    expect(short.source).toContain(`capacity: ${MIN_ASSET_FRAMES},`);
    // Unknown, or no longer than the least a resident holds: the same code.
    expect(sized(undefined).hash).toBe(short.hash);
    expect(sized(MIN_ASSET_FRAMES).hash).toBe(short.hash);
    const long = sized(8 * 48000);
    expect(long.hash).not.toBe(short.hash);
    expect(long.assets[0]!.capacity).toBe(assetCapacity(8 * 48000));
    expect(long.source).toContain(`capacity: ${assetCapacity(8 * 48000)},`);
    // A sound goes in chunks, and the processor says how many arrived.
    expect(long.source).toContain('.write(data, i32(offset))');
    expect(long.source).toContain("name: 'kitAssetAck'");
  });

  it('is an audio asset of the work, or nothing', async () => {
    const { doc } = await work();
    expect(
      applyIntents(doc, [set('assets/kick.wav')], catalog).doc.nodes.sampler1!.config.sound,
    ).toBe('assets/kick.wav');
    expect(attempt(doc, [set('')]).ok).toBe(true);
    for (const [value, reason] of [
      ['assets/none.wav', /No asset/],
      ['assets/logo.png', /takes an audio file/],
      ['kick.wav', /path of an asset/],
      [3, /path of an asset/],
    ] as const) {
      const r = attempt(doc, [set(value)]);
      expect(r.ok, String(value)).toBe(false);
      if (!r.ok) expect(r.error.message).toMatch(reason);
    }
  });

  it('follows the asset when it is renamed, and keeps it from being removed', async () => {
    const { doc } = await work([set('assets/kick.wav')]);
    const renamed = applyIntents(
      doc,
      [{ op: 'updateAsset', id: 'assets/kick.wav', set: { name: 'boom.wav' } }],
      catalog,
    );
    expect(renamed.doc.nodes.sampler1!.config.sound).toBe('assets/boom.wav');
    const removed = attempt(doc, [{ op: 'removeAsset', id: 'assets/kick.wav' }]);
    expect(removed.ok).toBe(false);
    if (!removed.ok) expect(removed.error.message).toMatch(/sampler1's sound/);
  });

  it('stays a sound when renamed: the extension is kept, and a name of another kind is refused', async () => {
    const { doc } = await work([set('assets/kick.wav')]);
    const rename = (id: string, name: string) =>
      attempt(doc, [{ op: 'updateAsset', id, set: { name } }]);
    const kept = rename('assets/kick.wav', 'boom');
    expect(kept.ok && Object.keys(kept.doc.files).filter(p => p.startsWith('assets/'))).toEqual([
      'assets/logo.png',
      'assets/boom.wav',
    ]);
    expect(kept.ok && kept.doc.nodes.sampler1!.config.sound).toBe('assets/boom.wav');
    // A name that is not an extension stays part of the name.
    const dotted = rename('assets/kick.wav', 'kick v1.2');
    expect(dotted.ok && dotted.doc.files['assets/kick v1.2.wav']).toBeTruthy();
    for (const [id, name] of [
      ['assets/kick.wav', 'kick.png'],
      ['assets/logo.png', 'logo.wav'],
    ] as const) {
      const r = rename(id, name);
      expect(r.ok, name).toBe(false);
      if (!r.ok) expect(r.error.message).toMatch(new RegExp(`"${name}" names`));
    }
    expect(rename('assets/kick.wav', ' ').ok).toBe(false);
  });

  it('pointing at a file that is gone is a warning: it plays nothing', async () => {
    const { doc } = await work([set('assets/kick.wav')]);
    const gone = { ...doc, files: { ...doc.files } };
    delete gone.files['assets/kick.wav'];
    expect(validate(gone, catalog).issues).toContainEqual(
      expect.objectContaining({ severity: 'warning', code: 'missing-asset', node: 'sampler1' }),
    );
  });
});

describe('the assets the running sound gets', () => {
  it('older loads still being read do not overwrite the newer ones in any slot', async () => {
    const engine = new AudioEngine();
    const emitted: Record<string, number[]> = { a: [], b: [] };
    const emit = (slot: string) => (p: unknown) =>
      emitted[slot]!.push((p as { data: Uint8Array }).data[0]!);
    // A processor that is about to play, with its two slots.
    Object.assign(engine as unknown as Record<string, unknown>, {
      incoming: { events: { a: { emit: emit('a') }, b: { emit: emit('b') } } },
      incomingSent: new Map(),
    });
    let release: () => void = () => undefined;
    const slow = new Promise<void>(r => (release = r));
    const load = (event: string, key: string, byte: number, wait?: Promise<void>): AssetLoad => ({
      event,
      kind: 'bytes',
      key,
      read: async () => {
        await wait;
        return new Uint8Array([byte]);
      },
    });
    engine.setAssets([load('a', 'old-a', 1, slow), load('b', 'old-b', 2)]);
    engine.setAssets([load('a', 'new-a', 3), load('b', 'new-b', 4)]);
    for (let i = 0; i < 5; i++) await new Promise(r => setTimeout(r, 0));
    release();
    for (let i = 0; i < 5; i++) await new Promise(r => setTimeout(r, 0));
    expect(emitted).toEqual({ a: [3], b: [4] });
  });
  it("newer loads that keep a slot's contents let the send already under way finish it", async () => {
    const engine = new AudioEngine();
    const emitted: number[] = [];
    Object.assign(engine as unknown as Record<string, unknown>, {
      incoming: {
        events: { a: { emit: (p: unknown) => emitted.push((p as { data: Uint8Array }).data[0]!) } },
      },
      incomingSent: new Map(),
    });
    let release: () => void = () => undefined;
    const slow = new Promise<void>(r => (release = r));
    const load = (wait?: Promise<void>): AssetLoad => ({
      event: 'a',
      kind: 'bytes',
      key: 'same',
      read: async () => {
        await wait;
        return new Uint8Array([7]);
      },
    });
    engine.setAssets([load(slow)]);
    // The same contents again, as a new list of loads (any edit sends one).
    engine.setAssets([load()]);
    for (let i = 0; i < 5; i++) await new Promise(r => setTimeout(r, 0));
    release();
    for (let i = 0; i < 5; i++) await new Promise(r => setTimeout(r, 0));
    expect(emitted).toEqual([7]);
  });
  it("a sound's two channels go chunk for chunk, no more on their way than the processor's rings hold", async () => {
    const frames = ASSET_CHUNK_FRAMES * 6;
    const decoder = globalThis as { OfflineAudioContext?: unknown };
    const before = decoder.OfflineAudioContext;
    decoder.OfflineAudioContext = class {
      decodeAudioData() {
        return Promise.resolve({
          numberOfChannels: 2,
          length: frames,
          getChannelData: (c: number) => new Float32Array(frames).fill(c ? -0.5 : 0.5),
        });
      }
    };
    try {
      const engine = new AudioEngine();
      const sent: Array<[string, number]> = [];
      let ack: (p: { chunks: number }) => void = () => undefined;
      const emit = (slot: string) => (p: unknown) =>
        sent.push([slot, (p as { offset: number }).offset]);
      Object.assign(engine as unknown as Record<string, unknown>, {
        ctx: { sampleRate: 48000 },
        incoming: {
          events: {
            l: { emit: emit('l') },
            r: { emit: emit('r') },
            kitAssetAck: { on: (handler: typeof ack) => ((ack = handler), () => undefined) },
          },
        },
        incomingSent: new Map(),
      });
      const load = (event: string, kind: 'left' | 'right'): AssetLoad => ({
        event,
        kind,
        key: 'long',
        read: async () => new Uint8Array([1]),
        capacity: assetCapacity(frames),
      });
      engine.setAssets([load('l', 'left'), load('r', 'right')]);
      for (let i = 0; i < 10; i++) await new Promise(r => setTimeout(r, 0));
      // Both first chunks first, side by side, and no more than eight before the processor says any arrived.
      expect(sent.slice(0, 2)).toEqual([
        ['l', 0],
        ['r', 0],
      ]);
      expect(sent.length).toBe(8);
      ack({ chunks: 8 });
      for (let i = 0; i < 10; i++) await new Promise(r => setTimeout(r, 0));
      expect(sent.length).toBe(12);
      expect(sent.map(([, offset]) => offset)).toEqual(
        [0, 1, 2, 3, 4, 5].flatMap(k => [k * ASSET_CHUNK_FRAMES, k * ASSET_CHUNK_FRAMES]),
      );
    } finally {
      decoder.OfflineAudioContext = before;
    }
  });
});

describe('the samples a slot gets', () => {
  const decoded = (...channels: number[][]) => ({
    numberOfChannels: channels.length,
    length: channels[0]!.length,
    getChannelData: (c: number) => Float32Array.from(channels[c]!),
  });
  it('left and right pick one channel; a mono file gives both the same', () => {
    const stereo = decoded([1, 0.5], [0, -0.5]);
    expect([...slotSamples(stereo, 'left')]).toEqual([1, 0.5]);
    expect([...slotSamples(stereo, 'right')]).toEqual([0, -0.5]);
    const mono = decoded([0.25, 0.75]);
    expect([...slotSamples(mono, 'right')]).toEqual([...slotSamples(mono, 'left')]);
  });
  it('cuts to what the resident holds and turns broken samples into silence', () => {
    const long = decoded(
      Array.from({ length: MIN_ASSET_FRAMES + 10 }, (_, i) => (i === 3 ? NaN : 0.1)),
    );
    const out = slotSamples(long, 'left', MIN_ASSET_FRAMES);
    expect(out.length).toBe(MIN_ASSET_FRAMES);
    expect(out[3]).toBe(0);
    expect(out[4]).toBeCloseTo(0.1, 6);
  });
  it('go in chunks, in order, the first at 0; no sound is one empty chunk at 0', () => {
    const sound = decoded(Array.from({ length: ASSET_CHUNK_FRAMES * 2 + 5 }, (_, i) => i));
    const chunks = audioChunks(sound, 'left', assetCapacity(sound.length));
    expect(chunks.map(c => [c.offset, c.data.length])).toEqual([
      [0, ASSET_CHUNK_FRAMES],
      [ASSET_CHUNK_FRAMES, ASSET_CHUNK_FRAMES],
      [ASSET_CHUNK_FRAMES * 2, 5],
    ]);
    expect(chunks[1]!.data[0]).toBe(ASSET_CHUNK_FRAMES);
    // No further than the resident holds.
    expect(audioChunks(sound, 'left', ASSET_CHUNK_FRAMES).map(c => c.offset)).toEqual([0]);
    expect(audioChunks(null, 'left', MIN_ASSET_FRAMES).map(c => [c.offset, c.data.length])).toEqual(
      [[0, 0]],
    );
  });
});

describe('decoding an asset', () => {
  it('does not let a stalled read keep the next attempt waiting', async () => {
    vi.useFakeTimers();
    try {
      const pending = decodedAsset('stalled', () => new Promise(() => {}), 48000);
      await vi.advanceTimersByTimeAsync(90_000);
      expect(await pending).toBeUndefined();
      const retry = vi.fn(async () => null);
      await decodedAsset('stalled', retry, 48000);
      expect(retry).toHaveBeenCalledOnce();
    } finally {
      vi.useRealTimers();
    }
  });
  it('does not keep a read that found no contents: contents that arrive later are decoded', async () => {
    const decoder = globalThis as { OfflineAudioContext?: unknown };
    const before = decoder.OfflineAudioContext;
    decoder.OfflineAudioContext = class {
      decodeAudioData() {
        return Promise.resolve({
          numberOfChannels: 1,
          length: 10,
          getChannelData: () => new Float32Array(10),
        });
      }
    };
    try {
      let reads = 0;
      let here: Uint8Array | null = null;
      const read = async () => {
        reads++;
        return here;
      };
      expect(await decodedAsset('restored', read, 48000)).toBeUndefined();
      here = new Uint8Array([1]);
      expect((await decodedAsset('restored', read, 48000))?.length).toBe(10);
      expect(reads).toBe(2);
      // Decoded once, it is kept.
      await decodedAsset('restored', read, 48000);
      expect(reads).toBe(2);
    } finally {
      decoder.OfflineAudioContext = before;
    }
  });
});

describe("a slot's resident", () => {
  it('holds whole chunks of its sound, at least about 1.4 s and at most about 87 s', () => {
    expect(assetCapacity(undefined)).toBe(MIN_ASSET_FRAMES);
    expect(assetCapacity(1000)).toBe(MIN_ASSET_FRAMES);
    expect(assetCapacity(MIN_ASSET_FRAMES + 1)).toBe(MIN_ASSET_FRAMES + ASSET_CHUNK_FRAMES);
    expect(assetCapacity(8 * 48000)).toBe(24 * ASSET_CHUNK_FRAMES);
    expect(assetCapacity(MAX_ASSET_FRAMES * 2)).toBe(MAX_ASSET_FRAMES);
  });
});
