// A stand-in for a host that runs den-kit's sound inside its own audio (src/host,
// HostAudio) in the e2e tests, which the development host loads through
// KIT_HOST_AUDIO. It makes the contexts den-kit asks for and passes in a steady
// 1 kHz tone as the audio. The test reads what den-kit asked of it from
// window.__hostAudio, and holds the clock of the contexts still there, as a
// host does while its audio does not run (from the start with
// window.__holdHostAudio set before the page loads).
import type { HostAudio } from '../../src/host/index.ts';

type Kit = {
  engine: { running: boolean; currentHash: string | null };
  generated: { value: { hash: string } };
};
const page = window as unknown as {
  __hostAudio: typeof state;
  __holdHostAudio?: boolean;
  __kit?: Kit;
};

let held = !!page.__holdHostAudio;
/** Stops the context's clock where it is, or lets it run again; its audio runs on either way. */
function hold(ctx: AudioContext) {
  const at = ctx.currentTime;
  if (held) Object.defineProperty(ctx, 'currentTime', { configurable: true, get: () => at });
  else Reflect.deleteProperty(ctx, 'currentTime');
}
const live = () =>
  state.streams.filter(s => s.getTracks().some(t => t.readyState === 'live')).length;

const state = {
  /** How far the page had loaded when this module ran. */
  ranAt: document.readyState,
  /** Every context den-kit asked for, oldest first, and the options it asked with. */
  contexts: [] as AudioContext[],
  asked: [] as AudioContextOptions[],
  /** Every stream den-kit opened, oldest first. */
  streams: [] as MediaStream[],
  /** What den-kit had in place each time it said its sound is: audio running, the work's patch loaded, streams open. */
  ready: [] as Array<{ running: boolean; loaded: boolean; streams: number }>,
  /** Holds the clock of every context still, or lets it run again. */
  hold(still: boolean) {
    held = still;
    state.contexts.forEach(hold);
  },
};
page.__hostAudio = state;

let tones: AudioContext | null = null;
const hostAudio: HostAudio = {
  async createContext(options) {
    const ctx = new AudioContext(options);
    // A host prepares the context before it hands it over.
    await new Promise(resolve => setTimeout(resolve, 50));
    state.contexts.push(ctx);
    state.asked.push(options);
    hold(ctx);
    return ctx;
  },
  async openInput() {
    tones ??= new AudioContext();
    await tones.resume();
    const tone = new OscillatorNode(tones, { frequency: 1000 });
    const level = new GainNode(tones, { gain: 0.5 });
    const out = tones.createMediaStreamDestination();
    tone.connect(level).connect(out);
    tone.start();
    state.streams.push(out.stream);
    return out.stream;
  },
  ready() {
    const kit = page.__kit;
    state.ready.push({
      running: !!kit?.engine.running,
      loaded: !!kit && kit.engine.currentHash === kit.generated.value.hash,
      streams: live(),
    });
  },
};
export default hostAudio;
