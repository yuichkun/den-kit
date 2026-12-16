// A recording as an MP4 file: H.264 video at a fixed frame rate with AAC sound, or the video alone. What a
// player needs before it can play (moov) comes before the samples, so that the file plays where it is
// uploaded without being rewritten. The samples are not copied until the file is read.

export interface VideoTrack {
  width: number;
  height: number;
  /** Frames a second: every frame lasts as long as the others. */
  fps: number;
  /** The decoder's configuration (avcC). */
  config: Uint8Array;
  /** Each frame as NAL units behind their lengths (four bytes), and whether a player can start at it. */
  samples: readonly { data: Uint8Array<ArrayBuffer>; key: boolean }[];
}

export interface AudioTrack {
  sampleRate: number;
  channels: number;
  /** The decoder's configuration (AudioSpecificConfig). */
  config: Uint8Array;
  /** AAC frames, FRAME samples each. */
  samples: readonly Uint8Array<ArrayBuffer>[];
  /** Samples the decoder makes before the sound begins (the encoder's delay): a player skips them. */
  skip: number;
}

/** Samples in one AAC frame. */
export const AAC_FRAME = 1024;
/** How long the samples of one track run before the other track's follow, in seconds. */
const CHUNK_SECONDS = 0.5;
const MOVIE_TIMESCALE = 1000;

type Part = Uint8Array | readonly number[] | string;

function bytes(...parts: Part[]): Uint8Array {
  const length = parts.reduce((sum, part) => sum + part.length, 0);
  const out = new Uint8Array(length);
  let at = 0;
  for (const part of parts) {
    if (typeof part === 'string')
      for (let i = 0; i < part.length; i++) out[at + i] = part.charCodeAt(i);
    else out.set(part, at);
    at += part.length;
  }
  return out;
}
const u16 = (value: number) => [(value >>> 8) & 255, value & 255];
const u32 = (value: number) => [
  (value >>> 24) & 255,
  (value >>> 16) & 255,
  (value >>> 8) & 255,
  value & 255,
];
const zeros = (count: number) => new Uint8Array(count);

function box(type: string, ...parts: Part[]): Uint8Array {
  const body = bytes(...parts);
  return bytes(u32(8 + body.length), type, body);
}
/** A box that begins with a version and flags. */
const full = (type: string, version: number, flags: number, ...parts: Part[]) =>
  box(type, [version, (flags >>> 16) & 255, (flags >>> 8) & 255, flags & 255], ...parts);

/** No rotation, no scaling. */
const MATRIX = bytes(u32(0x10000), zeros(12), u32(0x10000), zeros(12), u32(0x40000000));

/** A descriptor of an MPEG-4 elementary stream: a tag, a length, and what it holds. */
function descriptor(tag: number, ...parts: Part[]): Uint8Array {
  const body = bytes(...parts);
  if (body.length > 127) throw new Error('The audio configuration is too long for an MP4 file.');
  return bytes([tag, body.length], body);
}

/** A track before its place in the file is known. */
interface Laid {
  /** Its box (trak), given where in the file each of its chunks begins. */
  readonly trak: (offsets: readonly number[]) => Uint8Array;
  /** How many of its samples each stretch of CHUNK_SECONDS holds. */
  readonly chunks: readonly number[];
  /** How long it plays, in seconds. */
  readonly seconds: number;
}

/** Sample counts by chunk: `count` samples of `seconds` each, split where a chunk's time is up. */
function chunked(count: number, seconds: number): number[] {
  const chunks: number[] = [];
  for (let i = 0; i < count; i++) {
    const chunk = Math.floor((i * seconds) / CHUNK_SECONDS + 1e-9);
    chunks[chunk] = (chunks[chunk] ?? 0) + 1;
  }
  // A chunk of time with no sample of this track has none of its chunks.
  return Array.from(chunks, n => n ?? 0);
}

/** stts, stsc, stsz and stco for samples that all last `delta`. */
function tables(
  sizes: readonly number[],
  delta: number,
  chunks: readonly number[],
  offsets: readonly number[],
): Uint8Array {
  const runs: number[][] = [];
  chunks.forEach((samples, i) => {
    if (runs.at(-1)?.[1] !== samples) runs.push([i + 1, samples]);
  });
  return bytes(
    full('stts', 0, 0, u32(1), u32(sizes.length), u32(delta)),
    full(
      'stsc',
      0,
      0,
      u32(runs.length),
      runs.flatMap(([first, samples]) => [...u32(first!), ...u32(samples!), ...u32(1)]),
    ),
    full('stsz', 0, 0, u32(0), u32(sizes.length), sizes.flatMap(u32)),
    full('stco', 0, 0, u32(offsets.length), offsets.flatMap(u32)),
  );
}

function track(
  id: number,
  kind: 'vide' | 'soun',
  /** How long it plays, in seconds. */
  seconds: number,
  /** Its samples' clock, and how long they run on it. */
  media: { timescale: number; duration: number },
  size: { width: number; height: number },
  edits: Uint8Array | null,
  header: Uint8Array,
  sampleTable: Uint8Array,
): Uint8Array {
  return box(
    'trak',
    full(
      'tkhd',
      0,
      3,
      zeros(8),
      u32(id),
      zeros(4),
      u32(Math.round(seconds * MOVIE_TIMESCALE)),
      zeros(8),
      u16(0),
      u16(0),
      u16(kind === 'soun' ? 0x100 : 0),
      u16(0),
      MATRIX,
      u32(size.width << 16),
      u32(size.height << 16),
    ),
    edits ?? [],
    box(
      'mdia',
      // The language is undetermined.
      full('mdhd', 0, 0, zeros(8), u32(media.timescale), u32(media.duration), u16(0x55c4), u16(0)),
      full('hdlr', 0, 0, zeros(4), kind, zeros(12), kind === 'vide' ? 'Video\0' : 'Sound\0'),
      box(
        'minf',
        header,
        box('dinf', full('dref', 0, 0, u32(1), full('url ', 0, 1))),
        box('stbl', sampleTable),
      ),
    ),
  );
}

