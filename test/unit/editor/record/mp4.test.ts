import { describe, expect, it } from 'vite-plus/test';
import {
  AAC_FRAME,
  mp4File,
  type AudioTrack,
  type VideoTrack,
} from '../../../../src/editor/record/mp4.ts';

interface Box {
  type: string;
  /** What the box holds, after its size and type. */
  body: Uint8Array;
  /** Where the box begins in the file. */
  at: number;
}

function boxes(bytes: Uint8Array, from = 0): Box[] {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const found: Box[] = [];
  for (let at = 0; at + 8 <= bytes.length;) {
    const size = view.getUint32(at);
    const type = String.fromCharCode(...bytes.subarray(at + 4, at + 8));
    found.push({ type, body: bytes.subarray(at + 8, at + size), at: from + at });
    at += size;
  }
  return found;
}
/** The box at the end of a path of box types, each inside the one before. */
function inside(bytes: Uint8Array, ...path: string[]): Box {
  let box: Box | undefined;
  let body = bytes;
  for (const type of path) {
    box = boxes(body).find(b => b.type === type);
    if (!box) throw new Error(`No ${type} box.`);
    body = box.body;
  }
  return box!;
}
const u32s = (bytes: Uint8Array, from: number, count: number) => {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return Array.from({ length: count }, (_, i) => view.getUint32(from + i * 4));
};

/** Where the sample tables of a track say each of its samples is in the file, and how long it is. */
function samplesOf(trak: Uint8Array): { at: number; size: number }[] {
  const table = (type: string) => inside(trak, 'mdia', 'minf', 'stbl', type).body;
  const stsz = table('stsz');
  const sizes = u32s(stsz, 12, u32s(stsz, 8, 1)[0]!);
  const stco = table('stco');
  const offsets = u32s(stco, 8, u32s(stco, 4, 1)[0]!);
  const stsc = table('stsc');
  const runs = u32s(stsc, 8, u32s(stsc, 4, 1)[0]! * 3);
  const samples: { at: number; size: number }[] = [];
  offsets.forEach((offset, chunk) => {
    let perChunk = 0;
    for (let r = 0; r < runs.length; r += 3) if (runs[r]! <= chunk + 1) perChunk = runs[r + 1]!;
    let at = offset;
    for (let i = 0; i < perChunk; i++) {
      const size = sizes[samples.length]!;
      samples.push({ at, size });
      at += size;
    }
  });
  return samples;
}

const frame = (i: number, tag: number) => new Uint8Array(20 + (i % 7)).fill(tag + (i % 100));
const video = (frames: number): VideoTrack => ({
  width: 1280,
  height: 720,
  fps: 30,
  config: Uint8Array.of(1, 100, 0, 31, 255, 225, 0, 1, 103, 1, 0, 1, 104),
  samples: Array.from({ length: frames }, (_, i) => ({ data: frame(i, 0), key: i % 30 === 0 })),
});
const audio = (packets: number, skip = 0): AudioTrack => ({
  sampleRate: 48000,
  channels: 2,
  config: Uint8Array.of(0x11, 0x90),
  samples: Array.from({ length: packets }, (_, i) => frame(i, 100)),
  skip,
});
const read = async (file: Blob) => new Uint8Array(await file.arrayBuffer());

describe('a recording as an MP4 file', () => {
  it('begins with what a player needs, before the samples', async () => {
    const file = mp4File(video(45), audio(71));
    expect(file.type).toBe('video/mp4');
    const bytes = await read(file);
    expect(boxes(bytes).map(box => box.type)).toEqual(['ftyp', 'moov', 'mdat']);
    expect(boxes(inside(bytes, 'moov').body).map(box => box.type)).toEqual([
      'mvhd',
      'trak',
      'trak',
    ]);
  });

  it('has every sample of both tracks where its tables say, video and sound in turn', async () => {
    const tracks = { video: video(45), audio: audio(71) };
    const bytes = await read(mp4File(tracks.video, tracks.audio));
    const [videoTrak, audioTrak] = boxes(inside(bytes, 'moov').body)
      .filter(box => box.type === 'trak')
      .map(box => box.body);
    const videoSamples = samplesOf(videoTrak!);
    const audioSamples = samplesOf(audioTrak!);
    expect(videoSamples).toHaveLength(45);
    expect(audioSamples).toHaveLength(71);
    videoSamples.forEach(({ at, size }, i) =>
      expect(bytes.slice(at, at + size)).toEqual(tracks.video.samples[i]!.data),
    );
    audioSamples.forEach(({ at, size }, i) =>
      expect(bytes.slice(at, at + size)).toEqual(tracks.audio.samples[i]),
    );
    // Half a second of video, then the sound of that half second.
    expect(audioSamples[0]!.at).toBe(videoSamples[14]!.at + videoSamples[14]!.size);
    expect(videoSamples[15]!.at).toBeGreaterThan(audioSamples[22]!.at);
    const mdat = boxes(bytes).find(box => box.type === 'mdat')!;
    expect(videoSamples[0]!.at).toBe(mdat.at + 8);
    const last = audioSamples.at(-1)!;
    expect(last.at + last.size).toBe(bytes.length);
  });

  it('says how long it plays, its frame rate and where a player can start', async () => {
    const bytes = await read(mp4File(video(45), audio(71)));
    const mvhd = inside(bytes, 'moov', 'mvhd').body;
    expect(u32s(mvhd, 12, 2)).toEqual([1000, Math.round(((71 * AAC_FRAME) / 48000) * 1000)]);
    const trak = inside(bytes, 'moov', 'trak').body;
    expect(u32s(inside(trak, 'mdia', 'mdhd').body, 12, 2)).toEqual([30000, 45000]);
    expect(u32s(inside(trak, 'mdia', 'minf', 'stbl', 'stts').body, 4, 3)).toEqual([1, 45, 1000]);
    expect(u32s(inside(trak, 'mdia', 'minf', 'stbl', 'stss').body, 4, 3)).toEqual([2, 1, 31]);
    const tkhd = inside(trak, 'tkhd').body;
    expect(u32s(tkhd, 76, 2)).toEqual([1280 << 16, 720 << 16]);
  });

  it('tells a player to skip the samples before the sound begins', async () => {
    const bytes = await read(mp4File(video(45), audio(71, 2112)));
    const trak = boxes(inside(bytes, 'moov').body).filter(box => box.type === 'trak')[1]!.body;
    const heard = Math.round(((71 * AAC_FRAME - 2112) / 48000) * 1000);
    expect(u32s(inside(trak, 'edts', 'elst').body, 4, 4)).toEqual([1, heard, 2112, 0x10000]);
    expect(u32s(inside(trak, 'tkhd').body, 20, 1)).toEqual([heard]);
    expect(u32s(inside(trak, 'mdia', 'mdhd').body, 12, 2)).toEqual([48000, 71 * AAC_FRAME]);
  });

  it('holds a video with no sound', async () => {
    const tracks = video(31);
    const bytes = await read(mp4File(tracks, null));
    expect(boxes(inside(bytes, 'moov').body).map(box => box.type)).toEqual(['mvhd', 'trak']);
    const samples = samplesOf(inside(bytes, 'moov', 'trak').body);
    samples.forEach(({ at, size }, i) =>
      expect(bytes.slice(at, at + size)).toEqual(tracks.samples[i]!.data),
    );
  });
});
