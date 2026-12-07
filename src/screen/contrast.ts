// The WCAG contrast of two colours: the plugin screen's checks (checks.ts) and the ready-made
// controls that pick a readable ink for a colour they make (widgets/pads.ts) read it here.

/** WCAG relative luminance of an sRGB colour (0..255). */
export function luminance(r: number, g: number, b: number): number {
  const c = (v: number) => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * c(r) + 0.7152 * c(g) + 0.0722 * c(b);
}
export const contrastRatio = (l1: number, l2: number) =>
  (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
