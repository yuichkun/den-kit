// The families a font asset is registered under: its own, which no other path
// shares, and the one plugin CSS may name, which paths differing only in symbols or case share.
import { describe, expect, it } from 'vite-plus/test';
import { assetFontFamilies, assetFontFamily, fontStack } from '../../../src/work/ui.ts';

describe("a font asset's families", () => {
  it('paths that differ only in a space, a symbol or case get families of their own', () => {
    const paths = [
      'assets/Title Font.woff2',
      'assets/Title_Font.woff2',
      'assets/Title.Font.woff2',
      'assets/Title@Font.woff2',
      'assets/Title+Font.woff2',
      'assets/Title/Font.woff2',
      'assets/Title_20_Font.woff2',
      'assets/title font.woff2',
      'assets/TITLE FONT.woff2',
    ];
    // The page matches families without regard to case.
    expect(new Set(paths.map(p => assetFontFamily(p).toLowerCase())).size).toBe(paths.length);
    expect(assetFontFamily('assets/Title Font.woff2')).toBe(
      'dk-font-assets_2f__54_itle_20__46_ont_2e_woff2',
    );
    expect(fontStack('assets/Title Font.woff2')).toBe(
      '"dk-font-assets_2f__54_itle_20__46_ont_2e_woff2", system-ui, sans-serif',
    );
  });

  it('is also registered under the family plugin CSS may name it by', () => {
    expect(assetFontFamilies('assets/Title Font.woff2')).toEqual([
      'dk-font-assets_2f__54_itle_20__46_ont_2e_woff2',
      'dk-asset-assets_Title_Font_woff2',
    ]);
  });
});
