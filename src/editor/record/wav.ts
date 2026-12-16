// A recording of the sound as a WAV file: 32-bit float samples as the speakers got them, unchanged.

/** One sample of each channel after another, as a WAV file holds them. */
export function interleave(channels: readonly Float32Array[]): Float32Array<ArrayBuffer> {
  const frames = channels[0]?.length ?? 0;
  const out = new Float32Array(frames * channels.length);
  for (let c = 0; c < channels.length; c++) {
    const channel = channels[c]!;
    for (let i = 0; i < frames; i++) out[i * channels.length + c] = channel[i]!;
  }
  return out;
}

/** What a WAV file of 32-bit float samples starts with, for `frames` frames of `channels` channels. */
export function wavHeader(frames: number, channels: number, sampleRate: number): Uint8Array {
  const FLOAT = 3;
  const bytes = frames * channels * 4;
  const view = new DataView(new ArrayBuffer(58));
  const text = (at: number, s: string) =>
    [...s].forEach((c, i) => view.setUint8(at + i, c.charCodeAt(0)));
  text(0, 'RIFF');
  view.setUint32(4, 50 + bytes, true);
  text(8, 'WAVE');
  text(12, 'fmt ');
  view.setUint32(16, 18, true);
  view.setUint16(20, FLOAT, true);
  view.setUint16(22, channels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * channels * 4, true);
  view.setUint16(32, channels * 4, true);
  view.setUint16(34, 32, true);
  view.setUint16(36, 0, true);
  // A format other than PCM says how many frames it holds.
  text(38, 'fact');
  view.setUint32(42, 4, true);
  view.setUint32(46, frames, true);
  text(50, 'data');
  view.setUint32(54, bytes, true);
  return new Uint8Array(view.buffer);
}

/** The file of `pieces`, interleaved samples in order. The pieces are not copied until the file is read. */
export function wavFile(
  pieces: readonly Float32Array<ArrayBuffer>[],
  channels: number,
  sampleRate: number,
): Blob {
  const samples = pieces.reduce((sum, piece) => sum + piece.length, 0);
  return new Blob([wavHeader(samples / channels, channels, sampleRate) as BlobPart, ...pieces], {
    type: 'audio/wav',
  });
}
