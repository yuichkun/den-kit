// What a video recording is made as: its frame rate, its size, and how its video and sound are encoded.
// The file is meant to be posted as it is: H.264 and AAC in MP4 at a fixed frame rate play everywhere.

/** Frames a second. Every frame lasts as long as the others. */
export const FPS = 30;
/** A video is at most this long on its longer side and this long on its shorter one. */
const MAX_LONG = 1920;
const MAX_SHORT = 1200;

export const AUDIO = {
  codec: 'mp4a.40.2',
  sampleRate: 48000,
  numberOfChannels: 2,
  bitrate: 192_000,
} as const;

/**
 * How large a browser draws what it records, in pixels, for something `width` × `height` CSS pixels on the
 * screen: at up to twice its size, sharper than the screen shows it (Chromium draws a captured page at up to
 * twice its scale when the capture asks for that much, and never more), or at the screen's own scale where
 * that is higher.
 */
export function drawnSize(
  width: number,
  height: number,
  pixelRatio: number,
): { width: number; height: number } {
  const scale = Math.max(2, pixelRatio);
  return { width: Math.round(width * scale), height: Math.round(height * scale) };
}

/** The size of the video of a picture of `width` × `height` pixels: never larger, and even on both sides. */
export function videoSize(
  width: number,
  height: number,
  target: 'window' | 'ui' = 'window',
): { width: number; height: number } {
  const long = Math.max(width, height);
  const short = Math.min(width, height);
  const scale = Math.min(1, MAX_LONG / long, MAX_SHORT / short);
  // A fitted UI can span fractional CSS pixels. Round a reduced side to the nearest even
  // pixel so a fraction lost in drawnSize doesn't turn a 16:9 picture into 1920 × 1078.
  const round = target === 'ui' ? Math.round : Math.floor;
  const even = (side: number) =>
    Math.max(2, Math.min(Math.floor(side / 2), round((side * scale) / 2)) * 2);
  return { width: even(width), height: even(height) };
}

/** How a video of that size is encoded. */
export function videoConfig(width: number, height: number): VideoEncoderConfig {
  // Level 4.0 holds frames up to 8192 macroblocks (1920 × 1088); larger ones need level 5.1.
  const macroblocks = Math.ceil(width / 16) * Math.ceil(height / 16);
  return {
    codec: macroblocks <= 8192 ? 'avc1.640028' : 'avc1.640033',
    width,
    height,
    framerate: FPS,
    bitrate: Math.max(2_000_000, Math.round(width * height * FPS * 0.13)),
    avc: { format: 'avc' },
  };
}
