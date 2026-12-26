// Live audio: one 48 kHz AudioContext, compiled artifacts swapped in with a short
// crossfade, held notes re-sent and the audio input kept open across swaps, knob
// values applied as AudioParams that glide to a new value (PARAM_GLIDE_SECONDS) unless
// stepped, assets decoded and sent in chunks to the processor that reads them (no
// more on their way at once than its rings hold). The output plays at unity gain with
// optional clipping and health mute. Where a host runs the audio (EngineHost),
// nothing that needs the host's audio to run has a time limit.
// The context is replaced between works and for upkeep (shouldRotate): it cannot unload a module, and a
// disposed node's processor keeps running, and keeps its memory, until its context closes.
// The sound plays on in the old context, with its volume, health mute and input, until the
// next swap crossfades into the new one. While something listens to what the speakers get
// (`listen`), the context is not replaced for upkeep, so that what is heard has no gap.
import { withDeadline } from '../work/deadline.ts';
import { createNode, type CompiledProcessor, type UnworkletNode } from '@unworklet/core';
import { makeWorkletNamespaceFromMeta } from '@unworklet/core/worklet';
import type { Generated } from './codegen.ts';
import type { Artifact } from './compile/protocol.ts';
import { testSignal as testSignalData } from './analysis.ts';
import {
  ASSET_CHUNKS_IN_FLIGHT,
  MIN_ASSET_FRAMES,
  streamAudio,
  updatedAssets,
  bytesPayload,
  decodedAsset,
  type AssetLoad,
} from './assets.ts';

import { readOutput, type OutputSettings } from '../work/output.ts';
import { prepareTap, tap, type Heard, type Tap } from './tap.ts';

export type EngineState = 'off' | 'starting' | 'running' | 'suspended' | 'error';
/**
 * What an effect patch hears: test material, the audio input (`input`: the computer's, a microphone or a line in,
 * or the one the host passes in), or nothing.
 */
export type TestSignal = 'off' | 'chords' | 'drums' | 'noise' | 'guitar' | 'input';

/**
 * How long an AudioParam takes to move (95% of the way) to a new value. den-kit's own modules (Gain, Mul, Mix) use a value as it is,
 * so a value set at once would jump the sound in one sample and click.
 */
export const PARAM_GLIDE_SECONDS = 0.015;

/** The output stays silent after a bad signal (`onHealth`) until none has come for this long. */
const HEALTH_PAUSE_MS = 250;
const UNLOAD_FADE_MS = 30;

/** Share a slow connection among a few sounds at a time so individual downloads can finish. */
const SOUND_READS_AT_ONCE = 3;

export interface LoadInfo {
  values: Record<string, number>;
  voices: boolean;
  audioIn: boolean;
  probes: number;
  /** What each asset slot of the processor holds. */
  assets?: AssetLoad[];
}
type Node = UnworkletNode<unknown>;

// The hash names the source. Different workers can build different sounds from it.
function sameProcessor(a: Artifact, b: Artifact) {
  if (a === b) return true;
  if (
    a.hash !== b.hash ||
    a.processorName !== b.processorName ||
    a.moduleSource !== b.moduleSource ||
    a.wasm.byteLength !== b.wasm.byteLength
  )
    return false;
  const bytes = new Uint8Array(b.wasm);
  return new Uint8Array(a.wasm).every((byte, i) => byte === bytes[i]);
}

function sameValues(a: LoadInfo['values'], b: LoadInfo['values']) {
  return (
    Object.keys(a).length === Object.keys(b).length &&
    Object.entries(a).every(([name, value]) => b[name] === value)
  );
}

/**
 * What the safety stage makes of the patch. `heard`: `times` are when the output was last silenced, and three bad
 * signals within five seconds mute the patch. Those before `from` do not count: a loop whose gain is turned down can
 * run away a few times more, until the value has reached it. `muted`: silent until the patch changes.
 */
type Health = { is: 'heard'; times: number[]; from: number } | { is: 'muted' };

interface Loading {
  info: LoadInfo;
  live?: Live;
}

interface Live {
  node: Node;
  gain: GainNode;
  artifact: Artifact;
  info: LoadInfo;
  ctx: AudioContext;
  /** Its context's master gain: the volume and the health mute. */
  master: GainNode;
  /** Its context's input bus: what an effect hears goes in there. */
  input: GainNode;
  /** Cancel a read, or null while writing a decoded pair to this processor. */
  pending: Map<AssetLoad, (() => void) | null>;
  /** Replacements sent together restart together after the last acknowledgement. */
  batch: number;
  replacing: boolean;
  /** Pairs waiting for each decoding. All references to a sound share one read slot. */
  reading: Map<string, number>;
  inFlight: number;
  renderDeadline: number;
  waiting: Array<() => void>;
}

/** Why the sound does not run: what went wrong when den-kit started it, or what stopped it. */
export type AudioFailure =
  /** The device, or the host, gave audio at this rate instead of 48 kHz. */
  | { why: 'rate'; rate: number }
  /** The audio did not begin to run in time. */
  | { why: 'resume' }
  /** The host's audio has not started. */
  | { why: 'host' }
  /** The browser or the device suspended the audio, or the device closed. */
  | { why: 'interrupted' | 'closed' }
  | { why: 'other' };

class StartError extends Error {
  readonly failure: AudioFailure;
  constructor(message: string, failure: AudioFailure) {
    super(message);
    this.failure = failure;
  }
}
const failureOf = (error: unknown): AudioFailure =>
  error instanceof StartError ? error.failure : { why: 'other' };
/** Tells a resume that failed apart from whatever else stops a start. */
const resumed = (waiting: Promise<void>) =>
  waiting.catch((error: unknown) => {
    throw new StartError((error as Error).message || String(error), { why: 'resume' });
  });

export interface EngineEvents {
  /** `failure`: why the sound does not run, when the state is one den-kit did not ask for. */
  state?: (state: EngineState, message: string, failure: AudioFailure | null) => void;
  health?: (message: string, muted: boolean) => void;
  /** The output was stopped by `panic`, or sounds again. */
  stopped?: (stopped: boolean) => void;
  error?: (message: string) => void;
  /** The context a start left waiting has begun to run: a start now succeeds. */
  startable?: () => void;
}

/** One call of `listen`: who gets the copy, and who is told when it is lost. Each call has its own. */
interface Listener {
  heard: (piece: Heard) => void;
  lost: () => void;
}

/** A host that runs the sound inside its own audio (src/host, HostAudio): it makes the contexts and passes the audio input in. */
export interface EngineHost {
  createContext(options: AudioContextOptions): AudioContext | Promise<AudioContext>;
  openInput(): Promise<MediaStream>;
}

export interface EngineOptions {
  output?: OutputSettings;
  /** Rotate the AudioContext after this many module registrations (Web Audio cannot unload modules). */
  rotateAfter?: number;
  /** Rotate the AudioContext after this many nodes were made in it, or after half as many while the sound is quiet. */
  rotateAfterNodes?: number;
  crossfadeMs?: number;
  /** The host that runs the audio, or null when the sound plays through the computer's devices. */
  host?: EngineHost | null;
}

