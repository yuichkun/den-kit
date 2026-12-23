// Starting the recording the person chose (recorder.ts, Take): what each is made from, and the file it
// ends as.
import type { AudioEngine } from '../../sound/audio-engine.ts';
import type { KitSession } from '../session.ts';
import { NotStarted, type Choice, type Take } from './recorder.ts';
import { drawnSize, videoSize } from './format.ts';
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
): Promise<Take> {
  const sound = async () => {
    if (!(await session.ensureAudio())) throw new NotStarted('error', session.engineMessage.value);
  };
  if (choice.target === 'audio') {
    await sound();
    return soundTake(session.engine, () =>
      ended('The recording ended early: den-kit could no longer record the sound.'),
    );
  }
  const video = session.feature(choice.target === 'ui' ? 'recordUI' : 'recordWindow');
  if (video.is === 'unavailable') throw new NotStarted('warn', video.says.reason);
  // The host caps the track at the size it is asked for, even if the window grows after sharing.
  const expand = choice.target === 'ui' ? choice.enterFullScreen : undefined;
  const page = expand
    ? drawnSize(
        Math.max(innerWidth, screen.width),
        Math.max(innerHeight, screen.height),
        devicePixelRatio,
      )
    : drawnSize(innerWidth, innerHeight, devicePixelRatio);
  const track = await video.pageVideo.start(page);
  if ('is' in track) {
    if (track.is === 'declined') throw new NotStarted('declined');
    throw new NotStarted(track.is === 'refused' ? 'warn' : 'error', track.message);
  }
  try {
    // Sharing can close full screen. Ask as soon as the person grants access, while that click counts.
    if (expand) await expand();
    await sound();
    if (choice.target === 'ui') {
      const screen = await RestrictionTarget.fromElement(choice.screen);
      await (track as BrowserCaptureMediaStreamTrack).restrictTo(screen);
    }
    // The first restricted picture comes after the plugin has fitted itself to the recording area.
    // Measuring it on the click would use the editor's smaller layout, possibly still in Edit.
    const size = () => {
      if (choice.target === 'window') return videoSize(page.width, page.height);
      const { width, height } = choice.screen.getBoundingClientRect();
      const drawn = drawnSize(width, height, devicePixelRatio);
      return videoSize(drawn.width, drawn.height, 'ui');
    };
    // Only an account that may leave the mark off records without it.
    const mark = choice.mark || session.feature('recordUnmarked').is === 'unavailable';
    return await videoTake(session.engine, track, { mark, size }, ended);
  } catch (error) {
    track.stop();
    throw error;
  }
}
