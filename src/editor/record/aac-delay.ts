// How late the sound comes out of the computer's AAC encoder. An AAC encoder puts samples of its own before
// the sound, and how many differs from one encoder to another. A file that says the number lets a player skip
// them, so that the sound is in step with the video. den-kit measures it: it encodes a click, decodes it
// again, and looks where the click comes out.
import { withDeadline } from '../../work/deadline.ts';
import { AUDIO } from './format.ts';

const FRAME = 1024;
/** The click is this far into the sound that is encoded, in samples. */
const CLICK_AT = FRAME * 4;
const LENGTH = FRAME * 10;

/** A short pulse that rises and falls around CLICK_AT. */
export function click(): Float32Array<ArrayBuffer> {
  const sound = new Float32Array(LENGTH);
  for (let i = -16; i <= 16; i++)
    sound[CLICK_AT + i] = 0.9 * Math.cos((i / 16) * (Math.PI / 2)) ** 2;
  return sound;
}

/** How many samples later than CLICK_AT the loudest sample of `decoded` is; 0 when that says nothing. */
export function delayOf(decoded: Float32Array): number {
  let peak = 0;
  for (let i = 1; i < decoded.length; i++)
    if (Math.abs(decoded[i]!) > Math.abs(decoded[peak]!)) peak = i;
  const delay = peak - CLICK_AT;
  return Math.abs(decoded[peak] ?? 0) > 0.1 && delay > 0 && delay <= FRAME * 4 ? delay : 0;
}

async function processClick(codec: AudioEncoder | AudioDecoder, queue: () => void) {
  try {
    queue();
    await withDeadline(10_000, () => codec.flush());
  } finally {
    if (codec.state !== 'closed') codec.close();
  }
}

async function measure(): Promise<number> {
  const chunks: EncodedAudioChunk[] = [];
  let description: AllowSharedBufferSource | undefined;
  const encoder = new AudioEncoder({
    error: () => {},
    output(chunk, meta) {
      chunks.push(chunk);
      description ??= meta?.decoderConfig?.description;
    },
  });
  await processClick(encoder, () => {
    encoder.configure(AUDIO);
    const sound = click();
    for (let at = 0; at < LENGTH; at += FRAME) {
      const piece = new Float32Array(FRAME * 2);
      piece.set(sound.subarray(at, at + FRAME));
      piece.set(sound.subarray(at, at + FRAME), FRAME);
      const data = new AudioData({
        format: 'f32-planar',
        sampleRate: AUDIO.sampleRate,
        numberOfFrames: FRAME,
        numberOfChannels: 2,
        timestamp: Math.round((at / AUDIO.sampleRate) * 1e6),
        data: piece,
      });
      try {
        encoder.encode(data);
      } finally {
        data.close();
      }
    }
  });

  const decoded: Float32Array[] = [];
  const decoder = new AudioDecoder({
    error: () => {},
    output(data) {
      try {
        const left = new Float32Array(data.numberOfFrames);
        data.copyTo(left, { planeIndex: 0, format: 'f32-planar' });
        decoded.push(left);
      } finally {
        data.close();
      }
    },
  });
  await processClick(decoder, () => {
    decoder.configure({
      codec: AUDIO.codec,
      sampleRate: AUDIO.sampleRate,
      numberOfChannels: AUDIO.numberOfChannels,
      description,
    });
    for (const chunk of chunks) decoder.decode(chunk);
  });
  const all = new Float32Array(decoded.reduce((sum, piece) => sum + piece.length, 0));
  let at = 0;
  for (const piece of decoded) {
    all.set(piece, at);
    at += piece.length;
  }
  return delayOf(all);
}

let measured: Promise<number> | null = null;

/** Keep the delay in samples, or 0 where measurement is unsupported. A stall fails this start only. */
export function aacDelay(): Promise<number> {
  measured ??= measure().catch(error => {
    if (error instanceof DOMException && error.name === 'TimeoutError') {
      measured = null;
      throw error;
    }
    return 0;
  });
  return measured;
}