const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
function timeout<T>(promise: Promise<T>, ms: number, message: string): Promise<T> {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(message)), ms);
    promise.then(
      v => {
        clearTimeout(t);
        resolve(v);
      },
      e => {
        clearTimeout(t);
        reject(e);
      },
    );
  });
}

const OFF = 'Audio is off. It starts on the first click or key press.';

/** The processor of a load could not be made, as when the context has no memory left for another one. */
class NodeFailure extends Error {}

export class AudioEngine {
  state: EngineState = 'off';
  message = OFF;
  ctx: AudioContext | null = null;
  master: GainNode | null = null;
  rawAnalyser: AnalyserNode | null = null;
  outAnalyser: AnalyserNode | null = null;
  probeAnalysers: AnalyserNode[] = [];
  volume = 1;
  private output: OutputSettings;
  /** Each sounding master's bypass and clip paths, including contexts still fading out. */
  private paths = new WeakMap<GainNode, { analyser: AnalyserNode; clipper: WaveShaperNode }>();
  readonly stats = {
    created: 0,
    disposed: 0,
    registrations: 0,
    rotations: 0,
    swaps: 0,
    healthEvents: 0,
  };
  private current: Live | null = null;
  private fading: Live[] = [];
  /** Each press still down, per note, oldest first: its velocity, and where it came from (a MIDI input), if known. */
  private held = new Map<number, Array<{ velocity: number; source?: string }>>();
  private urls = new Map<string, { moduleUrl: string; wasmUrl: string; artifact: Artifact }>();
  private testSignal: TestSignal = 'chords';
  private inputBus: GainNode | null = null;
  private inputTimer: ReturnType<typeof setInterval> | null = null;
  private inputSources: AudioScheduledSourceNode[] = [];
  private liveInput: { stream: MediaStream; source: MediaStreamAudioSourceNode } | null = null;
  /** The context the audio input is open in, or is being opened for. */
  private liveInputFor: AudioContext | null = null;
  /** Goes up each time the audio input is opened or let go of: an opening that finishes after that is dropped. */
  private liveInputSerial = 0;
  private guitar: AudioBuffer | null = null;
  private audition: { is: 'waiting' | 'playing'; finish: (error?: string) => void } | null = null;
  private phraseTimers: Array<ReturnType<typeof setTimeout>> = [];
  private health: Health = { is: 'heard', times: [], from: 0 };
  /** The newest load owns its values and slots even before its processor exists. */
  private loading: Loading | null = null;
  /** A stopped node waiting for a fresh compile receives no notes, values or assets. */
  private stopped: boolean | { waiting: Live } = false;
  private workEnded = false;
  /** Nodes made in the context, disposed or not: a disposed node's processor runs until the context closes. */
  private made = 0;
  /** The context being replaced: loads wait for it, so that one replacement serves them all. */
  private rotating: Promise<void> | null = null;
  /** Where a host runs the audio: a context it made that does not run yet. The next start goes on with it. */
  private unstarted: AudioContext | null = null;
  /** Who gets a copy of what the speakers get (`listen`), and the tap in the current context that makes it. */
  private listening: { to: Listener; tap: Tap } | null = null;
  /** Assets on their way to a processor, and an audio input being opened. */
  private unsettled = new Set<Promise<void>>();
  private readonly options: Required<Omit<EngineOptions, 'output'>>;
  private readonly events: EngineEvents;

  constructor(events: EngineEvents = {}, options: EngineOptions = {}) {
    this.events = events;
    this.options = {
      rotateAfter: options.rotateAfter ?? 40,
      rotateAfterNodes: options.rotateAfterNodes ?? 16,
      crossfadeMs: options.crossfadeMs ?? 30,
      host: options.host ?? null,
    };
    this.output = readOutput(options.output);
  }

  private setState(state: EngineState, message: string, failure: AudioFailure | null = null) {
    this.state = state;
    this.message = message;
    if (state === 'running') this.retireWork();
    this.events.state?.(state, message, failure);
  }

  /**
   * Safe to call repeatedly. Must be called from a user gesture, except where a host runs the audio: there it is
   * also called as den-kit opens, with `asked` false. A host's context that does not run yet is not a failure:
   * den-kit goes back to waiting for a click, keeps the context, and says when it begins to run (`startable`).
   */
  async start(asked = true): Promise<boolean> {
    if (this.ctx && this.ctx.state === 'running') return true;
    if (this.ctx && this.ctx.state === 'suspended') {
      try {
        await timeout(this.ctx.resume(), 3000, 'Audio did not resume.');
        this.setState('running', 'Audio running.');
        return true;
      } catch (e) {
        this.setState('suspended', `Audio is suspended: ${(e as Error).message} Click to retry.`, {
          why: 'resume',
        });
        return false;
      }
    }
    this.setState('starting', 'Starting audio…');
    try {
      const kept = this.unstarted?.state === 'closed' ? null : this.unstarted;
      const ctx = kept ?? (await this.makeContext());
      if (!this.options.host) {
        await resumed(
          timeout(ctx.resume(), 3000, 'Audio did not resume (the browser may need a click).'),
        );
      } else {
        await Promise.race([ctx.resume().catch(() => {}), wait(3000)]);
        if (ctx.state !== 'running') {
          if (this.unstarted !== ctx) {
            this.unstarted = ctx;
            ctx.addEventListener('statechange', () => {
              if (this.unstarted === ctx && ctx.state === 'running') this.events.startable?.();
            });
          }
          if (asked) this.setState('error', "The host's audio has not started.", { why: 'host' });
          else this.setState('off', OFF);
          return false;
        }
        this.unstarted = null;
      }
      this.attachContext(ctx);
      return this.running;
    } catch (e) {
      this.setState(
        'error',
        e instanceof Error && e.name === 'TimeoutError'
          ? 'Starting audio timed out. Check the audio device and try again.'
          : (e as Error).message || String(e),
        failureOf(e),
      );
      return false;
    }
  }

  /** A 48 kHz context, from the host where it runs the audio; not yet asked to run. */
  private async makeContext(): Promise<AudioContext> {
    const options: AudioContextOptions = { sampleRate: 48000, latencyHint: 'interactive' };
    const host = this.options.host;
    const ctx = host
      ? await withDeadline(30_000, async signal => {
          const made = await host.createContext(options);
          if (signal.aborted) void made.close().catch(() => {});
          return made;
        })
      : new AudioContext(options);
    if (ctx.sampleRate !== 48000) {
      void ctx.close().catch(() => {});
      throw new StartError(
        host
          ? `den-kit needs a 48 kHz AudioContext; the host gave ${ctx.sampleRate} Hz.`
          : `den-kit needs a 48 kHz AudioContext; this device gave ${ctx.sampleRate} Hz. Set your audio output to 48 kHz and reload.`,
        { why: 'rate', rate: ctx.sampleRate },
      );
    }
    // Without the tap the sound plays as it does with it; only `listen` cannot work.
    await withDeadline(15_000, () => prepareTap(ctx)).catch(() => {
      this.events.error?.('Could not prepare audio recording. Reopen den-kit to try again.');
    });
    return ctx;
  }