function videoTrack(video: VideoTrack): Laid {
  const delta = 1000;
  const timescale = video.fps * delta;
  const seconds = video.samples.length / video.fps;
  const entry = box(
    'avc1',
    zeros(6),
    u16(1),
    zeros(16),
    u16(video.width),
    u16(video.height),
    u32(0x480000),
    u32(0x480000),
    zeros(4),
    u16(1),
    zeros(32),
    u16(0x18),
    u16(0xffff),
    box('avcC', video.config),
  );
  const keys = video.samples.flatMap((sample, i) => (sample.key ? [i + 1] : []));
  const chunks = chunked(video.samples.length, 1 / video.fps);
  const sizes = video.samples.map(sample => sample.data.length);
  return {
    chunks,
    seconds,
    trak: offsets =>
      track(
        1,
        'vide',
        seconds,
        { timescale, duration: video.samples.length * delta },
        video,
        null,
        full('vmhd', 0, 1, zeros(8)),
        bytes(
          full('stsd', 0, 0, u32(1), entry),
          full('stss', 0, 0, u32(keys.length), keys.flatMap(u32)),
          tables(sizes, delta, chunks.filter(Boolean), offsets),
        ),
      ),
  };
}

function audioTrack(audio: AudioTrack): Laid {
  const esds = full(
    'esds',
    0,
    0,
    descriptor(
      3,
      u16(0),
      [0],
      // MPEG-4 audio, an audio stream; the buffer size and the bit rates are left unsaid.
      descriptor(4, [0x40, 0x15], zeros(11), descriptor(5, audio.config)),
      descriptor(6, [2]),
    ),
  );
  const entry = box(
    'mp4a',
    zeros(6),
    u16(1),
    zeros(8),
    u16(audio.channels),
    u16(16),
    zeros(4),
    u32(audio.sampleRate << 16),
    esds,
  );
  const length = audio.samples.length * AAC_FRAME;
  const seconds = Math.max(0, length - audio.skip) / audio.sampleRate;
  const chunks = chunked(audio.samples.length, AAC_FRAME / audio.sampleRate);
  const sizes = audio.samples.map(sample => sample.length);
  // Playing starts after the samples to skip.
  const edits = box(
    'edts',
    full(
      'elst',
      0,
      0,
      u32(1),
      u32(Math.round(seconds * MOVIE_TIMESCALE)),
      u32(audio.skip),
      u32(0x10000),
    ),
  );
  return {
    chunks,
    seconds,
    trak: offsets =>
      track(
        2,
        'soun',
        seconds,
        { timescale: audio.sampleRate, duration: length },
        { width: 0, height: 0 },
        audio.skip ? edits : null,
        full('smhd', 0, 0, zeros(4)),
        bytes(
          full('stsd', 0, 0, u32(1), entry),
          tables(sizes, AAC_FRAME, chunks.filter(Boolean), offsets),
        ),
      ),
  };
}

/** The file of a video and, when there is one, its sound. */
export function mp4File(video: VideoTrack, audio: AudioTrack | null): Blob {
  const ftyp = box('ftyp', 'isom', u32(0x200), 'isom', 'iso2', 'avc1', 'mp41');
  const laidVideo = videoTrack(video);
  const laidAudio = audio ? audioTrack(audio) : null;
  const seconds = Math.max(laidVideo.seconds, laidAudio?.seconds ?? 0);
  const moov = (videoOffsets: readonly number[], audioOffsets: readonly number[]) =>
    box(
      'moov',
      full(
        'mvhd',
        0,
        0,
        zeros(8),
        u32(MOVIE_TIMESCALE),
        u32(Math.round(seconds * MOVIE_TIMESCALE)),
        u32(0x10000),
        u16(0x100),
        zeros(10),
        MATRIX,
        zeros(24),
        u32(laidAudio ? 3 : 2),
      ),
      laidVideo.trak(videoOffsets),
      laidAudio ? laidAudio.trak(audioOffsets) : [],
    );

  // The samples in the order they are written: a chunk of video, then the sound of the same time.
  const order: Uint8Array<ArrayBuffer>[] = [];
  const starts: { video: number[]; audio: number[] } = { video: [], audio: [] };
  let written = 0;
  let videoAt = 0;
  let audioAt = 0;
  const rounds = Math.max(laidVideo.chunks.length, laidAudio?.chunks.length ?? 0);
  for (let round = 0; round < rounds; round++) {
    const frames = laidVideo.chunks[round] ?? 0;
    if (frames) starts.video.push(written);
    for (const sample of video.samples.slice(videoAt, videoAt + frames)) {
      order.push(sample.data);
      written += sample.data.length;
    }
    videoAt += frames;
    const packets = laidAudio?.chunks[round] ?? 0;
    if (packets) starts.audio.push(written);
    for (const sample of audio?.samples.slice(audioAt, audioAt + packets) ?? []) {
      order.push(sample);
      written += sample.length;
    }
    audioAt += packets;
  }
  // The size of moov does not depend on where the chunks are, so it is laid out once to find that place.
  const before = ftyp.length + moov(starts.video, starts.audio).length + 8;
  if (before + written > 0xffffffff) throw new Error('The recording is too long for one file.');
  const head = bytes(
    ftyp,
    moov(
      starts.video.map(at => before + at),
      starts.audio.map(at => before + at),
    ),
    u32(8 + written),
    'mdat',
  );
  return new Blob([head as BlobPart, ...order], { type: 'video/mp4' });
}
