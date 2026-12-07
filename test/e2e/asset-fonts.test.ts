// A work's own fonts on the plugin screen, in the browser. Two fonts whose paths
// differ only in a space, a symbol or case each show as themselves, and plugin CSS
// that names a font by its `dk-asset-` family shows that font, also in the picture
// the plugin check takes.
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { kitRoot, openKit, startHarness, waitCompiled, type Harness } from './harness.ts';

const fontFile = (name: string) =>
  Array.from(readFileSync(join(kitRoot, 'node_modules/@fontsource', name)));

let h: Harness;
before(async () => {
  h = await startHarness({ bridge: false });
});
after(async () => {
  await h?.close();
});

describe("a work's own fonts", () => {
  it('two fonts whose paths differ only in a space, a symbol or case each show as themselves; CSS can name the dk-asset- family', async () => {
    const { page, errors } = await openKit(h);
    await waitCompiled(page);
    const caveat = fontFile('caveat/files/caveat-latin-400-normal.woff2');
    const bebas = fontFile('bebas-neue/files/bebas-neue-latin-400-normal.woff2');
    const added = await page.evaluate(
      async ([caveat, bebas]) => {
        const k = (window as any).__kit;
        const add = async (bytes: number[], name: string) =>
          (await k.addAssetFile(new File([new Uint8Array(bytes)], name, { type: 'font/woff2' })))
            ?.id;
        return [
          await add(caveat, 'Title Font.woff2'),
          await add(bebas, 'Title_Font.woff2'),
          await add(caveat, 'caveat.woff2'),
          await add(bebas, 'bebas.woff2'),
          await add(caveat, 'Title.woff2'),
          await add(bebas, 'title.woff2'),
        ];
      },
      [caveat, bebas] as const,
    );
    assert.deepEqual(added, [
      'assets/Title Font.woff2',
      'assets/Title_Font.woff2',
      'assets/caveat.woff2',
      'assets/bebas.woff2',
      'assets/Title.woff2',
      'assets/title.woff2',
    ]);
    const ok = await page.evaluate(() => {
      const k = (window as any).__kit;
      const text = (id: string, y: number, font?: string) => ({
        op: 'addElement',
        element: {
          id,
          kind: 'text',
          text: 'Hamburgefonstiv',
          rect: { x: 10, y, w: 460, h: 50 },
          textStyle: { size: 32, ...(font ? { font } : {}) },
        },
      });
      return k.commit([
        text('spaced', 10, 'assets/Title Font.woff2'),
        text('underscored', 60, 'assets/Title_Font.woff2'),
        text('caveat', 110, 'assets/caveat.woff2'),
        text('bebas', 160, 'assets/bebas.woff2'),
        text('capital', 210, 'assets/Title.woff2'),
        text('small', 260, 'assets/title.woff2'),
        text('named', 310),
        {
          op: 'setLook',
          look: {
            css: '[data-element=named] .text { font-family: "dk-asset-assets_caveat_woff2", monospace !important; }',
          },
        },
      ]).ok;
    });
    assert.equal(ok, true);
    await page.keyboard.press('Control+Alt+KeyE');
    await page.waitForSelector('[data-testid=plugin-view] [data-element=named]');
    // The width of each text's letters, once every font on the page has loaded.
    const widths: Record<string, number> = await page.evaluate(async () => {
      await document.fonts.ready;
      const out: Record<string, number> = {};
      for (const id of ['spaced', 'underscored', 'caveat', 'bebas', 'capital', 'small', 'named']) {
        const el = document.querySelector(`[data-testid=plugin-view] [data-element=${id}] .text`)!;
        const range = document.createRange();
        range.selectNodeContents(el);
        out[id] = Math.round(range.getBoundingClientRect().width * 10) / 10;
      }
      return out;
    });
    assert.notEqual(widths.caveat, widths.bebas, 'the two fonts are told apart by width');
    assert.equal(widths.spaced, widths.caveat, '"Title Font" shows Caveat');
    assert.equal(widths.underscored, widths.bebas, '"Title_Font" shows Bebas Neue');
    assert.equal(widths.capital, widths.caveat, '"Title" shows Caveat');
    assert.equal(widths.small, widths.bebas, '"title" shows Bebas Neue');
    assert.equal(widths.named, widths.caveat, 'CSS naming the dk-asset- family shows that font');
    // The plugin check's picture: the text named by CSS looks as it does set in Caveat directly,
    // and not as it does in the theme's font.
    const pictures: string[] = await page.evaluate(async () => {
      const k = (window as any).__kit;
      const variant = (font: string | null) => {
        const doc = JSON.parse(JSON.stringify(k.doc.value));
        if (font === null) return doc;
        delete doc.ui.look.css;
        const named = doc.ui.elements.named;
        named.textStyle = { size: 32, ...(font ? { font } : {}) };
        return doc;
      };
      const out: string[] = [];
      for (const doc of [variant(null), variant('assets/caveat.woff2'), variant('')]) {
        const r = await k.look({ picture: true, doc });
        out.push(Array.from(r.png as Uint8Array).join(','));
      }
      return out;
    });
    assert.equal(pictures[0], pictures[1], 'the picture shows the CSS-named text in Caveat');
    assert.notEqual(pictures[1], pictures[2], 'Caveat and the theme font look different');
    assert.deepEqual(errors, []);
  });
});