  private attachContext(ctx: AudioContext) {
    if (this.audition?.is === 'playing') this.stopPreview();
    this.ctx = ctx;
    this.urls.clear();
    this.workEnded = false;
    this.stats.registrations = 0;
    this.made = 0;
    this.rawAnalyser = new AnalyserNode(ctx, { fftSize: 2048 });
    this.master = new GainNode(ctx, { gain: this.stopped || this.healthMuted ? 0 : this.volume });
    this.outAnalyser = new AnalyserNode(ctx, { fftSize: 2048 });
    this.rawAnalyser.connect(this.master);
    // The curve has a point at each clipping threshold so interpolation preserves every level between them.
    const curve = Float32Array.from({ length: 101 }, (_, i) =>
      Math.max(-0.98, Math.min(0.98, (i - 50) / 50)),
    );
    const clipper = new WaveShaperNode(ctx, { curve, oversample: 'none' });
    this.paths.set(this.master, { analyser: this.outAnalyser, clipper });
    clipper.connect(this.outAnalyser);
    this.master.connect(this.output.clip ? clipper : this.outAnalyser);
    this.outAnalyser.connect(ctx.destination);
    if (this.listening) {
      // The tap of the context before this one has given its last piece (rotate): the copy goes on here.
      const { to } = this.listening;
      try {
        this.listening = { to, tap: tap(ctx, this.outAnalyser, to.heard) };
      } catch {
        this.listening = null;
        to.lost();
      }
    }
    this.inputBus = new GainNode(ctx, { gain: 0 });
    const syncState = () => {
      if (this.ctx !== ctx) return;
      if (ctx.state !== 'running') this.stopPreview();
      if (ctx.state === 'suspended' || (ctx.state as string) === 'interrupted')
        this.setState(
          'suspended',
          'Audio was suspended by the browser or device. Click anywhere or press a key to resume.',
          { why: 'interrupted' },
        );
      else if (ctx.state === 'running' && this.state !== 'running')
        this.setState('running', 'Audio running.');
      else if (ctx.state === 'closed' && this.ctx === ctx)
        this.setState('error', 'Audio device closed.', { why: 'closed' });
    };
    ctx.onstatechange = syncState;
    // The old context may have stopped while this one was starting.
    syncState();
  }

  /**
   * A copy of what the speakers get from now on, in order and unchanged: `heard` gets it piece by piece. The
   * function it returns ends the copy, and settles when the last piece has been given, however often it is
   * called. Where a load is tried again in a new context, the copy is of the old context to its last piece
   * and then of the new one. `lost` is called when the copy ends by itself, because the new context cannot
   * be listened to.
   * Throws when audio is not running, when something listens already, when the context cannot be listened
   * to, or while a sound still plays in a context that is being replaced: the copy would be without it.
   */
  listen(heard: (piece: Heard) => void, lost: () => void): () => Promise<void> {
    const ctx = this.ctx;
    if (!ctx || !this.outAnalyser || !this.running) throw new Error('Audio is not running.');
    if (this.listening) throw new Error('The sound is already being recorded.');
    if (this.rotating || [this.current, ...this.fading].some(live => live && live.ctx !== ctx))
      throw new Error('The sound is being loaded again. Try again in a moment.');
    const to: Listener = { heard, lost };
    this.listening = { to, tap: tap(ctx, this.outAnalyser, heard) };
    let ended: Promise<void> | null = null;
    const end = async () => {
      const current = this.listening;
      // The copy may have ended by itself, and something else may listen by now.
      if (current?.to !== to) return;
      this.listening = null;
      await current.tap.stop();
    };
    return () => (ended ??= end());
  }

  get running() {
    // A suspend can take effect before the browser delivers its statechange event.
    return this.state === 'running' && this.ctx?.state === 'running';
  }
  get hasNode() {
    return !!this.current;
  }
  get currentHash() {
    return this.current?.artifact.hash ?? null;
  }

  /**
   * Swap in a compiled artifact. Keeps the previous sound if anything fails. A processor that cannot be made in a
   * context that made others is tried once more in a new context: the disposed ones may hold what it needs.
   */
  async load(artifact: Artifact, info: LoadInfo): Promise<void> {
    // A newly opened work can resume the same sound once its own compile agrees.
    if (
      typeof this.stopped === 'object' &&
      this.stopped.waiting.ctx === this.ctx &&
      !info.assets?.length &&
      !this.rotating &&
      sameValues(this.stopped.waiting.info.values, info.values) &&
      sameProcessor(this.stopped.waiting.artifact, artifact)
    ) {
      this.loading = null;
      this.current = this.stopped.waiting;
      this.workEnded = false;
      this.stopped = true;
      // Cancel any glide still on its way to the initial value before unmuting.
      for (const [name, value] of Object.entries(info.values)) this.setParam(name, value, true);
      this.applyTestSignal();
      this.resume();
      return;
    }
    this.discardWaiting();
    const load: Loading = { info: { ...info } };
    this.loading = load;
    try {
      await this.swapIn(artifact, load, false);
    } catch (error) {
      // Only while it is still the newest load: a newer load or an unload has the last word.
      if (!(error instanceof NodeFailure) || this.made < 2 || load !== this.loading) throw error;
      await this.swapIn(artifact, load, true);
    } finally {
      if (this.loading === load) this.loading = null;
    }
  }

  /**
   * Whether a load replaces the context before it makes its node (see the top of the file). Past half the node limit
   * it waits for a quiet moment, so that the context is seldom replaced while someone plays.
   */
  private shouldRotate(artifact: Artifact): boolean {
    if (this.workEnded) return true;
    const registered = this.urls.get(artifact.hash);
    // A context cannot replace a processor registered under the same name.
    if (registered && !sameProcessor(registered.artifact, artifact)) return true;
    if (this.listening) return false;
    if (this.stats.registrations >= this.options.rotateAfter && !registered) return true;
    const limit = this.options.rotateAfterNodes;
    return this.made >= limit || (this.made >= limit / 2 && this.quiet());
  }

  /** No key is down, no phrase plays, and the speakers get silence. */
  private quiet(): boolean {
    if (this.held.size || this.phraseTimers.length) return false;
    const analyser = this.outAnalyser;
    if (!analyser) return true;
    const data = new Float32Array(analyser.fftSize);
    analyser.getFloatTimeDomainData(data);
    return data.every(sample => Math.abs(sample) < 1e-3);
  }

