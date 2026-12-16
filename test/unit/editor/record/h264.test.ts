import { describe, expect, it } from 'vite-plus/test';
import {
  avcConfig,
  fromByteStream,
  lengthPrefixed,
  nalUnits,
  videoSamples,
} from '../../../../src/editor/record/h264.ts';

const sps = [0x67, 100, 0, 51, 0xac];
const pps = [0x68, 0xee, 0x3c];
const slice = [0x65, 0x88, 0x84, 0, 0x2f];

describe('H.264 from an encoder that gives a byte stream', () => {
  it('finds the NAL units between start codes of either length', () => {
    const stream = Uint8Array.from([0, 0, 0, 1, ...sps, 0, 0, 1, ...pps, 0, 0, 0, 1, ...slice]);
    expect(nalUnits(stream).map(unit => [...unit])).toEqual([sps, pps, slice]);
  });

  it('keeps zero bytes that are inside a NAL unit', () => {
    const stream = Uint8Array.from([0, 0, 1, 0x65, 1, 0, 2, 0, 0, 1, 0x41, 3]);
    expect(nalUnits(stream).map(unit => [...unit])).toEqual([
      [0x65, 1, 0, 2],
      [0x41, 3],
    ]);
  });

  it('puts each NAL unit behind its length', () => {
    expect([...lengthPrefixed([Uint8Array.from(slice), Uint8Array.of(0x41, 3)])]).toEqual([
      0,
      0,
      0,
      5,
      ...slice,
      0,
      0,
      0,
      2,
      0x41,
      3,
    ]);
  });

  it("makes the decoder's configuration from the parameter sets of a key frame", () => {
    const config = avcConfig(Uint8Array.from(sps), Uint8Array.from(pps));
    expect([...config]).toEqual([
      1,
      100,
      0,
      51,
      0xff,
      0xe1,
      0,
      sps.length,
      ...sps,
      1,
      0,
      pps.length,
      ...pps,
      0xfd,
      0xf8,
      0xf8,
      0,
    ]);
  });

  it('keeps the configuration and the marks between frames out of a frame', () => {
    const aud = [0x09, 0xf0];
    const key = fromByteStream(
      Uint8Array.from([
        0,
        0,
        0,
        1,
        ...aud,
        0,
        0,
        0,
        1,
        ...sps,
        0,
        0,
        0,
        1,
        ...pps,
        0,
        0,
        1,
        ...slice,
      ]),
    );
    expect([...key.data]).toEqual([0, 0, 0, slice.length, ...slice]);
    expect(key.config).toEqual(avcConfig(Uint8Array.from(sps), Uint8Array.from(pps)));
    const later = fromByteStream(Uint8Array.from([0, 0, 0, 1, 0x41, 3]));
    expect([...later.data]).toEqual([0, 0, 0, 2, 0x41, 3]);
    expect(later.config).toBeNull();
  });

  it('takes frames that come with their configuration beside them as they are', () => {
    const beside = Uint8Array.of(1, 100, 0, 51);
    const frames = [{ data: Uint8Array.of(0, 0, 1, 44, 0x65), key: true }];
    expect(videoSamples(frames, beside)).toEqual({ config: beside, samples: frames });
  });

  it('converts the frames of a byte stream, and finds the configuration in a key frame', () => {
    const key = Uint8Array.from([0, 0, 0, 1, ...sps, 0, 0, 0, 1, ...pps, 0, 0, 1, ...slice]);
    const later = Uint8Array.from([0, 0, 0, 1, 0x41, 3]);
    expect(
      videoSamples(
        [
          { data: key, key: true },
          { data: later, key: false },
        ],
        null,
      ),
    ).toEqual({
      config: avcConfig(Uint8Array.from(sps), Uint8Array.from(pps)),
      samples: [
        { data: Uint8Array.from([0, 0, 0, slice.length, ...slice]), key: true },
        { data: Uint8Array.from([0, 0, 0, 2, 0x41, 3]), key: false },
      ],
    });
  });

  it('gives nothing without frames, or without a configuration anywhere', () => {
    expect(videoSamples([], Uint8Array.of(1))).toBeNull();
    expect(
      videoSamples([{ data: Uint8Array.of(0, 0, 0, 1, 0x41, 3), key: false }], null),
    ).toBeNull();
  });
});
