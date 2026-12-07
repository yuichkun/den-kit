// The note names on the keyboard's pads read on every colour den-kit makes for a pad
// (src/screen/widgets/pads.ts).
import { describe, expect, it } from 'vite-plus/test';
import { PAD_PALETTES, padInk } from '../../../src/screen/widgets/pads.ts';

describe('pad ink', () => {
  it('reads at 4.5:1 on every hue of every palette den-kit makes', () => {
    const faint = Object.entries(PAD_PALETTES).flatMap(([palette, [s, l]]) =>
      Array.from({ length: 360 }, (_, h) => ({ palette, h, ...padInk(h, s, l) })).filter(
        p => p.contrast < 4.5,
      ),
    );
    expect(faint).toEqual([]);
  });

  it("keeps a deep shade of the pad's colour where that reads", () => {
    // Pastel pads are light: the shade they always had reads on them.
    expect(padInk(120, ...PAD_PALETTES.pastel!).ink).toBe('color-mix(in srgb, var(--c) 30%, #000)');
    // A saturated blue is too dark for any shade of itself: white reads on it.
    expect(padInk(225, ...PAD_PALETTES.rainbow!).ink).toBe('#fff');
  });
});