  private async swapIn(artifact: Artifact, load: Loading, fresh: boolean): Promise<void> {
    if (!this.ctx || !this.master) throw new Error('Audio is not running.');
    const { info } = load;
    if (!this.rotating && (fresh || this.shouldRotate(artifact)))
      void this.ensureContextReplacement(!fresh);
    if (this.rotating) await this.rotating;
    if (load !== this.loading || !this.ctx || !this.master || !this.inputBus) return; // a newer load won, or the engine was let go of
    const hosted = !!this.options.host;
    const ctx = this.ctx;
    const master = this.master;
    const input = this.inputBus;
    let urls = this.urls.get(artifact.hash);
    if (!urls) {
      urls = {
        artifact,
        moduleUrl: URL.createObjectURL(
          new Blob([artifact.moduleSource], { type: 'text/javascript' }),
        ),
        wasmUrl: URL.createObjectURL(new Blob([artifact.wasm], { type: 'application/wasm' })),
      };
      this.urls.set(artifact.hash, urls);
      this.stats.registrations++;
    }
    const processor = {
      worklet: {
        ...makeWorkletNamespaceFromMeta(artifact.meta),
        moduleUrl: urls.moduleUrl,
        wasmUrl: urls.wasmUrl,
        processorName: artifact.processorName,
        displayName: 'den-kit patch',
        bakedSampleRate: artifact.sampleRate,
      },
    } as unknown as CompiledProcessor<unknown>;
    this.made++;
    const pending = createNode(ctx, processor, { initial: info.values });
    pending.then(
      node => {
        if (load !== this.loading || this.ctx !== ctx) {
          node.dispose();
          this.stats.disposed++;
        }
      },
      () => {},
    );
    const node = (await (
      hosted ? pending : timeout(pending, 15000, 'The audio worklet did not become ready in 15 s.')
    ).catch(error => {
      // A newer load won, or the engine was let go of: what failed is no longer wanted.
      if (load !== this.loading || this.ctx !== ctx) return null;
      throw new NodeFailure(error instanceof Error ? error.message : String(error));
    })) as Node | null;
    if (!node) return;
    this.stats.created++;
    if (load !== this.loading || this.ctx !== ctx) return; // a newer load won; the late node was disposed above
    const gain = new GainNode(ctx, { gain: 0 });
    if (!Object.hasOwn(node.outputs, 'main')) {
      node.dispose();
      this.stats.disposed++;
      throw new Error('The patch has no main output.');
    }
    const live: Live = {
      node,
      gain,
      artifact,
      info,
      ctx,
      master,
      input,
      pending: new Map(),
      batch: 0,
      replacing: false,
      reading: new Map(),
      inFlight: 0,
      renderDeadline: 0,
      waiting: [],
    };
    load.live = live;
    node.outputs.main!.connect(gain);
    gain.connect(this.rawAnalyser!);
    if (info.audioIn && node.inputs.main) input.connect(node.inputs.main);
    node.onError(event => {
      if (event.code !== 'sab-unavailable')
        this.events.error?.('message' in event ? String(event.message) : JSON.stringify(event));
    });
    // The sounding node and the one being swapped in count (a patch can run away within its first
    // render quanta, before it becomes current); a runaway node that is fading out must not mute its replacement.
    if (node.events.kitHealth)
      node.events.kitHealth.on(() => {
        if (this.current?.node === node || this.loading?.live === live) this.onHealth();
      });
    node.events.kitAssetAck?.on(data => {
      const { chunks } = data as unknown as { chunks: number };
      live.inFlight = Math.max(0, live.inFlight - chunks);
      if (this.loading === load) live.renderDeadline = performance.now() + 3000;
      this.wakeTransfers(live);
    });
    // A muted gain does not keep an early one-shot out of the patch's delay lines.
    node.events.kitStartSamplers?.emit({ value: 0 } as never);
    for (const [name, value] of Object.entries(info.values))
      this.applyParam(live, name, value, true);
    this.sendAssets(live, info.assets ?? []);

    // A negative rate starts from the last frame. Wait for every chunk, then
    // let the processor render silently before starting the Samplers together.
    let rendered: { at: number; assets: LoadInfo['assets'] } | undefined;
    for (;;) {
      const wanted = this.loading === load && this.ctx === ctx;
      if (wanted && !live.pending.size && !live.inFlight) {
        if (!rendered || rendered.assets !== info.assets) {
          rendered = { at: ctx.currentTime + 256 / ctx.sampleRate, assets: info.assets };
          live.renderDeadline = performance.now() + 3000;
        }
        // A host can install a sound while stopped. A suspended browser load must be retryable.
        if (ctx.state === 'running' ? ctx.currentTime >= rendered.at : hosted) break;
      }
      // A read has its own deadline. Time the device only while waiting for audio to render.
      const late =
        (live.inFlight > 0 || !live.pending.size) && performance.now() >= live.renderDeadline;
      if (!wanted || ctx.state !== 'running' || (late && !hosted)) {
        if (this.loading === load) this.loading = null;
        this.wakeTransfers(live);
        if (info.audioIn && node.inputs.main) input.disconnect(node.inputs.main);
        node.dispose();
        gain.disconnect();
        this.stats.disposed++;
        if (wanted && ctx.state === 'running')
          throw new Error('The audio device did not start rendering.');
        return;
      }
      await wait(late ? 50 : 4);
    }
    node.events.kitStartSamplers?.emit({ value: 1 } as never);
    this.attachProbes(node, info.probes);
    const now = ctx.currentTime,
      fade = this.options.crossfadeMs / 1000;
    gain.gain.setValueAtTime(0, now);
    gain.gain.linearRampToValueAtTime(1, now + fade);
    const previous = this.current;
    this.current = live;
    this.loading = null;
    this.wakeTransfers(live);
    if (previous) this.wakeTransfers(previous);
    // Send held notes once the new node has started, including keys pressed while it was loading.
    if (info.voices)
      for (const [note, presses] of this.held)
        for (const { velocity } of presses)
          node.midi.midi?.send({ type: 'noteOn', channel: 0, note, velocity } as never);
    this.stats.swaps++;
    this.retryAfterChange(); // a new patch gets a fresh chance if the old one had to be muted
    this.resume(); // a new patch is heard
    if (previous) {
      // In the context this one replaced, if it was replaced: each context has its own time.
      const then = previous.ctx.currentTime;
      previous.gain.gain.cancelScheduledValues(then);
      previous.gain.gain.setValueAtTime(previous.gain.gain.value, then);
      previous.gain.gain.linearRampToValueAtTime(0, then + fade);
      this.fading.push(previous);
      setTimeout(() => this.retire(previous), this.options.crossfadeMs + 40);
    }
    // At most two nodes alive: retire anything older immediately.
    while (this.fading.length > (previous ? 1 : 0)) this.retire(this.fading[0]!);
    this.applyTestSignal();
  }

  private retire(live: Live) {
    const i = this.fading.indexOf(live);
    if (i < 0) return;
    this.fading.splice(i, 1);
    this.wakeTransfers(live);
    try {
      live.node.outputs.main?.disconnect();
    } catch {
      /* ok */
    }
    try {
      live.gain.disconnect();
    } catch {
      /* ok */
    }
    try {
      if (live.node.inputs.main) live.input.disconnect(live.node.inputs.main);
    } catch {
      /* ok */
    }
    live.node.dispose();
    this.stats.disposed++;
    // A replaced context closes with the last of its sound (this one may still be `current`, as on dispose).
    if (
      live.ctx !== this.ctx &&
      ![this.current, ...this.fading].some(l => l && l !== live && l.ctx === live.ctx)
    )
      void live.ctx.close().catch(() => {});
  }

