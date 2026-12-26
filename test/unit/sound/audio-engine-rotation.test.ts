// When the audio engine replaces its AudioContext: every node made counts (a disposed node's processor keeps
// running until its context closes), a quiet moment is taken when there is one, the sound plays on in the old
// context until the swap, with its volume, health mute, stop (⌘.) and input, and a node that cannot be made is
// tried once more in a new context while its load is still the newest. And listening to what the speakers get
// (`listen`): the copy has no gap, because the context is not replaced for upkeep while it is made. And what a node is
// sent to go silent, when a patch that ran away is heard again, and which assets reach each processor.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vite-plus/test';
import { createNode } from '@unworklet/core';
import {
  AudioEngine,
  type EngineEvents,
  type EngineOptions,
  type LoadInfo,
} from '../../../src/sound/audio-engine.ts';
import { ASSET_CHUNK_FRAMES, assetCapacity, type AssetLoad } from '../../../src/sound/assets.ts';
import type { Artifact } from '../../../src/sound/compile/protocol.ts';

vi.mock('@unworklet/core', () => ({ createNode: vi.fn() }));
vi.mock('@unworklet/core/worklet', () => ({ makeWorkletNamespaceFromMeta: () => ({}) }));

class FakeParam {
  ramps: Array<{ value: number; time: number }> = [];
  value: number;
  constructor(value = 0) {
    this.value = value;
  }
  setValueAtTime(value: number) {
    this.value = value;
  }
  setTargetAtTime(value: number) {
    this.value = value;
  }
  linearRampToValueAtTime(value: number, time: number) {
    this.ramps.push({ value, time });
  }
  cancelScheduledValues() {}
}

class FakeContext {
  static made: FakeContext[] = [];
  state = 'suspended';
  sampleRate = 48000;
  destination = {};
  onstatechange: (() => void) | null = null;
  /** What the context's analysers read. */
  level = 0;
  /** Nodes made in this context. */
  nodes = 0;
  private start = performance.now() - 1000 * FakeContext.made.length;
  constructor() {
    FakeContext.made.push(this);
  }
  get currentTime() {
    return (performance.now() - this.start) / 1000;
  }
  async resume() {
    this.state = 'running';
  }
  async close() {
    this.state = 'closed';
  }
  createBuffer() {
    return { getChannelData: () => new Float32Array(48000) };
  }
  /** Whether the context takes the module of the tap that copies what the speakers get. */
  static tappable = true;
  audioWorklet = {
    addModule: async () => {
      if (!FakeContext.tappable) throw new Error('No module can be loaded.');
    },
  };
}

/** Every connection made, from node to node. */
const wires: Array<[unknown, unknown]> = [];

class FakeNode {
  gain: FakeParam;
  context: FakeContext;
  constructor(context: FakeContext, options: { gain?: number } = {}) {
    this.context = context;
    this.gain = new FakeParam(options.gain ?? 1);
  }
  connect<T>(target: T): T {
    wires.push([this, target]);
    return target;
  }
  disconnect() {}
}

/** A test input's source: an oscillator or a buffer played. */
class FakeSource extends FakeNode {
  onended: (() => void) | null = null;
  start() {}
  stop() {}
}

class FakeAnalyser extends FakeNode {
  fftSize = 2048;
  getFloatTimeDomainData(data: Float32Array) {
    data.fill(this.context.level);
  }
}

/** The tap that copies what the speakers get: `give` posts a piece as its processor does. */
class FakeTap extends FakeNode {
  static made: FakeTap[] = [];
  /** The frame of the piece the processor still holds when it is asked for what is left; null for none. */
  left: number | null = null;
  port = {
    onmessage: null as ((event: { data: unknown }) => void) | null,
    // Asked for what is left, the processor gives it, and answers that nothing more comes.
    postMessage: () =>
      queueMicrotask(() => {
        if (this.left !== null) this.give(this.left);
        this.port.onmessage?.({ data: null });
      }),
  };
  constructor(context: FakeContext) {
    super(context);
    FakeTap.made.push(this);
  }
  /** Posts a piece that begins at `frame` of its context; its samples say which piece it is. */
  give(frame: number) {
    const piece = { left: Float32Array.of(frame), right: Float32Array.of(-frame), frame };
    this.port.onmessage?.({ data: piece });
  }
}

/** A processor that cannot be made in a context that already made this many nodes, as when its memory runs out. */
let roomFor = Infinity;
let assetEvents: Record<string, unknown>;
const made: Array<{
  ctx: FakeContext;
  dispose: ReturnType<typeof vi.fn>;
  /** What the node was sent, in order: its MIDI, and each reset. */
  sent: unknown[];
  /** Reports runaway audio from the node's processor. */
  runaway: () => void;
}> = [];

