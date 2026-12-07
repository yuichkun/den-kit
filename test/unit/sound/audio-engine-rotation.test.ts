// When the audio engine replaces its AudioContext: every node made counts (a disposed node's processor keeps
// running until its context closes), a quiet moment is taken when there is one, the sound plays on in the old
// context until the swap, and a node that cannot be made is tried once more in a new context.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vite-plus/test';
import { createNode } from '@unworklet/core';
import { AudioEngine, type EngineOptions, type LoadInfo } from '../../../src/sound/audio-engine.ts';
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
}

class FakeNode {
  gain: FakeParam;
  context: FakeContext;
  constructor(context: FakeContext, options: { gain?: number } = {}) {
    this.context = context;
    this.gain = new FakeParam(options.gain ?? 1);
  }
  connect<T>(target: T): T {
    return target;
  }
  disconnect() {}
}

class FakeAnalyser extends FakeNode {
  fftSize = 2048;
  getFloatTimeDomainData(data: Float32Array) {
    data.fill(this.context.level);
  }
}

/** A processor that cannot be made in a context that already made this many nodes, as when its memory runs out. */
let roomFor = Infinity;
const made: Array<{ ctx: FakeContext; dispose: ReturnType<typeof vi.fn> }> = [];

beforeEach(() => {
  FakeContext.made = [];
  made.length = 0;
  roomFor = Infinity;
  vi.stubGlobal('AudioContext', FakeContext);
  vi.stubGlobal('GainNode', FakeNode);
  vi.stubGlobal('AnalyserNode', FakeAnalyser);
  vi.stubGlobal('WaveShaperNode', FakeNode);
  vi.mocked(createNode).mockImplementation((async (ctx: FakeContext) => {
    if (ctx.nodes >= roomFor)
      throw new Error(
        'unworklet: AudioWorkletProcessor initialize() failed: WebAssembly.Instance(): Out of memory',
      );
    ctx.nodes++;
    const node = {
      outputs: { main: new FakeNode(ctx) },
      inputs: {},
      params: {},
      midi: { midi: { send: vi.fn() } },
      events: {},
      onError: vi.fn(),
      dispose: vi.fn(),
    };
    made.push({ ctx, dispose: node.dispose });
    return node;
  }) as never);
});
afterEach(() => {
  vi.unstubAllGlobals();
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

async function running(options: EngineOptions) {
  const engine = new AudioEngine({}, { crossfadeMs: 0, ...options });
  expect(await engine.start()).toBe(true);
  return engine;
}
/** Swap back and forth between two sounds: after the first two, each load reuses a compiled sound. */
async function swaps(engine: AudioEngine, count: number) {
  for (let n = 0; n < count; n++) await engine.load(artifact(n % 2 ? 'b' : 'a'), info());
}
const retired = () => new Promise(resolve => setTimeout(resolve, 60));

describe('replacing the audio context', () => {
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
});