  private discardWaiting() {
    if (typeof this.stopped !== 'object') return;
    const { waiting } = this.stopped;
    this.stopped = true;
    this.fading.push(waiting);
    this.retire(waiting);
  }

  /** Stop waiting for a matching compile without interrupting a sound that is playing or loading. */
  cancelResume() {
    if (typeof this.stopped !== 'object') return;
    this.discardWaiting();
    this.retireWork();
  }

  /** Drop pending loads. Replace the work's context before the next sound starts, even after an empty patch. */
  unload(nextWork?: Pick<Generated, 'hash' | 'codeboxes'>) {
    if (nextWork && this.urls.size) this.workEnded = true;
    this.loading = null;
    this.discardWaiting();
    if (nextWork) this.stopPreview();
    this.dropCurrent(nextWork);
    this.retireWork();
  }

  /** Empty or invalid works may never load a sound. Retire the old processors when audio runs. */
  private retireWork() {
    if (this.workEnded && this.running && typeof this.stopped !== 'object')
      this.settling(this.ensureContextReplacement(false));
  }

  private dropCurrent(nextWork?: Pick<Generated, 'hash' | 'codeboxes'>) {
    if (!this.current) return;
    const live = this.current;
    this.current = null;
    this.wakeTransfers(live);
    if (this.stopped) {
      // No fade needed. Never let a note for the next work reopen the stopped one.
      // Only the same stopped built-in patch with no other processors in its context may resume.
      if (
        nextWork &&
        live.artifact.hash === nextWork.hash &&
        this.made === 1 &&
        !Object.keys(nextWork.codeboxes).length &&
        !live.info.assets?.length
      )
        this.stopped = { waiting: live };
      else this.fading.push(live);
      while (this.fading.length) this.retire(this.fading[0]!);
      this.applyTestSignal();
      return;
    }
    this.fading.push(live);
    const now = live.ctx.currentTime;
    live.gain.gain.cancelScheduledValues(now);
    live.gain.gain.setValueAtTime(live.gain.gain.value, now);
    live.gain.gain.linearRampToValueAtTime(0, now + UNLOAD_FADE_MS / 1000);
    setTimeout(() => this.retire(live), 80);
    this.applyTestSignal(); // no sound left to hear the test input: it stops
  }

  /** The patch and an Assets preview can need the new context at the same time. */
  private ensureContextReplacement(handOver: boolean) {
    this.rotating ??= this.rotate(handOver).finally(() => {
      this.rotating = null;
    });
    return this.rotating;
  }

  /**
   * Replace the context. Handing over, the sound plays on in the old one until the next swap crossfades into the new
   * one (the audio input moves over with it), and the old one closes once its last node is retired. Otherwise the old
   * one closes first, to free what its processors hold.
   */
  private async rotate(handOver: boolean) {
    const old = this.ctx;
    if (this.workEnded && this.fading.length) {
      await wait(UNLOAD_FADE_MS);
      if (this.ctx !== old) return;
    }
    this.stats.rotations++;
    const ctx = await this.makeContext();
    try {
      await (this.options.host
        ? ctx.resume()
        : timeout(ctx.resume(), 3000, 'Audio did not resume after rotating the audio context.'));
    } catch (error) {
      await ctx.close().catch(() => {});
      throw error;
    }
    // What the old context played is given to its end before the copy goes on in the new one (`listen`).
    if (this.listening) await this.listening.tap.stop();
    // Let go of meanwhile (dispose): the new context has no use.
    if (this.ctx !== old) {
      await ctx.close().catch(() => {});
      return;
    }
    for (const live of Array.from(this.fading)) this.retire(live);
    if (this.current && !handOver) {
      const live = this.current;
      this.current = null;
      this.fading.push(live);
      this.retire(live);
    }
    for (const { moduleUrl, wasmUrl } of this.urls.values()) {
      URL.revokeObjectURL(moduleUrl);
      URL.revokeObjectURL(wasmUrl);
    }
    if (!this.current) this.stopTestSignal();
    this.attachContext(ctx);
    if (this.current?.ctx !== old) await old?.close().catch(() => {});
  }

  /** A new value for an AudioParam: `stepped` sets it at once, anything else glides to it. */
  setParam(name: string, value: number, stepped = false) {
    this.retryAfterChange();
    if (this.current) {
      for (const live of [this.current, ...this.fading])
        this.applyParam(live, name, value, stepped);
      this.current.info.values[name] = value;
    }
    if (this.loading) {
      this.loading.info.values[name] = value;
      // The incoming node is silent. It needs the latest gates and rates before the common start.
      if (this.loading.live) this.applyParam(this.loading.live, name, value, true);
    }
  }
  private applyParam(live: Live, name: string, value: number, stepped: boolean) {
    const param = live.node.params[name];
    if (!param) return;
    const v = Math.fround(Math.max(param.minValue, Math.min(param.maxValue, value)));
    const now = live.ctx.currentTime;
    if (stepped) {
      param.cancelScheduledValues(now);
      param.setValueAtTime(v, now);
      return;
    }
    // setTargetAtTime starts from wherever the param is, even partway through an earlier glide (a drag sends a value
    // every frame). Anchoring a ramp at `param.value` instead jumps for a sample: `value` lags the audio thread.
    param.setTargetAtTime(v, now, PARAM_GLIDE_SECONDS / 3);
  }

  /** What the asset slots should hold now: anything that changed is decoded and sent, without recompiling. */
  setAssets(loads: AssetLoad[]) {
    const update = (info: LoadInfo, live?: Live) => {
      if (!info.assets) return;
      const before = info.assets;
      const next = updatedAssets(before, loads);
      const changed = next.filter((slot, i) => slot !== before[i]);
      if (!changed.length) return;
      info.assets = next;
      if (live) {
        this.wakeTransfers(live);
        this.sendAssets(live, changed);
      }
    };
    if (this.current) update(this.current.info, this.current);
    if (this.loading) update(this.loading.info, this.loading.live);
  }

  private settling(work: Promise<void>) {
    const done = () => this.unsettled.delete(work);
    this.unsettled.add(work);
    work.then(done, done);
  }

  /** Resolves once work changes, asset transfers and audio input setup have settled. */
  async settled(): Promise<void> {
    while (this.unsettled.size) await Promise.allSettled(this.unsettled);
  }

