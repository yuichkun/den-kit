// A stand-in for a host's live input (src/host, LiveInput) in the e2e tests, which
// the development host loads through KIT_LIVE_INPUT: a steady 1 kHz tone as the
// audio, and notes the test plays. The test reads what den-kit did with them
// from window.__liveInput.
import type { LiveInput, LiveNote } from '../../src/host/index.ts';

const state = {
  /** Every stream den-kit opened, oldest first. */
  streams: [] as MediaStream[],
  /** Whether den-kit listens to the notes. */
  listening: false,
  /** Plays a note into den-kit. */
  play(note: LiveNote) {
    listener?.(note);
  },
};
let listener: ((note: LiveNote) => void) | null = null;
let context: AudioContext | null = null;
(window as unknown as { __liveInput: typeof state }).__liveInput = state;

const liveInput: LiveInput = {
  async audio() {
    context ??= new AudioContext();
    await context.resume();
    const tone = new OscillatorNode(context, { frequency: 1000 });
    const level = new GainNode(context, { gain: 0.2 });
    const out = context.createMediaStreamDestination();
    tone.connect(level).connect(out);
    tone.start();
    state.streams.push(out.stream);
    return out.stream;
  },
  notes(play) {
    listener = play;
    state.listening = true;
    return () => {
      listener = null;
      state.listening = false;
    };
  },
};
export default liveInput;
