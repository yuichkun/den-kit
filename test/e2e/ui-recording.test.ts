// The pictures for a UI recording, before encoding. Shape Drums has live canvases and a Beat
// switch whose colour shows whether a click reached the work and appeared in the recording.
import assert from 'node:assert/strict';
import { after, before, it } from 'node:test';
import type { Locator } from 'playwright';
import { openKit, startHarness, type Harness } from './harness.ts';

let h: Harness;
before(async () => {
  h = await startHarness({ bridge: false });
});
after(async () => {
  await h?.close();
});

async function drums(initScript?: string) {
  const { page, errors } = await openKit(h, { startScreen: true, start: false, initScript });
  await page.locator('[data-work=toy]').click();
  await page.getByTestId('view-ui').click();
  await page.getByTestId('plugin-play').click();
  const screen = page.getByTestId('ui-view').getByTestId('plugin-screen');
  await screen.locator('[data-canvas-state=drawn]').first().waitFor();
  return { page, errors, screen };
}

const record = (screen: Locator) =>
  screen.evaluateHandle(async el => {
    const { panelVideo } = await import('/src/screen/panel-video.ts' as string);
    const { panelSize } = await import('/src/editor/record/format.ts' as string);
    return panelVideo(el, panelSize);
  });

it('keeps drawing the live panel at the video size when the window shrinks', async t => {
  const { page, screen, errors } = await drums();
  try {
    const supported = await page.evaluate(
      () =>
        'drawElementImage' in CanvasRenderingContext2D.prototype &&
        'requestPaint' in HTMLCanvasElement.prototype &&
        'content' in HTMLCanvasElement.prototype &&
        'moveBefore' in Element.prototype,
    );
    if (!supported) return t.skip('This browser cannot draw an element into a canvas.');
    const panel = await screen.getByTestId('panel').elementHandle();
    const beat = screen.locator('[data-widget=tbeat] dk-toggle');
    const floor = await screen.evaluateHandle(el =>
      el.querySelector<HTMLCanvasElement>('[data-canvas-state] canvas')!,
    );
    const pad = await screen.evaluateHandle(el =>
      el
        .querySelector('[data-widget=pads6] dk-keyboard')!
        .shadowRoot!.querySelector<HTMLElement>('[data-note]')!,
    );
    const before = (await screen.boundingBox())!;
    const video = await record(screen);
    const canvas = await video.evaluateHandle(source => source.canvas as HTMLCanvasElement);
    // Sample the button above its label and the cream BOUNCE text drawn by a worker.
    const picture = (on: boolean) =>
      page.waitForFunction(
        ({ canvas, floor, on }) => {
          if (floor.width !== 1572 || floor.height !== 1200) return false;
          const ctx = canvas.getContext('2d')!;
          const [r, g, b, a] = ctx.getImageData(600, 538, 1, 1).data;
          const button = on ? r > 220 && g < 100 && b < 75 : r < 70 && g < 35 && b > 30;
          if (a !== 255 || !button) return false;
          const label = ctx.getImageData(1280, 300, 210, 42).data;
          return label.some((v, i) => i % 4 === 1 && v > 210 && label[i + 1] > 200);
        },
        { canvas, floor, on },
      );
    await picture(false);
    await page.setViewportSize({ width: 640, height: 423 });
    await beat.click();
    await picture(true);
    assert.ok((await screen.boundingBox())!.width < before.width);
    assert.deepEqual(await canvas.evaluate(c => [c.width, c.height]), [1572, 1200]);

    // A state-preserving move leaves the pad and its pointer handlers intact.
    await pad.asElement()!.hover();
    await page.mouse.down();
    const keyboard = screen.locator('[data-widget=pads6] dk-keyboard');
    assert.equal(await keyboard.getAttribute('held'), '60');
    await video.evaluate(source => source.stop());
    await page.mouse.up();
    assert.equal(await keyboard.getAttribute('held'), '');
    assert.equal(await pad.evaluate(el => el.isConnected), true);
    assert.ok(
      await screen.evaluate(
        (el, original) => el.querySelector('[data-testid=panel]') === original,
        panel,
      ),
    );
    assert.equal(await canvas.evaluate(c => c.isConnected), false);
    await page.waitForFunction(el => el.isConnected && el.width < 760, floor);
    await beat.click();
    assert.equal(await beat.getAttribute('aria-checked'), 'false');
    assert.deepEqual(errors, []);
  } finally {
    await page.close();
  }
});

it('leaves the panel playable when the browser cannot draw an element', async () => {
  const { page, screen, errors } = await drums(
    'delete CanvasRenderingContext2D.prototype.drawElementImage;',
  );
  try {
    const video = await record(screen);
    assert.equal(await video.jsonValue(), null);
    const beat = screen.locator('[data-widget=tbeat] dk-toggle');
    await beat.click();
    assert.equal(await beat.getAttribute('aria-checked'), 'true');
    assert.deepEqual(errors, []);
  } finally {
    await page.close();
  }
});

it('restores the live panel if drawing fails or a code part is present', async t => {
  const { page, screen, errors } = await drums();
  try {
    if (!(await page.evaluate(() => 'drawElementImage' in CanvasRenderingContext2D.prototype)))
      return t.skip('This browser cannot draw an element into a canvas.');
    const panel = screen.getByTestId('panel');
    await panel.evaluate(el => el.appendChild(document.createElement('iframe')));
    assert.equal(await (await record(screen)).jsonValue(), null);
    await panel.locator('iframe').evaluate(el => el.remove());
    await page.evaluate(() => {
      Object.defineProperty(CanvasRenderingContext2D.prototype, 'drawElementImage', {
        value() {
          throw new Error('No drawable content.');
        },
      });
    });
    assert.equal(await (await record(screen)).jsonValue(), null);
    assert.equal(await screen.locator('canvas[content]').count(), 0);
    assert.equal(await panel.getAttribute('drawable'), null);
    assert.deepEqual(errors, []);
  } finally {
    await page.close();
  }
});
