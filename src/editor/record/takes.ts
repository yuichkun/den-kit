// Starting the recording the person chose (recorder.ts, Take): what each is made from, and the file it
// ends as.
import type { AudioEngine } from '../../sound/audio-engine.ts';
import type { KitSession } from '../session.ts';
import { NotStarted, type Choice, type Take } from './recorder.ts';
import { drawnSize } from './format.ts';
import { videoTake } from './video-take.ts';
import { interleave, wavFile } from './wav.ts';

/** The rate the engine's sound runs at (audio-engine.ts). */
const SAMPLE_RATE = 48000;

/** The sound alone: what the speakers get from now on, as a WAV file. */
export function soundTake(engine: AudioEngine, lost: () => void): Take {
  const pieces: Float32Array<ArrayBuffer>[] = [];
  const stop = engine.listen(piece => pieces.push(interleave(piece.channels)), lost);
  return {
    async finish() {
      await stop();
      return { file: wavFile(pieces, 2, SAMPLE_RATE), extension: 'wav' };
    },
  };
}

/**
 * Starts what the person chose. A recording is of the sound as it plays, so the sound starts if it does not
 * run yet. For a video the host is asked for its picture first: a host may answer only while the click that
 * started this still counts, and starting the sound can take longer than that.
 * Throws NotStarted with what to say when there is no recording.
 */
export async function beginTake(
  session: Pick<KitSession, 'engine' | 'engineMessage' | 'ensureAudio' | 'feature'>,
  choice: Choice,
  ended: (says?: string) => void,
  signal?: AbortSignal,
): Promise<Take> {
  const sound = async () => {
    if (!(await session.ensureAudio())) throw new NotStarted('error', session.engineMessage.value);
    signal?.throwIfAborted();
  };
  if (choice.target === 'audio') {
    await sound();
    return soundTake(session.engine, () =>
      ended('The recording ended early: den-kit could no longer record the sound.'),
    );
  }
  const video = session.feature(choice.target === 'ui' ? 'recordUI' : 'recordWindow');
  if (video.is === 'unavailable') throw new NotStarted('warn', video.says.reason);
  // The page is asked for as large as the browser can draw it, and the video is as large as what it holds is
  // drawn: both are known before the browser draws anything larger (format.ts, drawnSize).
  const held =
    choice.target === 'ui'
      ? choice.screen.getBoundingClientRect()
      : { width: innerWidth, height: innerHeight };
  const drawn = drawnSize(held.width, held.height, devicePixelRatio);
  const track = await video.pageVideo.start(drawnSize(innerWidth, innerHeight, devicePixelRatio));
  if ('is' in track) {
    if (track.is === 'declined') throw new NotStarted('declined');
    throw new NotStarted(track.is === 'refused' ? 'warn' : 'error', track.message);
  }
  // The tab chooser can return after the recorder stopped waiting for it.
  const stop = () => track.stop();
  signal?.addEventListener('abort', stop);
  try {
    signal?.throwIfAborted();
    await sound();
    if (choice.target === 'ui') {
      const screen = await RestrictionTarget.fromElement(choice.screen);
      await (track as BrowserCaptureMediaStreamTrack).restrictTo(screen);
    }
    signal?.throwIfAborted();
    // Only an account that may leave the mark off records without it.
    const mark = choice.mark || session.feature('recordUnmarked').is === 'unavailable';
    return await videoTake(session.engine, track, { mark, drawn }, ended);
  } catch (error) {
    if (track.readyState !== 'ended') track.stop();
    throw error;
  } finally {
    signal?.removeEventListener('abort', stop);
  }
}
