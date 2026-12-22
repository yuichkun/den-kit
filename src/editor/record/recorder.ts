// Recording a work from den-kit: its sound alone as a WAV file, or a video with its sound as an MP4 file.
// One recording runs at a time. `state` says where it stands, and nothing outside this file changes it.
import { markRaw, shallowRef } from 'vue';
import { withDeadline } from '../../work/deadline.ts';
import { fileStem } from '../../work/work-file.ts';

/** What is recorded: the sound alone, den-kit's whole window with the sound, or the plugin screen alone with the sound. */
export type Target = 'audio' | 'window' | 'ui';

/**
 * What the person chose before starting. A video carries den-kit's mark or not, and a video of the plugin
 * screen alone names the element that shows it.
 */
export type Choice =
  | { target: 'audio' }
  | { target: 'window'; mark: boolean }
  | { target: 'ui'; mark: boolean; screen: Element };

/** A recording that runs. */
export interface Take {
  /** Ends it and gives its file. Release capture even if the encoders stall. */
  finish(signal?: AbortSignal): Promise<{ file: Blob; extension: 'wav' | 'mp4' }>;
}

/**
 * Why a recording did not start. `message` is what den-kit says; the person who declined when the host asked
 * is told nothing.
 */
export class NotStarted extends Error {
  readonly kind: 'declined' | 'warn' | 'error';
  constructor(kind: 'declined' | 'warn' | 'error', message = '') {
    super(message);
    this.kind = kind;
  }
}

/**
 * Where a recording stands: none runs; one is starting, and the host may be asking the person; one runs since
 * `since` (on the page's clock); or one has ended and its file is being written.
 */
export type RecordState =
  | { is: 'idle' }
  | { is: 'starting' | 'saving'; target: Target }
  | {
      is: 'recording';
      target: Target;
      mark?: boolean;
      since: number;
      take: Take;
      limit: ReturnType<typeof setTimeout>;
    };

/** What became of a recording the person started: it was saved, they declined when the host asked, or it failed. */
export interface Taken {
  target: Target;
  result: 'saved' | 'canceled' | 'failed';
  /** A video carries den-kit's mark. */
  mark?: boolean;
  reason?: 'declined' | 'refused' | 'error';
  /** How long it ran, in milliseconds. */
  ms?: number;
}

/** What the recorder works with. */
export interface RecorderParts {
  /**
   * Starts a recording of what the person chose. `ended` is called when it ends by itself, with what to tell
   * the person if anything. Throws NotStarted when there is none.
   */
  begin(choice: Choice, ended: (says?: string) => void, signal: AbortSignal): Promise<Take>;
  /** The name of the work, which names the file. */
  name(): string;
  save(name: string, file: Blob): void;
  toast(kind: 'info' | 'warn' | 'error', text: string): void;
  /** Told what became of each recording. */
  taken?(take: Taken): void;
}

/** A recording ends by itself after this long: it is kept in memory until it is saved. */
export const LIMIT_MS = 10 * 60_000;
// Starting may include the person choosing a tab. Saving waits only for the file, not a save dialog.
const START_MS = 120_000;
const SAVE_MS = 60_000;

const words = (error: unknown) => (error instanceof Error ? error.message : String(error));

export class Recorder {
  readonly state = shallowRef<RecordState>({ is: 'idle' });
  private readonly parts: RecorderParts;

  constructor(parts: RecorderParts) {
    this.parts = parts;
  }

  async start(choice: Choice): Promise<void> {
    if (this.state.value.is !== 'idle') return;
    const { target } = choice;
    const mark = 'mark' in choice ? choice.mark : undefined;
    this.state.value = { is: 'starting', target };
    /** The recording ended by itself, before or after it began to run. */
    let over: { says?: string } | null = null;
    const end = () => {
      if (over?.says) this.parts.toast('warn', over.says);
      void this.stop();
    };
    let take: Take;
    let recording: RecordState | undefined;
    const ended = (says?: string) => {
      over ??= { says };
      if (this.state.value === recording) end();
    };
    try {
      take = await withDeadline(START_MS, signal => this.parts.begin(choice, ended, signal));
    } catch (error) {
      this.state.value = { is: 'idle' };
      if (error instanceof DOMException && error.name === 'TimeoutError')
        this.parts.toast(
          'error',
          'Starting the recording timed out. Close any open prompt and try again.',
        );
      else if (!(error instanceof NotStarted))
        this.parts.toast('error', `Could not start recording: ${words(error)}`);
      else if (error.kind !== 'declined') this.parts.toast(error.kind, error.message);
      const declined = error instanceof NotStarted && error.kind === 'declined';
      this.parts.taken?.({
        target,
        mark,
        result: declined ? 'canceled' : 'failed',
        reason: declined
          ? 'declined'
          : error instanceof NotStarted && error.kind === 'warn'
            ? 'refused'
            : 'error',
      });
      return;
    }
    recording = {
      is: 'recording',
      target,
      mark,
      since: performance.now(),
      take: markRaw(take),
      limit: setTimeout(() => {
        if (this.state.value !== recording) return;
        this.parts.toast('info', 'The recording stopped at its limit of 10 minutes.');
        void this.stop();
      }, LIMIT_MS),
    };
    this.state.value = recording;
    if (over) return end();
  }

  /** Ends the recording that runs and saves its file. */
  async stop(): Promise<void> {
    const state = this.state.value;
    if (state.is !== 'recording') return;
    clearTimeout(state.limit);
    this.state.value = { is: 'saving', target: state.target };
    const taken = { target: state.target, mark: state.mark, ms: performance.now() - state.since };
    try {
      const { file, extension } = await withDeadline(SAVE_MS, signal => state.take.finish(signal));
      this.parts.save(`${fileStem(this.parts.name())}.${extension}`, file);
      this.parts.taken?.({ ...taken, result: 'saved' });
    } catch (error) {
      this.parts.toast(
        'error',
        error instanceof DOMException && error.name === 'TimeoutError'
          ? 'Saving the recording timed out. No file was saved. Try a shorter recording.'
          : `Could not save the recording: ${words(error)}`,
      );
      this.parts.taken?.({ ...taken, result: 'failed', reason: 'error' });
    } finally {
      this.state.value = { is: 'idle' };
    }
  }
}
