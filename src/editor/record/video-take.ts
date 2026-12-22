// A video recording: pictures of den-kit's page at a fixed frame rate with the sound, as an MP4 file.
// The sound is the clock. Each thirtieth of a second of sound gets one frame: the newest picture the page had
// shown when that sound was made (sound-clock.ts), so that a key going down and its note are together in the
// file whatever the listener's device adds on the way to the speakers. A picture reaches the video about a
// frame of the display after the page drew it, so a sound is up to a frame of the video ahead of what shows
// it. A page that does not change sends no new picture, and its last one is used again, so the video is as
// long as its sound. The video is as large as what it holds is drawn (format.ts, drawnSize): a picture that
// comes smaller, as the first ones do before the browser draws at its full scale, is enlarged to fill it.
import { withDeadline } from '../../work/deadline.ts';
import type { AudioEngine } from '../../sound/audio-engine.ts';
import type { Heard } from '../../sound/tap.ts';
import { AUDIO, FPS, videoConfig, videoSize } from './format.ts';
import { aacDelay } from './aac-delay.ts';
import { videoSamples, type Encoded } from './h264.ts';
import { markCorner, markReady } from './mark.ts';
import { AAC_FRAME, mp4File, type AudioTrack } from './mp4.ts';
import { NotStarted, type Take } from './recorder.ts';
import { soundClock } from './sound-clock.ts';

/** A picture of the page and when the page showed it, on the page's clock. */
interface Shown {
  frame: VideoFrame;
  at: number;
}

/** How long the pictures have to arrive after the sound they belong to was made, in seconds. */
const PICTURE_WAIT = 0.1;
/** How long the first picture may take, in milliseconds. */
const FIRST_PICTURE_MS = 5000;
/** A key frame, where a player can start, this often, in frames. */
const KEY_EVERY = FPS * 2;
/** Pictures kept at most while they wait for their sound. */
const MAX_SHOWN = 12;
/** Frames waiting to be encoded past which the computer does not keep up. */
const MAX_WAITING = FPS * 3;
/** AudioSpecificConfig of AAC-LC at 48 kHz in stereo, for an encoder that does not give one. */
const AAC_LC_48K_STEREO = Uint8Array.of(0x11, 0x90);

const bytesOf = (chunk: EncodedVideoChunk | EncodedAudioChunk) => {
  const data = new Uint8Array(chunk.byteLength);
  chunk.copyTo(data);
  return data;
};
const configOf = (description: AllowSharedBufferSource | undefined) =>
  description
    ? new Uint8Array(
        ArrayBuffer.isView(description)
          ? description.buffer.slice(
              description.byteOffset,
              description.byteOffset + description.byteLength,
            )
          : description.slice(0),
      )
    : null;

/**
 * Starts a video of what `track` shows, with what the speakers get from `engine`. `mark` puts den-kit's mark
 * on it, and `drawn` is how large the browser draws what the track shows. `ended` is called when the video
 * ends by itself: the track ended, or the recording cannot go on. Throws NotStarted when no picture comes.
 */
