// The colours the keyboard's pads (keyboard.ts) make for themselves, one hue per pad around the
// wheel, and the ink of the note name on each, which reads on it at 4.5:1 or better.
import { contrastRatio, luminance } from '../contrast.ts';

/** Saturation and lightness (%) of the pad colours den-kit makes: one hue per pad around the wheel. */
export const PAD_PALETTES: Readonly<Record<string, readonly [number, number]>> = {
  rainbow: [85, 58],
  pastel: [70, 80],
};
/** sRGB (0..255, rounded) of hsl(h s% l%). */
function rgbOf(h: number, s: number, l: number): [number, number, number] {
  const a = (s / 100) * Math.min(l / 100, 1 - l / 100);
  const f = (n: number) => {
    const k = (n + h / 30) % 12;
    return Math.round(255 * (l / 100 - a * Math.max(-1, Math.min(k - 3, 9 - k, 1))));
  };
  return [f(0), f(8), f(4)];
}
/**
 * The ink of the note name on a pad of colour hsl(h s% l%), and its contrast: the deepest shade of
 * the pad's own colour that reads on it (4.5:1), or else white or black, whichever reads better.
 */
export function padInk(h: number, s: number, l: number): { ink: string; contrast: number } {
  const pad = rgbOf(h, s, l),
    back = luminance(...pad);
  const inks = [
    ...[30, 15, 5].map(share => ({
      ink: `color-mix(in srgb, var(--c) ${share}%, #000)`,
      rgb: pad.map(v => Math.round((v * share) / 100)) as [number, number, number],
    })),
    { ink: '#fff', rgb: [255, 255, 255] as [number, number, number] },
    { ink: '#000', rgb: [0, 0, 0] as [number, number, number] },
  ].map(({ ink, rgb }) => ({ ink, contrast: contrastRatio(back, luminance(...rgb)) }));
  return (
    inks.find(i => i.contrast >= 4.5) ?? inks.reduce((a, b) => (b.contrast > a.contrast ? b : a))
  );
}