  /** Samplers can share a decoding. Each processor owns its slot pairs and cancels only superseded transfers. */
  private sendAssets(live: Live, loads: AssetLoad[]) {
    const events = live.node.events as unknown as Record<string, { emit?: (p: unknown) => void }>;
    const used = () => this.current === live || this.loading?.live === live;
    for (let i = 0; i < loads.length; i++) {
      const load = loads[i]!;
      const next = loads[i + 1];
      const pair =
        load.kind === 'left' && next?.kind === 'right' && next.key === load.key
          ? [load, loads[++i]!]
          : [load];
      const due = pair.filter(l => events[l.event]?.emit);
      if (!due.length) continue;
      const current = () => used() && live.info.assets?.includes(load);
      const send = async () => {
        if (load.kind === 'bytes') {
          const bytes = load.key ? await withDeadline(90_000, load.read).catch(() => null) : null;
          if (current()) {
            if (load.key) load.report?.(!!bytes);
            events[load.event]!.emit!(bytesPayload(bytes));
          }
          return;
        }
        const { key } = load;
        let audio = null;
        if (key) {
          const cancelled = new Promise<null>(resolve =>
            live.pending.set(load, () => resolve(null)),
          );
          const { reading } = live;
          // Join the same decoding even at the limit so a single edit cannot split its Samplers.
          while (current() && !reading.has(key) && reading.size >= SOUND_READS_AT_ONCE)
            await new Promise<void>(resolve => live.waiting.push(resolve));
          if (!current()) return;
          reading.set(key, (reading.get(key) ?? 0) + 1);
          try {
            audio = await Promise.race([
              decodedAsset(key, load.read, live.ctx.sampleRate),
              cancelled,
            ]);
          } finally {
            const remaining = reading.get(key)! - 1;
            if (remaining) reading.set(key, remaining);
            else {
              reading.delete(key);
              this.wakeTransfers(live);
            }
          }
          if (!current()) return;
          load.report?.(!!audio);
        }
        // Assign the batch when the data is ready. A slow unrelated read can finish in a later batch.
        live.pending.set(load, null);
        const batch = this.current === live ? live.batch + 1 : 0;
        const streams = due.map(l =>
          streamAudio(
            audio ?? null,
            l.kind as 'left' | 'right',
            l.capacity ?? MIN_ASSET_FRAMES,
            batch,
          ),
        );
        while (current()) {
          const chunks = streams.map(s => s.next());
          if (chunks.every(c => c.done)) break;
          // Reserve room in the same turn, even when several transfers wake on one ack.
          while (current() && live.inFlight + due.length > ASSET_CHUNKS_IN_FLIGHT)
            await new Promise<void>(resolve => live.waiting.push(resolve));
          if (!current()) break;
          chunks.forEach((chunk, index) => {
            if (chunk.done) return;
            if (!live.inFlight) live.renderDeadline = performance.now() + 3000;
            live.inFlight++;
            try {
              events[due[index]!.event]!.emit!(chunk.value);
              if (chunk.value.batch > 0) live.replacing = true;
            } catch (error) {
              live.inFlight--;
              throw error;
            }
          });
          // Give every other ready sound a turn before sending this one's next pair.
          await Promise.resolve();
        }
      };
      this.settling(
        send()
          .catch(error => {
            this.events.error?.(`Could not read an asset: ${(error as Error).message}`);
          })
          .finally(() => {
            live.pending.delete(load);
            this.releaseAssets(live);
          }),
      );
    }
  }

  private releaseAssets(live: Live) {
    if (!live.replacing || live.inFlight || this.current !== live) return;
    for (const cancel of live.pending.values()) if (!cancel) return;
    live.replacing = false;
    live.node.events.kitAssetsReady?.emit({ batch: ++live.batch } as never);
  }

  private wakeTransfers(live: Live) {
    for (const [load, cancel] of live.pending)
      if (
        (this.current !== live && this.loading?.live !== live) ||
        !live.info.assets?.includes(load)
      ) {
        live.pending.delete(load);
        cancel?.();
      }
    this.releaseAssets(live);
    for (const wake of live.waiting.splice(0)) wake();
  }

  /**
   * Audition one file through volume, mute and clipping, without feeding the patch,
   * touching its inputs or holding decoded samples. Only the engine plays this element.
   */
  preview(url: string, done: (error?: string) => void) {
    this.stopPreview();
    if (!this.ctx || !this.master || !this.running || this.healthMuted || this.stopped) {
      done('Sound is stopped or muted. Resume sound to preview this file.');
      return;
    }
    if (this.workEnded || this.rotating) {
      // The patch may still be compiling, or there may be no patch to load.
      const cancel = (error?: string) => {
        if (this.audition?.finish !== cancel) return;
        this.audition = null;
        done(error);
      };
      this.audition = { is: 'waiting', finish: cancel };
      void this.ensureContextReplacement(true).then(
        () => {
          if (this.audition?.finish !== cancel) return;
          this.audition = null;
          this.preview(url, done);
        },
        () => cancel('Could not preview this sound.'),
      );
      return;
    }
    const audio = new Audio();
    const source = this.ctx.createMediaElementSource(audio);
    source.connect(this.master);
    const finish = (error?: string) => {
      // An old play() can reject after a stop or a switch to a new preview.
      if (this.audition?.finish !== finish) return;
      this.audition = null;
      audio.onended = audio.onerror = null;
      audio.pause();
      audio.removeAttribute('src');
      audio.load();
      source.disconnect();
      done(error);
    };
    this.audition = { is: 'playing', finish };
    audio.onended = () => finish();
    const failed = () => finish('Could not preview this sound.');
    audio.onerror = failed;
    audio.src = url;
    void audio.play().catch(failed);
  }

  stopPreview() {
    this.audition?.finish();
  }

  setOutput(output: OutputSettings) {
    const previous = this.output;
    this.output = { ...output };
    if (output.clip !== previous.clip)
      for (const { master } of this.masters()) {
        const { clipper, analyser } = this.paths.get(master)!;
        master.disconnect(previous.clip ? clipper : analyser);
        master.connect(output.clip ? clipper : analyser);
      }
    if (!previous.mute && output.mute) {
      // A continuous bad signal reported only its first sample while muting was off.
      for (const node of new Set([this.current?.node, this.loading?.live?.node]))
        node?.events.kitCheckHealth?.emit({ value: 1 } as never);
    }
    if (previous.mute && !output.mute) {
      this.retryAfterChange();
      this.setVolume(this.volume);
    }
  }

  private get healthMuted() {
    return this.health.is === 'muted';
  }

  setVolume(volume: number) {
    this.volume = Math.max(0, Math.min(1, volume));
    if (this.healthMuted || this.stopped) return;
    for (const { master, ctx } of this.masters())
      master.gain.setTargetAtTime(this.volume, ctx.currentTime, 0.01);
  }

  /** The master gain of each context that sounds: this one's, and a replaced one's while its sound plays on. */
  private masters(): Array<{ master: GainNode; ctx: AudioContext }> {
    const masters = new Map<GainNode, AudioContext>();
    if (this.master && this.ctx) masters.set(this.master, this.ctx);
    for (const live of [this.current, ...this.fading]) if (live) masters.set(live.master, live.ctx);
    return Array.from(masters, ([master, ctx]) => ({ master, ctx }));
  }