export async function videoTake(
  engine: AudioEngine,
  track: MediaStreamTrack,
  { mark, drawn }: { mark: boolean; drawn: { width: number; height: number } },
  ended: (says?: string) => void,
): Promise<Take> {
  // Before any picture or sound comes in, so that the first frames are not held up by them.
  const delay = await aacDelay();
  if (mark) await markReady();
  const shownByPage = new MediaStreamTrackProcessor({ track })
    .readable as ReadableStream<VideoFrame>;
  const reader = shownByPage.getReader();
  const release = () => {
    void reader.cancel().catch(() => {});
    track.stop();
  };
  const first = await withDeadline(FIRST_PICTURE_MS, () => reader.read()).catch(() => null);
  if (!first?.value || track.readyState === 'ended') {
    first?.value?.close();
    release();
    throw new NotStarted(
      'error',
      'den-kit got no picture of its screen. Try again or choose Audio.',
    );
  }
  // The pictures not yet used, oldest first. The newest stays for as long as the page does not change.
  const shown: Shown[] = [{ frame: first.value, at: performance.now() }];
  const { width, height } = videoSize(drawn.width, drawn.height);
  const canvas = new OffscreenCanvas(width, height);
  const picture = canvas.getContext('2d', { alpha: false })!;

  // What the encoders gave, as they gave it: the decoder's configuration beside the frames, when there is one.
  const video: { config: Uint8Array | null; frames: Encoded[] } = { config: null, frames: [] };
  const audio: { config: Uint8Array | null; frames: Uint8Array<ArrayBuffer>[] } = {
    config: null,
    frames: [],
  };
  let over = false;
  const fail = (error: unknown) => {
    if (over) return;
    over = true;
    ended(`The recording ended early: ${error instanceof Error ? error.message : String(error)}`);
  };
  const videoEncoder = new VideoEncoder({
    error: fail,
    output(chunk, meta) {
      video.config ??= configOf(meta?.decoderConfig?.description);
      video.frames.push({ data: bytesOf(chunk), key: chunk.type === 'key' });
    },
  });
  videoEncoder.configure(videoConfig(width, height));
  const audioEncoder = new AudioEncoder({
    error: fail,
    output(chunk, meta) {
      audio.config ??= configOf(meta?.decoderConfig?.description);
      const data = bytesOf(chunk);
      // A frame that begins with a header of its own (ADTS) is kept without it.
      audio.frames.push(data[0] === 0xff && (data[1]! & 0xf6) === 0xf0 ? data.slice(7) : data);
    },
  });
  audioEncoder.configure(AUDIO);

  const clock = soundClock(AUDIO.sampleRate);
  let samples = 0;
  let frames = 0;

  /** Encodes the frame of the `index`th thirtieth of a second. */
  const encodeFrame = (index: number) => {
    const madeAt = clock.madeAt((index * AUDIO.sampleRate) / FPS);
    // Pictures older than the newest one the page had shown by then are no longer needed.
    while (shown.length > 1 && shown[1]!.at <= madeAt) shown.shift()!.frame.close();
    const { frame } = shown[0]!;
    const fit = Math.min(width / frame.displayWidth, height / frame.displayHeight);
    const w = frame.displayWidth * fit;
    const h = frame.displayHeight * fit;
    if (w < width || h < height) picture.fillRect(0, 0, width, height);
    picture.drawImage(frame, (width - w) / 2, (height - h) / 2, w, h);
    if (mark) markCorner(picture, width, height);
    const out = new VideoFrame(canvas, {
      timestamp: Math.round((index * 1e6) / FPS),
      duration: Math.round(1e6 / FPS),
    });
    try {
      videoEncoder.encode(out, { keyFrame: index % KEY_EVERY === 0 });
    } finally {
      out.close();
    }
  };
  /** Encodes the frames whose sound is in, up to `seconds` of it. */
  const encodeFramesTo = (seconds: number) => {
    for (; frames < Math.floor(seconds * FPS + 1e-6); frames++) encodeFrame(frames);
    if (videoEncoder.encodeQueueSize > MAX_WAITING) fail('this computer cannot keep up.');
  };

  const heard = (piece: Heard) => {
    if (over) return;
    clock.piece(samples, piece.madeAt);
    const [left, right] = piece.channels;
    const data = new Float32Array(left.length * 2);
    data.set(left);
    data.set(right, left.length);
    const sound = new AudioData({
      format: 'f32-planar',
      sampleRate: AUDIO.sampleRate,
      numberOfFrames: left.length,
      numberOfChannels: 2,
      timestamp: Math.round((samples / AUDIO.sampleRate) * 1e6),
      data,
    });
    try {
      audioEncoder.encode(sound);
    } finally {
      sound.close();
    }
    samples += left.length;
    encodeFramesTo(samples / AUDIO.sampleRate - PICTURE_WAIT);
  };

  const stopped = () => {
    if (!over) ended();
  };
  const dispose = () => {
    over = true;
    track.removeEventListener('ended', stopped);
    release();
    for (const { frame } of shown.splice(0)) frame.close();
    if (videoEncoder.state !== 'closed') videoEncoder.close();
    if (audioEncoder.state !== 'closed') audioEncoder.close();
  };

  let stopListening: () => Promise<void>;
  try {
    stopListening = engine.listen(
      piece => {
        try {
          heard(piece);
        } catch {
          fail('the video could not be recorded. Try again or choose Audio.');
        }
      },
      () => fail('den-kit could no longer record the sound.'),
    );
  } catch (error) {
    dispose();
    throw error;
  }
  track.addEventListener('ended', stopped);
  // A still screen does not send pictures. A closed or failed reader, though, will never send another.
  const lost = () => fail('the screen could no longer be read. Try again or choose Audio.');
  void (async () => {
    for (;;) {
      const { value, done } = await reader.read();
      if (over) return value?.close();
      if (done) return track.readyState === 'ended' ? stopped() : lost();
      shown.push({ frame: value, at: value.metadata?.().captureTime ?? performance.now() });
      // While no sound comes in (the audio is held), no picture is used: only the newest ones stay.
      while (shown.length > MAX_SHOWN) shown.shift()!.frame.close();
    }
  })().catch(lost);

  return {
    async finish(signal) {
      signal?.addEventListener('abort', dispose);
      try {
        await stopListening();
        signal?.throwIfAborted();
        over = true;
        // An encoder that failed is closed: the video is what was encoded until then.
        if (samples > 0 && videoEncoder.state === 'configured')
          encodeFramesTo(Math.max(1, Math.round((samples / AUDIO.sampleRate) * FPS)) / FPS);
        if (videoEncoder.state === 'configured') await videoEncoder.flush();
        if (audioEncoder.state === 'configured') await audioEncoder.flush();
      } finally {
        signal?.removeEventListener('abort', dispose);
        if (!signal?.aborted) dispose();
      }
      const pictures = videoSamples(video.frames, video.config);
      if (!pictures) throw new Error('No video was recorded.');
      const sound: AudioTrack | null = audio.frames.length
        ? {
            sampleRate: AUDIO.sampleRate,
            channels: AUDIO.numberOfChannels,
            config: audio.config ?? AAC_LC_48K_STEREO,
            samples: audio.frames,
            skip: Math.min(delay, audio.frames.length * AAC_FRAME),
          }
        : null;
      const file = mp4File({ width, height, fps: FPS, ...pictures }, sound);
      return { file, extension: 'mp4' };
    },
  };
}
