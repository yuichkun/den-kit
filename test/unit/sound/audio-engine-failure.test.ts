// Why the sound does not run, as the audio engine says it with a state den-kit did not ask for
// (`AudioFailure`): the device or the host gave another rate than 48 kHz, the audio did not begin
// to run, the host's audio has not started, the browser or the device suspended it, or the
// device closed. A state den-kit asked for carries no reason.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vite-plus/test';
import {
  AudioEngine,
  type AudioFailure,
  type EngineOptions,
  type EngineState,
} from '../../../src/sound/audio-engine.ts';

vi.mock('@unworklet/core', () => ({ createNode: vi.fn() }));
vi.mock('@unworklet/core/worklet', () => ({ makeWorkletNamespaceFromMeta: () => ({}) }));

class FakeContext {
  /** What the next context is like. */
  static next: { sampleRate?: number; resume?: () => Promise<void> } = {};
  static made: FakeContext[] = [];
  state = 'suspended';
  sampleRate: number;
  destination = {};
  onstatechange: (() => void) | null = null;
  audioWorklet = { addModule: async () => {} };
  private resuming: (() => Promise<void>) | undefined;
  constructor() {
    this.sampleRate = FakeContext.next.sampleRate ?? 48000;
    this.resuming = FakeContext.next.resume;
    FakeContext.made.push(this);
  }
  async resume() {
    if (this.resuming) return this.resuming();
    this.state = 'running';
  }
  async close() {
    this.state = 'closed';
  }
  addEventListener() {}
  /** The browser or the device changes the context's state. */
  becomes(state: string) {
    this.state = state;
    this.onstatechange?.();
  }
}
class FakeNode {
  gain = { value: 1, setValueAtTime() {}, setTargetAtTime() {}, cancelScheduledValues() {} };
  connect<T>(target: T): T {
    return target;
  }
  disconnect() {}
}

beforeEach(() => {
  FakeContext.next = {};
  FakeContext.made = [];
  vi.stubGlobal('AudioContext', FakeContext);
  for (const node of ['GainNode', 'AnalyserNode', 'WaveShaperNode', 'AudioWorkletNode'])
    vi.stubGlobal(node, FakeNode);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

function engine(options: EngineOptions = {}) {
  const states: Array<[EngineState, AudioFailure | null]> = [];
  const made = new AudioEngine(
    { state: (state, _message, failure) => void states.push([state, failure]) },
    options,
  );
  return { engine: made, states };
}
const host = (): NonNullable<EngineOptions['host']> =>
  ({ createContext: async () => new FakeContext() }) as never;

describe('a start that fails', () => {
  it('closes a late context without interrupting the next start', async () => {
    vi.useFakeTimers();
    const source = host();
    const late = new FakeContext();
    let finish!: (context: AudioContext) => void;
    source.createContext = () =>
      new Promise<AudioContext>(resolve => {
        finish = resolve;
      });
    const { engine: audio } = engine({ host: source });
    const start = audio.start();
    await vi.advanceTimersByTimeAsync(30_000);
    expect(await start).toBe(false);
    expect(audio.message).toMatch(/timed out/);
    source.createContext = host().createContext;
    expect(await audio.start()).toBe(true);
    finish(late as unknown as AudioContext);
    await vi.advanceTimersByTimeAsync(0);
    expect(late.state).toBe('closed');
    expect(audio.running).toBe(true);
    await audio.dispose();
  });
  it('says the rate the device gave when it is not 48 kHz', async () => {
    FakeContext.next = { sampleRate: 44100 };
    const { engine: audio, states } = engine();
    expect(await audio.start()).toBe(false);
    expect(states).toEqual([
      ['starting', null],
      ['error', { why: 'rate', rate: 44100 }],
    ]);
  });

  it('says the rate the host gave when it is not 48 kHz', async () => {
    FakeContext.next = { sampleRate: 96000 };
    const { engine: audio, states } = engine({ host: host() });
    expect(await audio.start()).toBe(false);
    expect(states.at(-1)).toEqual(['error', { why: 'rate', rate: 96000 }]);
  });

  it('says the audio did not begin to run', async () => {
    FakeContext.next = {
      resume: async () => {
        throw new Error('The device is busy.');
      },
    };
    const { engine: audio, states } = engine();
    expect(await audio.start()).toBe(false);
    expect(states.at(-1)).toEqual(['error', { why: 'resume' }]);
  });

  it("says the host's audio has not started when it was asked for, and nothing when den-kit only opened", async () => {
    vi.useFakeTimers();
    FakeContext.next = { resume: async () => {} };
    const { engine: audio, states } = engine({ host: host() });
    const opened = audio.start(false);
    await vi.advanceTimersByTimeAsync(3000);
    expect(await opened).toBe(false);
    expect(states.at(-1)).toEqual(['off', null]);
    const asked = audio.start();
    await vi.advanceTimersByTimeAsync(3000);
    expect(await asked).toBe(false);
    expect(states.at(-1)).toEqual(['error', { why: 'host' }]);
  });

  it('says something else went wrong when that is all it knows', async () => {
    vi.stubGlobal(
      'AudioContext',
      class {
        constructor() {
          throw new Error('No audio here.');
        }
      },
    );
    const { engine: audio, states } = engine();
    expect(await audio.start()).toBe(false);
    expect(states.at(-1)).toEqual(['error', { why: 'other' }]);
  });
});

describe('a sound that ran', () => {
  it('says the browser or the device suspended it, that resuming failed, and that it runs again', async () => {
    const { engine: audio, states } = engine();
    expect(await audio.start()).toBe(true);
    expect(states.at(-1)).toEqual(['running', null]);
    const ctx = FakeContext.made[0]!;
    ctx.becomes('suspended');
    expect(states.at(-1)).toEqual(['suspended', { why: 'interrupted' }]);
    ctx.resume = async () => {
      throw new Error('Not yet.');
    };
    expect(await audio.start()).toBe(false);
    expect(states.at(-1)).toEqual(['suspended', { why: 'resume' }]);
    ctx.becomes('running');
    expect(states.at(-1)).toEqual(['running', null]);
  });

  it('says the device closed', async () => {
    const { engine: audio, states } = engine();
    await audio.start();
    FakeContext.made[0]!.becomes('closed');
    expect(states.at(-1)).toEqual(['error', { why: 'closed' }]);
  });
});