  // A note held from two places at once (a computer key and a click, two MIDI devices) is two presses, each with
  // its own note-on and note-off: the patch's voices pair each note-off with the oldest press of that note.
  // A note-off ends a press from its own source only (a MIDI input, or none for the on-screen and computer keys).
  noteOn(note: number, velocity = 100, source?: string) {
    if (note < 0 || note > 127) return;
    this.held.set(note, [...(this.held.get(note) ?? []), { velocity, source }]);
    this.send({ type: 'noteOn', channel: 0, note, velocity });
  }
  noteOff(note: number, source?: string) {
    const presses = this.held.get(note);
    const i = presses?.findIndex(p => p.source === source) ?? -1;
    if (!presses || i < 0) return;
    presses.splice(i, 1);
    if (!presses.length) this.held.delete(note);
    this.send({ type: 'noteOff', channel: 0, note, velocity: 0 });
  }
  /** Every press from a source ends, as when the MIDI input it came from goes away. */
  releaseSource(source: string) {
    for (const [note, presses] of Array.from(this.held))
      for (let n = presses.filter(p => p.source === source).length; n > 0; n--)
        this.noteOff(note, source);
  }
  allNotesOff() {
    this.releaseHeld();
    this.send({ type: 'cc', channel: 0, controller: 123, value: 0 });
  }
  /** Every press of every held note ends. */
  private releaseHeld() {
    for (const [note, presses] of Array.from(this.held))
      for (const source of presses.map(p => p.source)) this.noteOff(note, source);
  }
  get heldNotes() {
    return [...this.held.keys()];
  }

  private send(event: Record<string, unknown>) {
    if (event.type === 'noteOn') this.resume(); // a note played is heard
    if (!this.current) return; // a sound fading out after unload belongs to the closed patch
    // Note-offs go to every live node (incl. fading ones) so nothing sticks across a swap.
    for (const live of [this.current, ...this.fading]) live.node.midi.midi?.send(event as never);
  }

  /**
   * Frees every voice of a node at once and resets its blocks. All Sound Off frees the voices, because it keeps its
   * order among the notes and the reset does not: a note played right after this sounds, even when both reach the
   * processor in the same audio block.
   */
  private silence(node: Node | null | undefined) {
    node?.midi.midi?.send({ type: 'cc', channel: 0, controller: 120, value: 0 } as never);
    node?.events.reset?.emit({ value: 1 } as never);
  }

  /**
   * Panic: release everything, reset all DSP state (History, codebox state, delays) and stop the output, so that
   * the test input of an effect and a patch that sounds by itself are quiet too. The output stays stopped until a
   * note is played, a patch is swapped in, the test input is picked or the session opens a work (`resume`): to
   * change what brings it back, change who calls `resume`.
   */
  panic() {
    this.stopPreview();
    this.stopPhrase();
    this.releaseHeld();
    for (const live of [this.current, ...this.fading]) this.silence(live?.node);
    // A patch the safety stage muted is turned back on instead: it is quiet already.
    if (this.healthMuted) return this.unmute('Audio reset.');
    this.health = { is: 'heard', times: [], from: performance.now() + HEALTH_PAUSE_MS };
    if (this.master && this.ctx && !this.stopped) {
      this.stopped = true;
      for (const { master, ctx } of this.masters()) {
        master.gain.cancelScheduledValues(ctx.currentTime);
        master.gain.setTargetAtTime(0, ctx.currentTime, 0.005);
      }
      this.events.stopped?.(true);
    }
  }

  /** The output `panic` stopped sounds again. */
  resume() {
    if (!this.stopped) return;
    this.cancelResume();
    this.stopped = false;
    this.setVolume(this.volume);
    this.events.stopped?.(false);
  }

  /** The patch changed: a muted patch gets another chance. */
  private retryAfterChange() {
    if (this.health.is === 'muted') this.unmute('');
    else this.health.from = performance.now() + HEALTH_PAUSE_MS;
  }

  /** A muted patch is heard again once it gives no bad signal (it mutes again if it still runs away). */
  private unmute(message: string) {
    const now = performance.now();
    this.health = { is: 'heard', times: [now], from: now + HEALTH_PAUSE_MS };
    this.hearAfterPause(this.health);
    this.events.health?.(message, false);
  }

  private onHealth() {
    if (!this.output.mute || !this.ctx || !this.master) return;
    this.stopPreview();
    this.stats.healthEvents++;
    // At once, not in a fade: the reset starts the loop over, and it runs up so far that a fade would let it through.
    for (const { master, ctx } of this.masters()) {
      master.gain.cancelScheduledValues(ctx.currentTime);
      master.gain.setValueAtTime(0, ctx.currentTime);
    }
    for (const live of [this.current, ...this.fading]) this.silence(live?.node);
    this.silence(this.loading?.live?.node);
    const { health } = this;
    if (health.is === 'muted') return;
    const now = performance.now();
    const silent = now - (health.times.at(-1) ?? -Infinity) < HEALTH_PAUSE_MS;
    health.times = [...health.times.filter(t => now - t < 5000), now];
    if (health.times.filter(t => t >= health.from).length >= 3) {
      this.health = { is: 'muted' };
      this.events.health?.(
        'Sound is muted: the patch keeps producing runaway or invalid audio (often a feedback loop). Change the patch or undo the last change and it comes back.',
        true,
      );
      return;
    }
    this.hearAfterPause(health);
    if (!silent)
      this.events.health?.(
        'The patch produced NaN/Inf or a runaway level; output was muted and the DSP state reset.',
        false,
      );
  }

  /** The silenced output comes back once the pause is over, unless it was silenced again or stopped meanwhile. */
  private hearAfterPause(health: Health & { is: 'heard' }) {
    const silenced = health.times.at(-1);
    setTimeout(() => {
      if (this.stopped || this.health !== health || health.times.at(-1) !== silenced) return;
      for (const { master, ctx } of this.masters())
        master.gain.setTargetAtTime(this.volume, ctx.currentTime, 0.05);
    }, HEALTH_PAUSE_MS);
  }

  // ---- Probes (scope/meter widgets) ------------------------------------------
  private attachProbes(node: Node, count: number) {
    this.probeAnalysers = [];
    const out = node.outputs.probes;
    if (!out || !count || !this.ctx) return;
    const splitter = new ChannelSplitterNode(this.ctx, { numberOfOutputs: count });
    out.connect(splitter);
    for (let k = 0; k < count; k++) {
      const a = new AnalyserNode(this.ctx, { fftSize: 1024 });
      splitter.connect(a, k);
      this.probeAnalysers.push(a);
    }
  }

  // ---- Test input for effect patches -------------------------------------------
  setTestSignal(signal: TestSignal) {
    this.testSignal = signal;
    this.resume(); // the input picked is heard
    this.applyTestSignal();
  }
  get testSignalKind() {
    return this.testSignal;
  }

  private stopTestSignal() {
    if (this.inputTimer) clearInterval(this.inputTimer);
    this.inputTimer = null;
    for (const s of this.inputSources) {
      try {
        s.stop();
      } catch {
        /* ok */
      }
      s.disconnect();
    }
    this.inputSources = [];
    this.liveInputSerial++;
    this.liveInputFor = null;
    if (this.liveInput) {
      this.liveInput.source.disconnect();
      for (const t of this.liveInput.stream.getTracks()) t.stop();
      this.liveInput = null;
    }
  }