beforeEach(() => {
  FakeContext.made = [];
  FakeContext.tappable = true;
  FakeTap.made = [];
  made.length = 0;
  wires.length = 0;
  roomFor = Infinity;
  assetEvents = {};
  vi.stubGlobal('AudioContext', FakeContext);
  vi.stubGlobal('GainNode', FakeNode);
  vi.stubGlobal('AnalyserNode', FakeAnalyser);
  vi.stubGlobal('WaveShaperNode', FakeNode);
  vi.stubGlobal('AudioWorkletNode', FakeTap);
  vi.stubGlobal('OscillatorNode', FakeSource);
  vi.stubGlobal('AudioBufferSourceNode', FakeSource);
  vi.mocked(createNode).mockImplementation((async (ctx: FakeContext) => {
    if (ctx.nodes >= roomFor)
      throw new Error(
        'unworklet: AudioWorkletProcessor initialize() failed: WebAssembly.Instance(): Out of memory',
      );
    ctx.nodes++;
    const health: Array<() => void> = [];
    const sent: unknown[] = [];
    const node = {
      outputs: { main: new FakeNode(ctx) },
      inputs: {},
      params: {},
      midi: { midi: { send: (event: unknown) => sent.push(event) } },
      events: {
        ...('kitAssetAck' in assetEvents && {
          kitStartSamplers: {
            emit: ({ value }: { value: number }) => sent.push(value ? 'start' : 'hold'),
          },
        }),
        ...assetEvents,
        kitHealth: { on: (listener: () => void) => health.push(listener) },
        reset: { emit: () => sent.push('reset') },
      },
      onError: vi.fn(),
      dispose: vi.fn(),
    };
    made.push({ ctx, dispose: node.dispose, sent, runaway: () => health.forEach(h => h()) });
    return node;
  }) as never);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const artifact = (hash: string): Artifact =>
  ({
    hash,
    meta: {},
    moduleSource: '',
    wasm: new ArrayBuffer(1),
    processorName: `p-${hash}`,
    sampleRate: 48000,
    compileMs: 1,
  }) as unknown as Artifact;
const info = (): LoadInfo => ({ values: {}, voices: true, audioIn: false, probes: 0 });

async function running(options: EngineOptions, events: EngineEvents = {}) {
  const engine = new AudioEngine(events, { crossfadeMs: 0, ...options });
  expect(await engine.start()).toBe(true);
  return engine;
}
/** Swap back and forth between two sounds: after the first two, each load reuses a compiled sound. */
async function swaps(engine: AudioEngine, count: number) {
  for (let n = 0; n < count; n++) await engine.load(artifact(n % 2 ? 'b' : 'a'), info());
}
const retired = () => new Promise(resolve => setTimeout(resolve, 60));
const OUT_OF_MEMORY = 'WebAssembly.Instance(): Out of memory';

/**
 * A key is down and the context has made its last node, so the next load replaces it; the new context cannot make
 * that load's node, so the sound plays on in the old one. Returns the old context's master gain.
 */
async function handedOverInVain(engine: AudioEngine) {
  engine.noteOn(48);
  await swaps(engine, 2);
  const master = engine.master as unknown as FakeNode;
  roomFor = 0;
  await expect(engine.load(artifact('c'), info())).rejects.toThrow(/Out of memory/);
  expect(FakeContext.made).toHaveLength(2);
  expect(FakeContext.made[0]!.state).toBe('running');
  expect(engine.currentHash).toBe('b');
  expect(engine.master).not.toBe(master);
  return master;
}

it('blocks previews and host readiness as soon as the audio context stops', async () => {
  const engine = await running({});
  const ctx = FakeContext.made[0]!;
  expect(engine.running).toBe(true);
  ctx.state = 'suspended';
  expect(engine.running).toBe(false);
  const done = vi.fn();
  engine.preview('blob:sample', done);
  expect(done).toHaveBeenCalledWith(expect.stringContaining('stopped'));
  ctx.onstatechange!();
  expect(engine.running).toBe(false);
  await ctx.resume();
  ctx.onstatechange!();
  expect(engine.running).toBe(true);
  await engine.dispose();
});

describe('the assets the running sound gets', () => {
  const bytes = (event: string, key: string, byte: number, wait?: Promise<void>): AssetLoad => ({
    event,
    key,
    kind: 'bytes',
    path: event,
    read: async () => {
      await wait;
      return Uint8Array.of(byte);
    },
  });

  it('older loads still being read do not overwrite the newer ones in any slot', async () => {
    const engine = await running({});
    const emitted: Record<string, number[]> = { a: [], b: [] };
    const slot = (name: string) => ({
      emit: ({ data }: { data: Uint8Array }) => emitted[name]!.push(data[0]!),
    });
    assetEvents = { a: slot('a'), b: slot('b') };
    let release!: () => void;
    const slow = new Promise<void>(resolve => (release = resolve));
    await engine.load(artifact('a'), {
      ...info(),
      assets: [bytes('a', 'a', 0), bytes('b', 'b', 0)],
    });
    await engine.settled();
    emitted.a = [];
    emitted.b = [];
    engine.setAssets([bytes('a', 'old-a', 1, slow), bytes('b', 'old-b', 2)]);
    engine.setAssets([bytes('a', 'new-a', 3), bytes('b', 'new-b', 4)]);
    await vi.waitFor(() => expect(emitted).toEqual({ a: [3], b: [4] }));
    release();
    await engine.settled();
    expect(emitted).toEqual({ a: [3], b: [4] });
    await engine.dispose();
  });

  it("newer loads that keep a slot's contents let the send already under way finish it", async () => {
    const engine = await running({});
    const emitted: number[] = [];
    assetEvents = { a: { emit: ({ data }: { data: Uint8Array }) => emitted.push(data[0]!) } };
    let release!: () => void;
    const slow = new Promise<void>(resolve => (release = resolve));
    await engine.load(artifact('a'), { ...info(), assets: [bytes('a', 'same', 7, slow)] });
    engine.setAssets([bytes('a', 'same', 8)]);
    release();
    await engine.settled();
    expect(emitted).toEqual([7]);
    await engine.dispose();
  });

  /** Acknowledge chunks by hand so no test depends on the display's frame rate. */
  function sounds(count: number, chunks: number) {
    const frames = ASSET_CHUNK_FRAMES * chunks;
    const samples = new Float32Array(frames);
    vi.stubGlobal(
      'OfflineAudioContext',
      class {
        async decodeAudioData() {
          return { numberOfChannels: 1, length: frames, getChannelData: () => samples };
        }
      },
    );
    const sent: Array<[string, number]> = [];
    const batches: number[] = [];
    let heard!: (data: { chunks: number }) => void;
    assetEvents = { kitAssetAck: { on: (callback: typeof heard) => (heard = callback) } };
    const assets = Array.from({ length: count * 2 }, (_, i): AssetLoad => {
      const event = 'slot' + i;
      assetEvents[event] = {
        emit: ({ offset, batch }: { offset: number; batch: number }) => {
          sent.push([event, offset]);
          batches.push(batch);
        },
      };
      const node = 'sampler' + Math.floor(i / 2);
      return {
        node,
        event,
        kind: i % 2 ? 'right' : 'left',
        key: node + '-' + frames,
        capacity: assetCapacity(frames),
        read: async () => Uint8Array.of(1),
      };
    });
    return { assets, sent, batches, ack: (chunks: number) => heard({ chunks }) };
  }

  it("a sound's two channels go chunk for chunk, no more on their way than the processor's rings hold", async () => {
    const engine = await running({});
    const { assets, sent, ack } = sounds(1, 6);
    const loading = engine.load(artifact('a'), { ...info(), assets });
    await vi.waitFor(() => expect(sent.length).toBe(8));
    expect(made[0]!.sent).toEqual(['hold']);
    ack(8);
    await vi.waitFor(() => expect(sent.length).toBe(12));
    expect(made[0]!.sent).toEqual(['hold']);
    ack(4);
    await loading;
    expect(made[0]!.sent).toEqual(['hold', 'start']);
    await engine.settled();
    expect(sent.map(([, offset]) => offset)).toEqual(
      [0, 1, 2, 3, 4, 5].flatMap(k => [k * ASSET_CHUNK_FRAMES, k * ASSET_CHUNK_FRAMES]),
    );
    await engine.dispose();
  });

  it('keeps the old sound through the last chunk, then starts every Sampler on the same sample', async () => {
    const engine = await running({});
    await engine.load(artifact('before'), info());
    const { assets, sent, ack } = sounds(5, 3);
    let release!: (data: Uint8Array) => void;
    const download = new Promise<Uint8Array>(resolve => (release = resolve));
    const read = vi.fn(() => download);
    const loading = engine.load(artifact('after'), {
      ...info(),
      assets: assets.map(a => ({ ...a, read })),
    });
    await vi.waitFor(() => expect(read).toHaveBeenCalledTimes(3));
    expect(engine.currentHash).toBe('before');
    release(Uint8Array.of(1));
    for (const total of [8, 16, 24, 30]) {
      await vi.waitFor(() => expect(sent.length).toBe(total));
      expect(engine.currentHash).toBe('before');
      expect(made[1]!.sent).toEqual(['hold']);
      ack(total === 30 ? 6 : 8);
    }
    await loading;
    expect(engine.currentHash).toBe('after');
    expect(read).toHaveBeenCalledTimes(5);
    expect(made[0]!.sent).toEqual([]);
    expect(made[1]!.sent).toEqual(['hold', 'start']);
    await engine.settled();
    for (const { event } of assets)
      expect(sent.filter(([name]) => name === event).map(([, offset]) => offset)).toEqual([
        0,
        ASSET_CHUNK_FRAMES,
        2 * ASSET_CHUNK_FRAMES,
      ]);
    // Each stereo pair goes into the processor together.
    for (let i = 0; i < sent.length; i += 2) {
      const [name, offset] = sent[i]!;
      expect(sent[i + 1]).toEqual(['slot' + (Number(name.slice(4)) + 1), offset]);
    }
    await engine.dispose();
  });

  it('shares a decode but keeps all four channels held until their latest replacement arrives', async () => {
    const engine = await running({});
    const { assets, sent, batches, ack } = sounds(2, 3);
    const ready = vi.fn();
    assetEvents.kitAssetsReady = { emit: ready };
    const loading = engine.load(artifact('a'), { ...info(), assets });
    await vi.waitFor(() => expect(sent).toHaveLength(8));
    ack(8);
    await vi.waitFor(() => expect(sent).toHaveLength(12));
    ack(4);
    await loading;
    sent.length = 0;
    const replace = (key: string, read = vi.fn(async () => Uint8Array.of(1))) =>
      engine.setAssets(assets.map(slot => ({ ...slot, key, read })));
    replace('superseded');
    await vi.waitFor(() => expect(sent).toHaveLength(8));
    const read = vi.fn(async () => Uint8Array.of(2));
    replace('shared-replacement', read);
    ack(8);
    await vi.waitFor(() => expect(sent).toHaveLength(16));
    expect(read).toHaveBeenCalledOnce();
    ack(8);
    await vi.waitFor(() => expect(sent).toHaveLength(20));
    expect(sent.slice(16).map(([, offset]) => offset)).toEqual(
      Array(4).fill(2 * ASSET_CHUNK_FRAMES),
    );
    ack(3);
    expect(ready).not.toHaveBeenCalled();
    ack(1);
    expect(ready).toHaveBeenCalledExactlyOnceWith({ batch: 1 });
    expect(batches).toEqual([...Array(12).fill(0), ...Array(16).fill(-1), ...Array(4).fill(1)]);
    expect(made[0]!.sent).toEqual(['hold', 'start']);
    expect(engine.stats.swaps).toBe(1);
    await engine.dispose();
  });

  /** One edit of A, B, C and D, with A at opposite ends of the slot list. */
  async function replaceFourSounds(prefix: string) {
    const engine = await running({});
    const { assets, sent, batches, ack } = sounds(5, 1);
    const ready = vi.fn();
    assetEvents.kitAssetsReady = { emit: ready };
    const loading = engine.load(artifact('a'), { ...info(), assets });
    await vi.waitFor(() => expect(sent).toHaveLength(8));
    ack(8);
    await vi.waitFor(() => expect(sent).toHaveLength(10));
    ack(2);
    await loading;
    sent.length = batches.length = 0;

    let finishA!: (data: Uint8Array) => void, finishOthers!: (data: Uint8Array) => void;
    const a = new Promise<Uint8Array>(resolve => (finishA = resolve));
    const others = new Promise<Uint8Array>(resolve => (finishOthers = resolve));
    const readA = vi.fn(() => a);
    const readOther = vi.fn(() => others);
    engine.setAssets(
      assets.map((slot, i) => {
        const sound = 'ABCDA'[Math.floor(i / 2)]!;
        return { ...slot, key: prefix + sound, read: sound === 'A' ? readA : readOther };
      }),
    );
    await vi.waitFor(() => expect(readOther).toHaveBeenCalledTimes(2));
    expect(readA).toHaveBeenCalledOnce();
    return { engine, assets, sent, batches, ack, ready, finishA, finishOthers, readOther };
  }

  it('starts both copies of A together while three other files in the edit are still loading', async () => {
    const { engine, sent, batches, ack, ready, finishA, finishOthers, readOther } =
      await replaceFourSounds('together-');
    finishA(Uint8Array.of(1));
    await vi.waitFor(() => expect(readOther).toHaveBeenCalledTimes(3));
    expect(sent.map(([event]) => event)).toEqual(['slot0', 'slot1', 'slot8', 'slot9']);
    expect(batches).toEqual([1, 1, 1, 1]);
    ack(2);
    expect(ready).not.toHaveBeenCalled();
    ack(2);
    expect(ready).toHaveBeenCalledExactlyOnceWith({ batch: 1 });
    finishOthers(Uint8Array.of(2));
    await engine.settled();
    expect(batches.slice(4)).toEqual([2, 2, 2, 2, 2, 2]);
    ack(6);
    expect(ready).toHaveBeenLastCalledWith({ batch: 2 });
    await engine.dispose();
  });

  it('frees a shared read only when its last owner cancels', async () => {
    const { engine, assets, sent, ack, finishA, finishOthers, readOther } =
      await replaceFourSounds('cancel-');
    const clear = (index: number) =>
      engine.setAssets(assets.slice(index, index + 2).map(slot => ({ ...slot, key: '' })));
    clear(0);
    // Let the cancelled pair leave the read before checking that A still owns its place.
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(sent).toHaveLength(2);
    expect(readOther).toHaveBeenCalledTimes(2);
    clear(8);
    await vi.waitFor(() => expect(readOther).toHaveBeenCalledTimes(3));
    expect(sent.map(([event]) => event)).toEqual(['slot0', 'slot1', 'slot8', 'slot9']);
    ack(4);
    finishOthers(Uint8Array.of(2));
    await engine.settled();
    ack(6);
    finishA(Uint8Array.of(1));
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(sent).toHaveLength(10);
    await engine.dispose();
  });

  it('does not hold a completed replacement for an unrelated read', async () => {
    const engine = await running({});
    const { assets, sent, batches, ack } = sounds(2, 1);
    const ready = vi.fn();
    assetEvents.kitAssetsReady = { emit: ready };
    const loading = engine.load(artifact('a'), { ...info(), assets });
    await vi.waitFor(() => expect(sent).toHaveLength(4));
    ack(4);
    await loading;
    let finish!: (data: Uint8Array) => void;
    const slow = new Promise<Uint8Array>(resolve => (finish = resolve));
    engine.setAssets(
      assets.slice(0, 2).map(slot => ({ ...slot, key: 'slow-replacement', read: () => slow })),
    );
    engine.setAssets(assets.slice(2).map(slot => ({ ...slot, key: 'ready-replacement' })));
    await vi.waitFor(() => expect(sent).toHaveLength(6));
    ack(2);
    expect(ready).toHaveBeenCalledExactlyOnceWith({ batch: 1 });
    finish(Uint8Array.of(1));
    await engine.settled();
    expect(batches).toEqual([0, 0, 0, 0, 1, 1, 2, 2]);
    ack(2);
    expect(ready).toHaveBeenLastCalledWith({ batch: 2 });
    await engine.dispose();
  });

  it('uses gate values changed during loading before the common start', async () => {
    const engine = await running({});
    const { assets, sent, ack } = sounds(1, 1);
    const gate = Object.assign(new FakeParam(), { minValue: 0, maxValue: 1 });
    const heard: number[] = [];
    assetEvents.kitStartSamplers = {
      emit: ({ value }: { value: number }) => {
        if (value) heard.push(gate.value);
      },
    };
    const make = vi.mocked(createNode);
    const original = make.getMockImplementation()!;
    make.mockImplementationOnce(async (...args) => {
      const node = await original(...args);
      Object.assign(node.params, { gate });
      return node;
    });
    const loading = engine.load(artifact('a'), {
      ...info(),
      assets,
      values: { gate: 0 },
    });
    await vi.waitFor(() => expect(sent.length).toBe(2));
    engine.setParam('gate', 1, true);
    ack(2);
    await loading;
    expect(heard).toEqual([1]);
    await engine.dispose();
  });

  it('updates matching slots of both processors while the next processor is being made', async () => {
    const engine = await running({});
    const written: number[][] = [[], [], []];
    const port = (n: number) => ({
      emit: ({ data }: { data: Uint8Array }) => written[n]!.push(data[0]!),
    });
    assetEvents = { a: port(0), b: port(1) };
    const left = bytes('a', 'first', 1);
    const right = bytes('b', 'second', 2);
    await engine.load(artifact('before'), { ...info(), assets: [left, right] });
    await engine.settled();
    assetEvents = { a: port(2) };
    const next = engine.load(artifact('after'), { ...info(), assets: [{ ...right, event: 'a' }] });
    engine.setAssets([{ ...bytes('a', 'third', 3), path: 'b' }]);
    await next;
    await engine.settled();
    expect(written).toEqual([[1], [2, 3], [3]]);
    await engine.dispose();
  });

  it('drops the wait for an obsolete read and ignores its late result', async () => {
    const engine = await running({});
    const { assets, sent, ack } = sounds(1, 1);
    let finish!: (contents: Uint8Array) => void;
    const reading = new Promise<Uint8Array>(resolve => (finish = resolve));
    const read = vi.fn(() => reading);
    const loading = engine.load(artifact('a'), {
      ...info(),
      assets: assets.map(a => ({ ...a, key: 'slow', read })),
    });
    await vi.waitFor(() => expect(read).toHaveBeenCalledOnce());
    engine.setAssets(assets);
    await vi.waitFor(() => expect(sent.length).toBe(2));
    ack(2);
    await loading;
    await engine.settled();
    finish(Uint8Array.of(9));
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(sent.length).toBe(2);
    await engine.dispose();
  });

  it('gives the processor time to acknowledge an empty sound after a stalled read', async () => {
    const engine = await running({});
    const { assets, sent, ack } = sounds(1, 1);
    const now = performance.now.bind(performance);
    const clock = vi.spyOn(performance, 'now');
    const report = vi.fn();
    try {
      // The read reaches its own deadline between two checks of the audio device.
      const read = async () => {
        await Promise.resolve();
        clock.mockImplementation(() => now() + 90_001);
        return null;
      };
      const loading = engine
        .load(artifact('a'), {
          ...info(),
          assets: assets.map(a => ({ ...a, key: 'stalled-sound', read, report })),
        })
        .catch(error => error);
      await vi.waitFor(() => expect(sent.length).toBe(2));
      expect(report).toHaveBeenCalledWith(false);
      ack(2);
      expect(await loading).toBeUndefined();
      expect(engine.currentHash).toBe('a');
    } finally {
      clock.mockRestore();
      await engine.dispose();
    }
  });

  it.each(['before', 'after'])(
    'cancels a swap suspended %s the last acknowledgement',
    async when => {
      const engine = await running({});
      const { assets, sent, ack } = sounds(1, 2);
      const loading = engine.load(artifact('a'), { ...info(), assets });
      await vi.waitFor(() => expect(sent.length).toBe(4));
      if (when === 'after') ack(4);
      FakeContext.made[0]!.state = 'suspended';
      await loading;
      await engine.settled();
      expect(made[0]!.sent).toEqual(['hold']);
      expect(engine.stats.swaps).toBe(0);
      expect(engine.currentHash).toBeNull();
      expect(made[0]!.dispose).toHaveBeenCalledOnce();
      await engine.dispose();
    },
  );
});

describe('replacing the audio context', () => {
  it('a sound fading out after a work closes receives no notes for the next work', async () => {
    const engine = await running({});
    await engine.load(artifact('a'), info());
    engine.unload({ hash: 'b', codeboxes: {} });
    engine.noteOn(48);
    expect(made[0]!.sent).toEqual([]);
    await engine.dispose();
  });

  it('compares the compiled sound before resuming a patch or reusing its registered URLs', async () => {
    const engine = await running({});
    await engine.load(artifact('a'), info());
    engine.panic();
    engine.unload({ hash: 'a', codeboxes: {} });
    expect(engine.currentHash).toBeNull();
    await engine.load(artifact('a'), info());
    expect(engine.currentHash).toBe('a');
    expect(engine.stats.swaps).toBe(1);
    expect(engine.stats.rotations).toBe(0);

    await engine.load({ ...artifact('a'), wasm: Uint8Array.of(1).buffer }, info());
    expect(engine.stats.swaps).toBe(2);
    expect(engine.stats.rotations).toBe(1);
    engine.unload();
    await engine.load(
      { ...artifact('a'), wasm: Uint8Array.of(1).buffer, moduleSource: 'other' },
      info(),
    );
    expect(engine.stats.rotations).toBe(2);
    await engine.dispose();
  });

  it('starts a stopped sound with the next work’s own values, without a glide from the old work', async () => {
    const engine = await running({});
    await engine.load(artifact('a'), { ...info(), values: { gain: 1 } });
    engine.panic();
    engine.unload({ hash: 'a', codeboxes: {} });
    await engine.load(artifact('a'), { ...info(), values: { gain: 0 } });
    expect(made[0]!.dispose).toHaveBeenCalledOnce();
    expect(vi.mocked(createNode).mock.calls[1]![2]).toEqual({ initial: { gain: 0 } });
    expect(FakeContext.made[0]!.state).toBe('closed');
    await engine.dispose();
  });

  it('retires a work’s processors before the next work plays, even through an empty patch', async () => {
    const engine = await running({});
    await engine.load(artifact('a'), info());
    engine.unload();
    engine.unload({ hash: 'b', codeboxes: {} });
    await engine.load(artifact('b'), info());
    expect(FakeContext.made[0]!.state).toBe('closed');
    expect(made[1]!.ctx).not.toBe(made[0]!.ctx);

    engine.panic();
    engine.unload({ hash: 'b', codeboxes: { crush: 1 } });
    await engine.load(artifact('b'), info());
    expect(FakeContext.made[1]!.state).toBe('closed');
    expect(made[2]!.ctx).not.toBe(made[1]!.ctx);
    await engine.dispose();
  });

  it('giving up a match leaves an ordinary load and the last good sound alone', async () => {
    const engine = await running({});
    engine.panic();
    const load = engine.load(artifact('a'), info());
    engine.cancelResume();
    await load;
    expect(engine.currentHash).toBe('a');
    engine.panic();
    engine.cancelResume();
    expect(engine.currentHash).toBe('a');
    await engine.dispose();
  });

  it('a note while a stopped patch is reopening waits for its fresh compile', async () => {
    const engine = await running({});
    await engine.load(artifact('a'), info());
    engine.panic();
    engine.unload({ hash: 'a', codeboxes: {} });
    engine.noteOn(48);
    expect(made[0]!.dispose).toHaveBeenCalledOnce();
    expect(engine.currentHash).toBeNull();
    await engine.settled();
    expect(FakeContext.made[0]!.state).toBe('closed');
    await engine.load(artifact('a'), info());
    expect(engine.stats.swaps).toBe(2);
    expect(made[1]!.sent).toContainEqual(expect.objectContaining({ type: 'noteOn', note: 48 }));
    await engine.dispose();
  });

  it('closes the old context without a next load and cancels previews waiting for it', async () => {
    const engine = await running({});
    await engine.load(artifact('a'), info());
    engine.unload({ hash: 'b', codeboxes: {} });
    const stopped = vi.fn();
    engine.preview('blob:stopped', stopped);
    engine.stopPreview();
    expect(stopped).toHaveBeenCalledOnce();
    const replaced = vi.fn();
    engine.preview('blob:replaced', replaced);
    engine.unload({ hash: '', codeboxes: {} });
    expect(replaced).toHaveBeenCalledOnce();
    await engine.settled();
    expect(FakeContext.made).toHaveLength(2);
    expect(FakeContext.made[0]!.state).toBe('closed');
    expect(engine.currentHash).toBeNull();
    expect(stopped).toHaveBeenCalledOnce();
    expect(replaced).toHaveBeenCalledOnce();
    await engine.dispose();
  });

  it('takes the new context’s state if the old one stops during the switch', async () => {
    const engine = await running({});
    await engine.load(artifact('a'), info());
    const old = FakeContext.made[0]!;
    engine.unload({ hash: 'b', codeboxes: {} });
    old.state = 'suspended';
    old.onstatechange!();
    expect(engine.running).toBe(false);
    await engine.settled();
    expect(old.state).toBe('closed');
    expect(engine.running).toBe(true);
    await engine.dispose();
  });

  it('retires the previous work on resume even when the new work has no sound to load', async () => {
    const engine = await running({});
    await engine.load(artifact('a'), info());
    const old = FakeContext.made[0]!;
    old.state = 'suspended';
    old.onstatechange!();
    engine.unload({ hash: '', codeboxes: {} });
    expect(FakeContext.made).toHaveLength(1);
    await old.resume();
    old.onstatechange!();
    await engine.settled();
    expect(old.state).toBe('closed');
    expect(engine.running).toBe(true);
    await engine.dispose();
  });

  it('counts every node made, loads of a sound it compiled before included, up to the limit while a key is down', async () => {
    const engine = await running({ rotateAfterNodes: 4 });
    engine.noteOn(48);
    await swaps(engine, 4);
    expect(engine.stats.registrations).toBe(2);
    expect(FakeContext.made).toHaveLength(1);
    await engine.load(artifact('a'), info());
    expect(FakeContext.made).toHaveLength(2);
    expect(engine.stats.rotations).toBe(1);
    await retired();
    expect(FakeContext.made[0]!.state).toBe('closed');
    expect(made.filter(n => n.dispose.mock.calls.length === 0)).toHaveLength(1);
  });

  it('replaces the context at half the limit once no key is down and the speakers get silence', async () => {
    const engine = await running({ rotateAfterNodes: 4 });
    await swaps(engine, 2);
    expect(FakeContext.made).toHaveLength(1);
    await engine.load(artifact('a'), info());
    expect(FakeContext.made).toHaveLength(2);
  });

  it('waits for the limit while the sound still rings out', async () => {
    const engine = await running({ rotateAfterNodes: 4 });
    FakeContext.made[0]!.level = 0.2;
    await swaps(engine, 4);
    expect(FakeContext.made).toHaveLength(1);
    await engine.load(artifact('a'), info());
    expect(FakeContext.made).toHaveLength(2);
  });

  it('plays the old context until the swap fades it out, in its own time, and closes it after', async () => {
    const engine = await running({ rotateAfterNodes: 2, crossfadeMs: 30 });
    engine.noteOn(48);
    await swaps(engine, 2);
    const [old] = FakeContext.made;
    const before = (engine as unknown as { current: { gain: FakeNode } }).current.gain;
    await engine.load(artifact('a'), info());
    const fresh = FakeContext.made[1]!;
    expect(old!.state).toBe('running');
    // The old sound's fade-out ends 30 ms on in the old context's time, which is not the new context's.
    const ramp = before.gain.ramps.at(-1)!;
    expect(ramp.value).toBe(0);
    expect(Math.abs(ramp.time - old!.currentTime)).toBeLessThan(0.1);
    expect(Math.abs(ramp.time - fresh.currentTime)).toBeGreaterThan(0.5);
    await new Promise(resolve => setTimeout(resolve, 120));
    expect(old!.state).toBe('closed');
    expect(fresh.state).toBe('running');
  });

  it('tries a processor that cannot be made once more in a new context, closing the old one first', async () => {
    const engine = await running({ rotateAfterNodes: 100 });
    roomFor = 3;
    await swaps(engine, 3);
    await engine.load(artifact('a'), info());
    expect(FakeContext.made).toHaveLength(2);
    expect(FakeContext.made[0]!.state).toBe('closed');
    expect(engine.currentHash).toBe('a');
    expect(engine.stats.swaps).toBe(4);
  });

  it('fails the load when the processor cannot be made in a new context either', async () => {
    const engine = await running({ rotateAfterNodes: 100 });
    await swaps(engine, 2);
    roomFor = 0;
    await expect(engine.load(artifact('c'), info())).rejects.toThrow(/Out of memory/);
    expect(FakeContext.made).toHaveLength(2);
    expect(engine.stats.swaps).toBe(2);
  });

  it('keeps the volume and the health mute on the sound that plays on in the old context', async () => {
    const engine = await running({ rotateAfterNodes: 2 });
    const master = await handedOverInVain(engine);
    engine.setVolume(0);
    expect(master.gain.value).toBe(0);
    engine.setVolume(0.5);
    expect(master.gain.value).toBe(0.5);
    // Runaway audio from the sound that plays mutes it; three times keep it muted, whatever the volume.
    const sounding = made.at(-1)!;
    expect(sounding.ctx).toBe(FakeContext.made[0]);
    sounding.runaway();
    expect(master.gain.value).toBe(0);
    await new Promise(resolve => setTimeout(resolve, 300));
    expect(master.gain.value).toBe(0.5);
    sounding.runaway();
    sounding.runaway();
    sounding.runaway();
    engine.setVolume(0.8);
    const done = vi.fn();
    engine.preview('blob:tone', done);
    expect(done).toHaveBeenCalledWith(expect.stringMatching(/muted/));
    expect(engine.master!.gain.value).toBe(0);
    await new Promise(resolve => setTimeout(resolve, 300));
    expect(master.gain.value).toBe(0);
    engine.setOutput({ clip: false, mute: false });
    expect(master.gain.value).toBe(0.8);
    expect(engine.master!.gain.value).toBe(0.8);
    const events = engine.stats.healthEvents;
    sounding.runaway();
    expect(engine.stats.healthEvents).toBe(events);
    expect(master.gain.value).toBe(0.8);
  });

  it('stops the sound that plays on in the old context with the rest, and brings it back with the rest', async () => {
    const engine = await running({ rotateAfterNodes: 2 });
    const master = await handedOverInVain(engine);
    const fresh = engine.master as unknown as FakeNode;
    engine.setVolume(0.5);
    engine.panic();
    expect([master.gain.value, fresh.gain.value]).toEqual([0, 0]);
    engine.setVolume(0.8);
    expect([master.gain.value, fresh.gain.value]).toEqual([0, 0]);
    engine.resume();
    expect([master.gain.value, fresh.gain.value]).toEqual([0.8, 0.8]);
  });

  it('closes the old context on dispose while its sound still plays', async () => {
    const engine = await running({ rotateAfterNodes: 2 });
    await handedOverInVain(engine);
    await engine.dispose();
    expect(FakeContext.made.map(ctx => ctx.state)).toEqual(['closed', 'closed']);
  });

  it('closes the old context too when a load is tried again in a new one', async () => {
    const engine = await running({ rotateAfterNodes: 2 });
    await handedOverInVain(engine);
    // A second node the second context cannot make, after one it could not make either: tried in a third.
    roomFor = Infinity;
    const second = FakeContext.made[1]!;
    vi.mocked(createNode).mockImplementationOnce((async (ctx: FakeContext) => {
      expect(ctx).toBe(second);
      throw new Error(OUT_OF_MEMORY);
    }) as never);
    await engine.load(artifact('c'), info());
    expect(FakeContext.made.map(ctx => ctx.state)).toEqual(['closed', 'closed', 'running']);
    expect(engine.currentHash).toBe('c');
  });

  it('does not try again a load that failed after a newer one began, nor one an unload dropped', async () => {
    const engine = await running({ rotateAfterNodes: 100 });
    await swaps(engine, 2);
    const failing = () => {
      let fail!: (error: Error) => void;
      vi.mocked(createNode).mockImplementationOnce(
        (() =>
          new Promise((_, reject) => {
            fail = reject;
          })) as never,
      );
      return (message: string) => fail(new Error(message));
    };
    const failOlder = failing();
    const older = engine.load(artifact('x'), info());
    await engine.load(artifact('y'), info());
    expect(engine.currentHash).toBe('y');
    failOlder(OUT_OF_MEMORY);
    await older;
    expect(engine.currentHash).toBe('y');
    expect(engine.stats.rotations).toBe(0);
    expect(FakeContext.made.map(ctx => ctx.state)).toEqual(['running']);

    const failDropped = failing();
    const dropped = engine.load(artifact('z'), info());
    engine.unload();
    failDropped(OUT_OF_MEMORY);
    await dropped;
    expect(engine.currentHash).toBe(null);
    expect(engine.stats.rotations).toBe(0);
  });

  it("feeds an effect's input where it plays on, in the old context", async () => {
    const engine = await running({ rotateAfterNodes: 2 });
    const effect = (): LoadInfo => ({ ...info(), audioIn: true });
    const bus = () => (engine as unknown as { inputBus: FakeNode }).inputBus;
    engine.setTestSignal('off');
    engine.noteOn(48);
    for (const hash of ['a', 'b']) await engine.load(artifact(hash), effect());
    const old = bus();
    roomFor = 0;
    await expect(engine.load(artifact('c'), effect())).rejects.toThrow(/Out of memory/);
    expect(bus()).not.toBe(old);
    wires.length = 0;
    engine.setTestSignal('noise');
    expect(wires.some(([, to]) => to === old)).toBe(true);
    expect(wires.some(([, to]) => to === bus())).toBe(false);
    expect(old.gain.value).toBe(1);
    engine.setTestSignal('off');
    await engine.dispose();
  });
});

describe('going silent', () => {
  it('frees the voices among the notes, on ⌘. and on runaway audio', async () => {
    const engine = await running({});
    await engine.load(artifact('a'), info());
    const { sent, runaway } = made[0]!;
    const noteOn = (note: number) => ({ type: 'noteOn', channel: 0, note, velocity: 100 });
    const allSoundOff = { type: 'cc', channel: 0, controller: 120, value: 0 };
    engine.noteOn(48);
    engine.panic();
    engine.noteOn(50);
    expect(sent).toEqual([
      noteOn(48),
      { type: 'noteOff', channel: 0, note: 48, velocity: 0 },
      allSoundOff,
      'reset',
      noteOn(50),
    ]);
    sent.length = 0;
    runaway();
    expect(sent).toEqual([allSoundOff, 'reset']);
  });

  /** A patch that has played for a second; `health` is what the engine says about its signal. */
  async function playing() {
    vi.useFakeTimers();
    const health = vi.fn();
    const engine = await running({}, { health });
    const loaded = engine.load(artifact('a'), info());
    await vi.advanceTimersByTimeAsync(1000);
    await loaded;
    return { engine, health, runaway: made[0]!.runaway };
  }
  /** A patch that ran away three times, and so stays muted. */
  async function muted() {
    const patch = await playing();
    for (let n = 0; n < 3; n++) patch.runaway();
    expect(patch.health).toHaveBeenLastCalledWith(expect.stringMatching(/^Sound is muted/), true);
    vi.advanceTimersByTime(10_000);
    expect(patch.engine.master!.gain.value).toBe(0);
    patch.health.mockClear();
    return patch;
  }

  it('silences a patch that runs away at once, without a fade', async () => {
    const { engine, runaway } = await playing();
    const fade = vi.spyOn(engine.master!.gain, 'setTargetAtTime');
    runaway();
    expect(engine.master!.gain.value).toBe(0);
    expect(fade).not.toHaveBeenCalled();
  });

  it('says once that it silenced a patch, however often the patch runs away until it is heard again', async () => {
    const { engine, health, runaway } = await playing();
    const silenced = [expect.stringMatching(/output was muted and the DSP state reset/), false];
    runaway();
    runaway();
    expect(health.mock.calls).toEqual([silenced]);
    vi.advanceTimersByTime(250);
    expect(engine.master!.gain.value).toBe(1);
    vi.advanceTimersByTime(10_000);
    runaway();
    expect(health.mock.calls).toEqual([silenced, silenced]);
  });

  it('hears a muted patch again a moment after its last bad signal, once a knob has made it well', async () => {
    const { engine, runaway, health } = await muted();
    // A quick turn: the loop runs away in each frame until the last value has reached it.
    for (const value of [1.5, 1.2, 0.9]) {
      engine.setParam('loop_gain', value);
      vi.advanceTimersByTime(16);
      runaway();
    }
    vi.advanceTimersByTime(16);
    runaway();
    vi.advanceTimersByTime(249);
    expect(engine.master!.gain.value).toBe(0);
    vi.advanceTimersByTime(1);
    expect(engine.master!.gain.value).toBe(1);
    expect(health.mock.calls).toEqual([['', false]]);
  });

  it('mutes the patch again when it still runs away after the change', async () => {
    const { engine, runaway, health } = await muted();
    engine.setParam('loop_gain', 1.4);
    for (let frame = 0; frame < 30; frame++) {
      vi.advanceTimersByTime(16);
      runaway();
      expect(engine.master!.gain.value).toBe(0);
    }
    expect(health.mock.calls).toEqual([
      ['', false],
      [expect.stringMatching(/^Sound is muted/), true],
    ]);
  });

  it('turns a muted patch back on with ⌘., whatever it reported before the reset reached it', async () => {
    const { engine, runaway, health } = await muted();
    engine.panic();
    expect(health.mock.calls).toEqual([['Audio reset.', false]]);
    for (let n = 0; n < 3; n++) runaway();
    vi.advanceTimersByTime(249);
    expect(engine.master!.gain.value).toBe(0);
    vi.advanceTimersByTime(1);
    expect(engine.master!.gain.value).toBe(1);
  });
});

describe('listening to what the speakers get', () => {
  it('copies what the output plays, and says when each piece was made', async () => {
    const engine = await running({});
    const heard = vi.fn();
    const stop = engine.listen(heard, vi.fn());
    const tap = FakeTap.made[0]!;
    expect(wires).toContainEqual([engine.outAnalyser, tap]);
    // The context has run for a while: a piece that begins at its frame 4800 was made 100 ms after it started.
    const started = performance.now() - FakeContext.made[0]!.currentTime * 1000;
    tap.give(4800);
    expect(heard).toHaveBeenCalledOnce();
    const [piece] = heard.mock.calls[0]!;
    expect(piece.channels).toEqual([Float32Array.of(4800), Float32Array.of(-4800)]);
    expect(piece.madeAt).toBeCloseTo(started + 100, 0);
    await stop();
    tap.give(96000);
    expect(heard).toHaveBeenCalledOnce();
    await engine.dispose();
  });

  it('listens to one thing at a time, and only while audio runs', async () => {
    const off = new AudioEngine();
    expect(() => off.listen(vi.fn(), vi.fn())).toThrow('Audio is not running.');
    const engine = await running({});
    const stop = engine.listen(vi.fn(), vi.fn());
    expect(() => engine.listen(vi.fn(), vi.fn())).toThrow(/already/);
    await stop();
    await engine.listen(vi.fn(), vi.fn())();
    await engine.dispose();
  });

  it('settles every call of its end when the last piece has come, not before', async () => {
    const engine = await running({});
    const heard = vi.fn();
    const stop = engine.listen(heard, vi.fn());
    FakeTap.made[0]!.left = 960;
    const first = stop();
    const again = stop();
    expect(again).toBe(first);
    expect(heard).not.toHaveBeenCalled();
    await again;
    expect(heard).toHaveBeenCalledOnce();
    await engine.dispose();
  });

  it('does not begin while a sound still plays in a context that was replaced', async () => {
    const engine = await running({ rotateAfterNodes: 2 });
    await handedOverInVain(engine);
    expect(() => engine.listen(vi.fn(), vi.fn())).toThrow(/loaded again/);
    expect(FakeTap.made).toHaveLength(0);
    await engine.dispose();
  });

  it('ends only the copy it began, even when the next one is given to the same listener', async () => {
    const engine = await running({});
    const heard = vi.fn();
    const first = engine.listen(heard, vi.fn());
    await first();
    const second = engine.listen(heard, vi.fn());
    await first();
    FakeTap.made[1]!.give(0);
    expect(heard).toHaveBeenCalledOnce();
    expect(() => engine.listen(vi.fn(), vi.fn())).toThrow(/already/);
    await second();
    await engine.dispose();
  });

  it('does not replace the context for upkeep while something listens, and does once it stopped', async () => {
    const engine = await running({ rotateAfterNodes: 4 });
    const stop = engine.listen(vi.fn(), vi.fn());
    engine.noteOn(48);
    await swaps(engine, 6);
    expect(FakeContext.made).toHaveLength(1);
    await stop();
    await engine.load(artifact('a'), info());
    expect(FakeContext.made).toHaveLength(2);
    await engine.dispose();
  });

  it('goes on in the context a load is tried again in, after the last piece of the old one', async () => {
    const engine = await running({ rotateAfterNodes: 100 });
    const heard = vi.fn();
    const lost = vi.fn();
    engine.listen(heard, lost);
    // The old context's tap still holds a piece when the context is replaced.
    FakeTap.made[0]!.left = 4800;
    roomFor = 3;
    await swaps(engine, 3);
    await engine.load(artifact('a'), info());
    expect(FakeContext.made).toHaveLength(2);
    expect(FakeTap.made).toHaveLength(2);
    expect(FakeTap.made[1]!.context).toBe(FakeContext.made[1]);
    FakeTap.made[1]!.give(0);
    expect(heard.mock.calls.map(([piece]) => piece.channels[0][0])).toEqual([4800, 0]);
    expect(lost).not.toHaveBeenCalled();
    await engine.dispose();
  });

  it('says that the copy is lost when the new context cannot be listened to', async () => {
    const engine = await running({ rotateAfterNodes: 100 });
    const lost = vi.fn();
    engine.listen(vi.fn(), lost);
    FakeContext.tappable = false;
    roomFor = 3;
    await swaps(engine, 3);
    await engine.load(artifact('a'), info());
    expect(lost).toHaveBeenCalledOnce();
    expect(engine.currentHash).toBe('a');
    await engine.dispose();
  });

  it('plays where the tap cannot be loaded, and refuses to listen there', async () => {
    FakeContext.tappable = false;
    const engine = await running({});
    await engine.load(artifact('a'), info());
    expect(engine.currentHash).toBe('a');
    expect(() => engine.listen(vi.fn(), vi.fn())).toThrow('den-kit cannot record its sound here.');
    await engine.dispose();
  });
});
