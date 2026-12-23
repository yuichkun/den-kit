// What den-kit says about itself, the device and its own state with a feedback: the form shows
// it to the person as it is sent (docs/usage-data.md, "Feedback"). It holds words and numbers
// from den-kit's own code and its own messages about the open work. It names no device, holds
// no ID of the device or the person, and no time zone.
import type { AppBuild, DeviceFacts } from '../host/index.ts';

/** The most of one of den-kit's messages that the diagnostics keep. */
const MESSAGE_LIMIT = 300;
/** The most messages about the work's modules that the diagnostics keep. */
const ISSUE_LIMIT = 10;

export interface DiagnosticsFacts {
  build: AppBuild | undefined;
  about: { host: string; device: DeviceFacts } | undefined;
  /** What the page reads: the person's language, the processors, and the window's size in CSS pixels. */
  page: { language: string; cores: number | undefined; window: [width: number, height: number] };
  sound: {
    /** The audio context's state, or none before the sound has started. */
    state: string;
    rate: number | undefined;
    /** Seconds from den-kit's output to the speakers, as the browser tells them. */
    latency: number | undefined;
    midiInputs: number;
    /** The sound was stopped by the person. */
    stopped: boolean;
  };
  /** The AI as the host has it; null where there is none. */
  ai: { kind: string | undefined; model: string | undefined; state: string } | null;
  state: {
    view: string;
    /** The compiler's state, and its message when the patch does not compile. */
    compile: string;
    compileError: string | undefined;
    /** den-kit's messages about the patch and its modules. */
    issues: readonly string[];
    /** The code tools' state; undefined where there are none. */
    codeTools: string | undefined;
  };
}

const cut = (text: string) =>
  text.length > MESSAGE_LIMIT ? text.slice(0, MESSAGE_LIMIT) + '…' : text;

/** A copy without the keys that have no value, so that the form shows only what is known. */
function known<T extends Record<string, unknown>>(values: T): Partial<T> {
  return Object.fromEntries(
    Object.entries(values).filter(([, value]) => value !== undefined),
  ) as Partial<T>;
}

/** The diagnostics as they are shown and sent. */
export function diagnosticsOf(facts: DiagnosticsFacts): Record<string, unknown> {
  const { build, about, page, sound, ai, state } = facts;
  return {
    den_kit: known({
      version: build?.version,
      commit: build?.commit?.slice(0, 8),
      host: about?.host,
    }),
    device: known({
      ...about?.device,
      cores: page.cores,
      lang: page.language,
      window: page.window,
    }),
    sound: known({
      state: sound.stopped ? 'stopped' : sound.state,
      rate: sound.rate,
      latency_ms: sound.latency === undefined ? undefined : Math.round(sound.latency * 1000),
      midi_inputs: sound.midiInputs,
    }),
    ...(ai && { ai: known(ai) }),
    state: known({
      view: state.view,
      compile: state.compile,
      compile_error: state.compileError === undefined ? undefined : cut(state.compileError),
      issues: state.issues.length ? state.issues.slice(0, ISSUE_LIMIT).map(cut) : undefined,
      code_tools: state.codeTools,
    }),
  };
}