  /**
   * The audio input: the one the host passes in, or else the computer's, unprocessed (no echo cancelling, noise
   * suppression or automatic gain).
   */
  private async startLiveInput(bus: GainNode, ctx: AudioContext) {
    const hosted = this.options.host;
    const serial = ++this.liveInputSerial;
    this.liveInputFor = ctx;
    try {
      const stream = hosted
        ? await hosted.openInput()
        : await navigator.mediaDevices.getUserMedia({
            audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false },
          });
      if (serial !== this.liveInputSerial || this.sounding().ctx !== ctx) {
        for (const t of stream.getTracks()) t.stop();
        return;
      }
      const source = new MediaStreamAudioSourceNode(ctx, { mediaStream: stream });
      source.connect(bus);
      this.liveInput = { stream, source };
    } catch (error) {
      // The next patch, or the next pick of the input, opens it again.
      if (serial === this.liveInputSerial) this.liveInputFor = null;
      this.events.error?.(
        `The audio input could not be opened (${error instanceof Error ? error.message : String(error)}). ${hosted ? 'Pick a test input.' : 'Allow the microphone for this page, or pick a test input.'}`,
      );
    }
  }

  /** Where the sound plays, and what it hears goes in: a replaced context's while its sound plays on (rotate). */
  private sounding(): { ctx: AudioContext | null; bus: GainNode | null } {
    const live = this.current;
    return live ? { ctx: live.ctx, bus: live.input } : { ctx: this.ctx, bus: this.inputBus };
  }

  private applyTestSignal() {
    const { ctx, bus } = this.sounding();
    // The audio input stays open from one patch to the next: opening it again leaves a gap in what an effect hears.
    // One whose tracks have all ended is opened again.
    if (
      ctx &&
      this.testSignal === 'input' &&
      this.current?.info.audioIn &&
      this.liveInputFor === ctx &&
      (!this.liveInput || this.liveInput.stream.active)
    )
      return;
    this.stopTestSignal();
    if (!ctx || !bus || !this.current?.info.audioIn || this.testSignal === 'off') {
      if (bus) bus.gain.value = 0;
      return;
    }
    bus.gain.value = 1;
    if (this.testSignal === 'input') {
      this.settling(this.startLiveInput(bus, ctx));
      return;
    }
    if (this.testSignal === 'guitar') {
      if (!this.guitar || this.guitar.sampleRate !== ctx.sampleRate) {
        const [l, r] = testSignalData('guitar', 6, ctx.sampleRate);
        this.guitar = new AudioBuffer({
          numberOfChannels: 2,
          length: l!.length,
          sampleRate: ctx.sampleRate,
        });
        this.guitar.copyToChannel(l as Float32Array<ArrayBuffer>, 0);
        this.guitar.copyToChannel(r as Float32Array<ArrayBuffer>, 1);
      }
      const src = new AudioBufferSourceNode(ctx, { buffer: this.guitar, loop: true });
      src.connect(bus);
      src.start();
      this.track(src);
      return;
    }
    let next = ctx.currentTime + 0.05;
    const noise = ctx.createBuffer(1, 48000, 48000);
    const data = noise.getChannelData(0);
    let seed = 1234567;
    for (let i = 0; i < data.length; i++) {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      data[i] = seed / 2147483648 - 1;
    }
    const chords = [
      [48, 55, 60, 64],
      [45, 52, 57, 60],
      [41, 48, 53, 57],
      [43, 50, 55, 59],
    ];
    let step = 0;
    const schedule = () => {
      while (next < ctx.currentTime + 1) {
        if (this.testSignal === 'chords') {
          for (const note of chords[Math.floor(step / 4) % chords.length]!) {
            const osc = new OscillatorNode(ctx, {
              type: 'sawtooth',
              frequency: 440 * 2 ** ((note - 69) / 12),
            });
            const env = new GainNode(ctx, { gain: 0 });
            env.gain.setValueAtTime(0, next);
            env.gain.linearRampToValueAtTime(0.06, next + 0.01);
            env.gain.setTargetAtTime(0, next + 0.2, 0.08);
            osc.connect(env).connect(bus);
            osc.start(next);
            osc.stop(next + 0.6);
            this.track(osc);
          }
          next += 0.5;
        } else if (this.testSignal === 'drums') {
          const kick = step % 2 === 0;
          const src = new AudioBufferSourceNode(ctx, { buffer: noise });
          const env = new GainNode(ctx, { gain: 0 });
          const tone = new OscillatorNode(ctx, { type: 'sine', frequency: kick ? 60 : 200 });
          env.gain.setValueAtTime(kick ? 0.5 : 0.25, next);
          env.gain.setTargetAtTime(0, next, kick ? 0.08 : 0.04);
          (kick ? tone : src).connect(env).connect(bus);
          (kick ? tone : src).start(next);
          (kick ? tone : src).stop(next + 0.3);
          this.track(kick ? tone : src);
          next += 0.25;
        } else {
          const src = new AudioBufferSourceNode(ctx, { buffer: noise });
          const env = new GainNode(ctx, { gain: 0 });
          env.gain.setValueAtTime(0.15, next);
          env.gain.setTargetAtTime(0, next + 0.1, 0.05);
          src.connect(env).connect(bus);
          src.start(next);
          src.stop(next + 0.4);
          this.track(src);
          next += 0.5;
        }
        step++;
      }
    };
    schedule();
    this.inputTimer = setInterval(schedule, 250);
  }
  private track(source: AudioScheduledSourceNode) {
    this.inputSources.push(source);
    source.onended = () => {
      const i = this.inputSources.indexOf(source);
      if (i >= 0) this.inputSources.splice(i, 1);
      source.disconnect();
    };
  }

  // ---- Phrases ---------------------------------------------------------------
  playPhrase(
    events: Array<{ q: number; type: 'noteOn' | 'noteOff'; note: number; velocity: number }>,
    quanta: number,
    loop = false,
  ) {
    this.stopPhrase();
    const seconds = (q: number) => ((q * 128) / 48000) * 1000;
    for (const e of events)
      this.phraseTimers.push(
        setTimeout(
          () => (e.type === 'noteOn' ? this.noteOn(e.note, e.velocity) : this.noteOff(e.note)),
          seconds(e.q),
        ),
      );
    if (loop)
      this.phraseTimers.push(
        setTimeout(() => this.playPhrase(events, quanta, true), seconds(quanta)),
      );
  }
  stopPhrase() {
    for (const t of this.phraseTimers) clearTimeout(t);
    this.phraseTimers = [];
    this.releaseHeld();
  }

  async dispose() {
    this.discardWaiting();
    this.stopPreview();
    this.stopPhrase();
    this.stopTestSignal();
    for (const live of Array.from(this.fading)) this.retire(live);
    if (this.current) {
      const live = this.current;
      this.current = null;
      this.fading.push(live);
      this.retire(live);
    }
    this.loading = null;
    for (const { moduleUrl, wasmUrl } of this.urls.values()) {
      URL.revokeObjectURL(moduleUrl);
      URL.revokeObjectURL(wasmUrl);
    }
    this.urls.clear();
    this.listening = null;
    await this.ctx?.close().catch(() => {});
    this.ctx = null;
    await this.unstarted?.close().catch(() => {});
    this.unstarted = null;
    this.setState('off', 'Audio is off.');
  }
}
