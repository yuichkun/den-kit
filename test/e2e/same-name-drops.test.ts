// Two drops, the second while the first is still being kept, of files whose names give
// the same path (a name only in Japanese gives file.png or file.wav): on the plugin each
// picture shows itself, and on the patch each sound gets its Sampler and its own file.
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { Page } from 'playwright';
import { openKit, startHarness, waitCompiled, type Harness } from './harness.ts';

const kit = (page: Page, fn: (k: any) => unknown): Promise<any> =>
  page.evaluate(`(${fn.toString()})(window.__kit)`);

let h: Harness;
before(async () => {
  h = await startHarness({ bridge: false });
});
after(async () => {
  await h?.close();
});

/** Drops each file on `selector` on its own, back to back, as two quick drops do. */
async function dropOneByOne(page: Page, selector: string, kind: 'picture' | 'sound') {
  await page.evaluate(
    async ({ selector, kind }) => {
      const picture = (color: string) =>
        new Promise<Blob>(resolve => {
          const canvas = document.createElement('canvas');
          canvas.width = canvas.height = 4;
          const g = canvas.getContext('2d')!;
          g.fillStyle = color;
          g.fillRect(0, 0, 4, 4);
          canvas.toBlob(b => resolve(b!), 'image/png');
        });
      const sound = (frames: number) => {
        const view = new DataView(new ArrayBuffer(44 + frames * 2));
        const text = (at: number, s: string) =>
          [...s].forEach((c, i) => view.setUint8(at + i, c.charCodeAt(0)));
        text(0, 'RIFF');
        view.setUint32(4, 36 + frames * 2, true);
        text(8, 'WAVE');
        text(12, 'fmt ');
        view.setUint32(16, 16, true);
        view.setUint16(20, 1, true);
        view.setUint16(22, 1, true);
        view.setUint32(24, 48000, true);
        view.setUint32(28, 96000, true);
        view.setUint16(32, 2, true);
        view.setUint16(34, 16, true);
        text(36, 'data');
        view.setUint32(40, frames * 2, true);
        return new Blob([view.buffer], { type: 'audio/wav' });
      };
      const files =
        kind === 'picture'
          ? [
              new File([await picture('#f00')], '写真.png', { type: 'image/png' }),
              new File([await picture('#00f')], '背景.png', { type: 'image/png' }),
            ]
          : [
              new File([sound(4800)], 'キック.wav', { type: 'audio/wav' }),
              new File([sound(2400)], 'スネア.wav', { type: 'audio/wav' }),
            ];
      const target = document.querySelector(selector)!;
      const box = target.getBoundingClientRect();
      for (const file of files) {
        const dataTransfer = new DataTransfer();
        dataTransfer.items.add(file);
        target.dispatchEvent(
          new DragEvent('drop', {
            dataTransfer,
            bubbles: true,
            cancelable: true,
            clientX: box.left + box.width / 2,
            clientY: box.top + box.height / 2,
          }),
        );
      }
    },
    { selector, kind },
  );
}
const warnings = (page: Page): Promise<string[]> =>
  kit(page, k => k.toasts.value.filter((t: any) => t.kind !== 'info').map((t: any) => t.text));

describe('two quick drops of files whose names give the same path', () => {
  it('on the plugin: each picture is kept and shows itself', async () => {
    const { page, errors } = await openKit(h);
    await waitCompiled(page);
    await page.keyboard.press('Control+Alt+KeyE');
    await page.waitForSelector('[data-testid=plugin-view]');
    await page.keyboard.press('Control+KeyE');
    await page.waitForSelector('[data-testid=plugin-edit].active');
    await dropOneByOne(page, '[data-testid=plugin-view] .stage', 'picture');
    const pictures = () =>
      kit(page, k =>
        Object.values<any>(k.doc.value.ui.elements)
          .filter((e: any) => e.kind === 'image')
          .map((e: any) => [e.asset, k.doc.value.files[e.asset]?.hash]),
      );
    await page.waitForFunction(
      () =>
        Object.values<any>((window as any).__kit.doc.value.ui.elements).filter(
          (e: any) => e.kind === 'image',
        ).length === 2,
    );
    const shown: Array<[string, string]> = await pictures();
    assert.deepEqual(shown.map(([path]) => path).sort(), ['assets/file-2.png', 'assets/file.png']);
    assert.notEqual(shown[0]![1], shown[1]![1], 'each picture shows its own file');
    assert.deepEqual(await warnings(page), []);
    assert.deepEqual(errors, []);
    await page.close();
  });

  it('on the patch: each sound gets its Sampler and its own file', async () => {
    const { page, errors } = await openKit(h);
    await waitCompiled(page);
    await dropOneByOne(page, '[data-testid=patch-view]', 'sound');
    const samplers = () =>
      kit(page, k =>
        Object.values<any>(k.doc.value.nodes)
          .filter((n: any) => n.type === 'den.samplePlayer')
          .map((n: any) => [n.label, k.doc.value.files[n.config.sound]?.bytes])
          .sort(),
      );
    await page.waitForFunction(
      () =>
        Object.values<any>((window as any).__kit.doc.value.nodes).filter(
          (n: any) => n.type === 'den.samplePlayer',
        ).length === 2,
    );
    assert.deepEqual(await samplers(), [
      ['キック', 44 + 4800 * 2],
      ['スネア', 44 + 2400 * 2],
    ]);
    assert.deepEqual(await warnings(page), []);
    assert.deepEqual(errors, []);
    await page.close();
  });
});
