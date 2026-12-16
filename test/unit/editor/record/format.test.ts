import { describe, expect, it } from 'vite-plus/test';
import { videoConfig, videoSize } from '../../../../src/editor/record/format.ts';

describe('the size of a video', () => {
  it('is the size of the picture when that fits, with even sides', () => {
    expect(videoSize(1280, 720)).toEqual({ width: 1280, height: 720 });
    expect(videoSize(1139, 641)).toEqual({ width: 1138, height: 640 });
  });

  it('is at most 1920 on the longer side and 1200 on the shorter, whichever way round', () => {
    expect(videoSize(2880, 1800)).toEqual({ width: 1920, height: 1200 });
    expect(videoSize(1800, 2880)).toEqual({ width: 1200, height: 1920 });
    expect(videoSize(3840, 1600)).toEqual({ width: 1920, height: 800 });
    expect(videoSize(2000, 2000)).toEqual({ width: 1200, height: 1200 });
  });
});

describe('how a video is encoded', () => {
  it('is H.264 at 30 frames a second, at a level that holds the frame', () => {
    expect(videoConfig(1920, 1080)).toMatchObject({
      codec: 'avc1.640028',
      width: 1920,
      height: 1080,
      framerate: 30,
      avc: { format: 'avc' },
    });
    expect(videoConfig(1920, 1200).codec).toBe('avc1.640033');
    expect(videoConfig(1200, 1920).codec).toBe('avc1.640033');
  });

  it('spends more bits on a larger picture, and enough on a small one', () => {
    expect(videoConfig(320, 240).bitrate).toBe(2_000_000);
    expect(videoConfig(1920, 1200).bitrate).toBeGreaterThan(videoConfig(1280, 720).bitrate!);
  });
});
