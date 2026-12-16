// H.264 as an encoder gives it, made into what an MP4 file holds. An encoder gives each frame either as NAL
// units behind their lengths, with the decoder's configuration beside them, or as a byte stream (Annex B)
// that carries the configuration inside its key frames.

const SPS = 7;
const PPS = 8;
/** NAL units an MP4 file keeps outside its frames: the configuration, and the marks between frames. */
const OUTSIDE = new Set([SPS, PPS, 9]);

/** The NAL units of a byte stream, without the start codes between them. */
export function nalUnits(stream: Uint8Array): Uint8Array[] {
  const units: Uint8Array[] = [];
  let start = -1;
  for (let i = 0; i + 2 < stream.length; i++) {
    if (stream[i] !== 0 || stream[i + 1] !== 0 || stream[i + 2] !== 1) continue;
    // A start code is 00 00 01, with any number of zero bytes before it.
    if (start >= 0) {
      let end = i;
      while (end > start && stream[end - 1] === 0) end--;
      units.push(stream.subarray(start, end));
    }
    start = i + 3;
    i += 2;
  }
  if (start >= 0 && start < stream.length) units.push(stream.subarray(start));
  return units;
}

/** NAL units behind their lengths, four bytes each, as a frame in an MP4 file holds them. */
export function lengthPrefixed(units: readonly Uint8Array[]): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(units.reduce((sum, unit) => sum + 4 + unit.length, 0));
  const view = new DataView(out.buffer);
  let at = 0;
  for (const unit of units) {
    view.setUint32(at, unit.length);
    out.set(unit, at + 4);
    at += 4 + unit.length;
  }
  return out;
}

/** The decoder's configuration (avcC) for 8-bit 4:2:0 video, from its parameter sets. */
export function avcConfig(sps: Uint8Array, pps: Uint8Array): Uint8Array {
  const profile = sps[1]!;
  const sets = [
    0xe1,
    sps.length >> 8,
    sps.length & 255,
    ...sps,
    1,
    pps.length >> 8,
    pps.length & 255,
    ...pps,
  ];
  // The High profiles say the chroma format and the bit depths as well.
  const high = [100, 110, 122, 244, 44].includes(profile) ? [0xfd, 0xf8, 0xf8, 0] : [];
  return Uint8Array.from([1, profile, sps[2]!, sps[3]!, 0xff, ...sets, ...high]);
}

/** A frame as an encoder gave it, and whether a player can start at it. */
export interface Encoded {
  data: Uint8Array<ArrayBuffer>;
  key: boolean;
}

/**
 * The frames of an encoder as an MP4 file holds them, with the decoder's configuration. An encoder that
 * gives the configuration beside its frames (`beside`) gives them as NAL units behind their lengths already;
 * one that does not gives a byte stream. Null when there is no frame, or no configuration anywhere.
 */
export function videoSamples(
  frames: readonly Encoded[],
  beside: Uint8Array | null,
): { config: Uint8Array; samples: Encoded[] } | null {
  if (!frames.length) return null;
  if (beside) return { config: beside, samples: [...frames] };
  const converted = frames.map(frame => ({ ...fromByteStream(frame.data), key: frame.key }));
  const config = converted.find(frame => frame.config)?.config;
  return config ? { config, samples: converted.map(({ data, key }) => ({ data, key })) } : null;
}

/**
 * One frame of a byte stream as an MP4 file holds it, and the decoder's configuration when the frame
 * carries one (a key frame does).
 */
export function fromByteStream(stream: Uint8Array): {
  data: Uint8Array<ArrayBuffer>;
  config: Uint8Array | null;
} {
  const units = nalUnits(stream);
  const type = (unit: Uint8Array) => unit[0]! & 31;
  const sps = units.find(unit => type(unit) === SPS);
  const pps = units.find(unit => type(unit) === PPS);
  return {
    data: lengthPrefixed(units.filter(unit => !OUTSIDE.has(type(unit)))),
    config: sps && pps ? avcConfig(sps, pps) : null,
  };
}
