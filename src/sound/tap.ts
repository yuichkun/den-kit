// A copy of what the speakers get, in order and unchanged, for a recording. A processor in the audio thread
// (tap-processor.js) reads what a node plays and posts it to the page in pieces.
import processor from './tap-processor.js?raw';

/** A piece of what was played: its samples by channel (left, right), and when its first one was made. */
export interface Heard {
  channels: [Float32Array<ArrayBuffer>, Float32Array<ArrayBuffer>];
  /**
   * On the page's clock (performance.now): when the context made the sample, which is when what the page
   * showed and what the sound is belong together. How long the sound then takes to the speakers is the
   * listener's device's own, and is not counted in.
   */
  madeAt: number;
}

export interface Tap {
  /** Ends it; settles when the last piece has been given. Asked again, it settles with the first time. */
  stop(): Promise<void>;
}

/** How long the page waits for the last piece after it asked for it. */
const LAST_PIECE_MS = 500;

let url: string | null = null;
const prepared = new WeakSet<AudioContext>();

/**
 * Loads the processor into a context. A context takes it when it is made and not later: a host that runs
 * the audio may no longer load a module once its audio runs.
 */
export async function prepareTap(ctx: AudioContext): Promise<void> {
  url ??= URL.createObjectURL(new Blob([processor], { type: 'text/javascript' }));
  await ctx.audioWorklet.addModule(url);
  prepared.add(ctx);
}

/** Copies what `from` plays in `ctx`, from the next block of audio on, and gives each piece to `heard`. */
export function tap(ctx: AudioContext, from: AudioNode, heard: (piece: Heard) => void): Tap {
  if (!prepared.has(ctx)) throw new Error('den-kit cannot record its sound here.');
  const node = new AudioWorkletNode(ctx, 'den-kit-tap', {
    numberOfInputs: 1,
    numberOfOutputs: 1,
    channelCount: 2,
    channelCountMode: 'explicit',
  });
  // The context runs only the nodes that lead to its output, so the copy leads there too, silenced.
  const silence = new GainNode(ctx, { gain: 0 });
  from.connect(node);
  node.connect(silence).connect(ctx.destination);
  let last: (() => void) | null = null;
  node.port.onmessage = ({ data }: MessageEvent<TapMessage>) => {
    if (!data) return last?.();
    // The context is at `currentTime` now, so the piece began that much earlier than now.
    const madeAt = performance.now() - (ctx.currentTime - data.frame / ctx.sampleRate) * 1000;
    heard({ channels: [data.left, data.right], madeAt });
  };
  const end = async () => {
    // A context that no longer runs may not answer.
    await new Promise<void>(resolve => {
      last = resolve;
      setTimeout(resolve, LAST_PIECE_MS);
      node.port.postMessage(null);
    });
    node.port.onmessage = null;
    node.disconnect();
    silence.disconnect();
    try {
      from.disconnect(node);
    } catch {
      /* a closed context has let go of its nodes */
    }
  };
  let ending: Promise<void> | null = null;
  return { stop: () => (ending ??= end()) };
}

/** What the processor posts: a piece, or null after the last one. */
type TapMessage = {
  left: Float32Array<ArrayBuffer>;
  right: Float32Array<ArrayBuffer>;
  frame: number;
} | null;
