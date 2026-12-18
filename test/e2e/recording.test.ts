// Recording from den-kit (src/editor/record), in the development host: the sound alone is saved as a WAV
// file of what the speakers got, named after the work; what cannot be recorded where den-kit runs is shown
// as out of reach, with why; a frame shows what a video will hold, and the UI fits the recording area.
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import type { Page } from 'playwright';
import { openKit, startHarness, waitCompiled, type Harness } from './harness.ts';

let h: Harness;
before(async () => {
  h = await startHarness();
});
after(async () => {
  await h?.close();
});

const kit = (page: Page, fn: (k: any) => unknown): Promise<any> =>
  page.evaluate(`(${fn.toString()})(window.__kit)`);
const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

/** A browser that says it cannot encode video. */
const NO_VIDEO = `delete window.VideoEncoder;`;
/** A browser that says it can encode what den-kit records, whatever it can. */
const VIDEO = `
  const yes = async () => ({ supported: true });
  window.VideoEncoder = Object.assign(window.VideoEncoder ?? function () {}, { isConfigSupported: yes });
  window.AudioEncoder = Object.assign(window.AudioEncoder ?? function () {}, { isConfigSupported: yes });
  window.MediaStreamTrackProcessor ??= function () {};
`;

describe('recording', () => {
  it('saves the sound alone as a WAV file of what the speakers got, named after the work', async () => {
    const { page, errors } = await openKit(h);
    try {
      await waitCompiled(page);
      await page.click('[data-testid=rec-open]');
      await page.click('[data-testid=rec-audio]');
      await page.click('[data-testid=rec-start]');
      const stop = page.locator('[data-testid=rec-stop]');
      await stop.waitFor();
      assert.equal(await page.locator('[data-testid=rec-menu]').count(), 0);
      await kit(page, k => k.engine.noteOn(48, 100));
      await sleep(1200);
      assert.match(await stop.innerText(), /^0:0[12]$/);
      const [download] = await Promise.all([page.waitForEvent('download'), stop.click()]);
      await page.locator('[data-testid=rec-open]').waitFor();
      const name: string = await kit(page, k => k.doc.value.name);
      assert.equal(download.suggestedFilename(), `${name.replace(/ /g, '_')}.wav`);
      const bytes = await readFile(await download.path());
      const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
      assert.equal(bytes.subarray(0, 4).toString(), 'RIFF');
      assert.equal(view.getUint16(20, true), 3, '32-bit float samples');
      assert.equal(view.getUint16(22, true), 2, 'two channels');
      assert.equal(view.getUint32(24, true), 48000);
      const frames = view.getUint32(46, true);
      assert.equal(bytes.length, 58 + frames * 8);
      assert.ok(frames > 48000 && frames < 48000 * 4, `about as long as it ran: ${frames} frames`);
      let peak = 0;
      for (let at = 58; at < bytes.length; at += 4)
        peak = Math.max(peak, Math.abs(view.getFloat32(at, true)));
      assert.ok(peak > 0.01 && peak <= 1, `the note is in the file: peak ${peak}`);
      assert.deepEqual(errors, []);
    } finally {
      await page.close();
    }
  });

  it('shows a video as out of reach, with why, where the browser cannot make one', async () => {
    const { page, errors } = await openKit(h, { initScript: NO_VIDEO });
    try {
      await page.click('[data-testid=rec-open]');
      for (const tile of ['window', 'ui'])
        assert.equal(await page.locator(`[data-testid=rec-${tile}]`).isDisabled(), true);
      assert.equal(
        await page.locator('[data-testid=rec-audio]').getAttribute('aria-pressed'),
        'true',
      );
      assert.deepEqual(await page.locator('[data-testid=rec-why]').allInnerTexts(), [
        'This computer cannot make MP4 video.',
      ]);
      assert.equal(await page.locator('[data-testid=rec-mark]').count(), 0);
      assert.equal(await page.locator('[data-testid=rec-frame]').count(), 0);
      await page.keyboard.press('Escape');
      assert.equal(await page.locator('[data-testid=rec-menu]').count(), 0);
      assert.deepEqual(errors, []);
    } finally {
      await page.close();
    }
  });

  it('frames what a video will hold while the person chooses, with the mark where it will be', async () => {
    const { page, errors } = await openKit(h, { initScript: VIDEO });
    try {
      await waitCompiled(page);
      await page.click('[data-testid=rec-open]');
      await page.click('[data-testid=rec-window]');
      const frame = page.locator('[data-testid=rec-frame]');
      await frame.waitFor();
      assert.deepEqual(await frame.boundingBox(), { x: 0, y: 0, width: 1440, height: 900 });
      assert.equal(await frame.locator('canvas').count(), 1);
      await page.uncheck('[data-testid=rec-mark]');
      assert.equal(await frame.locator('canvas').count(), 0);
      assert.equal(await page.locator('[data-testid=rec-mark-plan]').count(), 0);

      // The plugin screen alone: the UI view comes up, and the frame is around the plugin screen.
      await page.click('[data-testid=rec-ui]');
      await page.locator('[data-testid=ui-view]').waitFor();
      const screen = page.locator('[data-testid=ui-view] [data-testid=plugin-screen]');
      await page.waitForFunction(() => {
        const frame = document.querySelector('[data-testid=rec-frame]')?.getBoundingClientRect();
        const screen = document
          .querySelector('[data-testid=ui-view] [data-testid=plugin-screen]')
          ?.getBoundingClientRect();
        return !!frame && !!screen && frame.width > 0 && Math.abs(frame.left - screen.left) < 1;
      });
      assert.deepEqual(await frame.boundingBox(), await screen.boundingBox());
      assert.deepEqual(
        await screen.boundingBox(),
        await page.locator('[data-testid=ui-view] [data-testid=panel]').boundingBox(),
      );

      await page.click('[data-testid=rec-audio]');
      assert.equal(await frame.count(), 0);
      assert.deepEqual(errors, []);
    } finally {
      await page.close();
    }
  });

  it('fits the same playable UI below the toolbar while Sound and Code remain in reach', async () => {
    const viewport = { width: 1280, height: 800 };
    const { page, errors } = await openKit(h, { initScript: VIDEO, viewport });
    try {
      await waitCompiled(page);
      // Exercise the menu and recorder without the browser's permission prompt or video encoders.
      await kit(page, k => {
        k.commit([{ op: 'setPanelSize', width: 640, height: 360 }]);
        k.recorder.parts.begin = async () => ({
          finish: async () => ({ file: new Blob(), extension: 'mp4' }),
        });
        k.recorder.parts.save = () => {};
      });
      const button = (id: string) => page.getByTestId(id).click();
      const ui = page.getByTestId('ui-view');
      const screen = ui.getByTestId('plugin-screen');
      const stop = page.getByTestId('rec-stop');
      await button('view-ui');
      await button('plugin-edit');
      const workspace = await page.getByTestId('workspace').boundingBox();
      const element = await screen.elementHandle();
      await button('rec-open');
      await button('rec-ui');
      await button('rec-start');
      await stop.waitFor();
      await page.waitForFunction(el => el.getBoundingClientRect().width === innerWidth, element);
      const fitted = (await screen.boundingBox())!;
      assert.equal(fitted.height, 720);
      assert.ok(fitted.y >= (await page.locator('.toolbar').boundingBox())!.height);
      assert.equal(await page.evaluate(() => !!document.fullscreenElement), false);
      assert.equal(await page.getByTestId('inspector-dock').isVisible(), false);
      assert.equal(await page.getByTestId('ai-dock').isVisible(), false);
      await page.keyboard.press('Control+e');
      assert.ok(await ui.locator('.stage:not(.editing)').isVisible());
      await page.keyboard.down('a');
      assert.deepEqual(await kit(page, k => k.heldNotes.value), [48]);
      await page.keyboard.up('a');
      for (const view of ['sound', 'code', 'ui']) {
        await button(`view-${view}`);
        assert.equal(await ui.evaluate(el => el.hasAttribute('inert')), view !== 'ui');
        assert.equal(await page.getByTestId('keyboard').isVisible(), view !== 'ui');
        assert.equal(await screen.evaluate((el, original) => el === original, element), true);
        assert.deepEqual(await screen.boundingBox(), fitted);
        assert.ok(await stop.isVisible());
      }
      await page.setViewportSize({ width: 800, height: 500 });
      await page.waitForFunction(el => el.getBoundingClientRect().width === 800, element);
      assert.equal((await screen.boundingBox())!.height, 450);
      await page.setViewportSize({ width: 1024, height: 576 });
      await page.waitForFunction(el => el.getBoundingClientRect().height > 450, element);
      const wide = (await screen.boundingBox())!;
      assert.equal(wide.height, 576 - (await page.locator('.toolbar').boundingBox())!.height);
      assert.ok(Math.abs(wide.width - (wide.height * 16) / 9) < 0.02);
      await page.setViewportSize({ width: 720, height: 405 });
      await page.waitForFunction(el => el.getBoundingClientRect().height < 405, element);
      const narrow = await ui.boundingBox();
      await button('view-sound');
      assert.deepEqual(await ui.boundingBox(), narrow);
      await button('view-ui');
      await page.setViewportSize(viewport);
      await page.keyboard.press('Control+Shift+KeyF');
      await page.getByTestId('leave-focus').waitFor();
      assert.ok(await stop.isVisible());
      await page.keyboard.press('Escape');
      await button('view-sound');
      await button('rec-stop');
      await page.getByTestId('rec-open').waitFor();
      assert.equal(await ui.count(), 0);
      await button('view-ui');
      assert.deepEqual(await page.getByTestId('workspace').boundingBox(), workspace);
      assert.ok(await page.getByTestId('ai-dock').isVisible());
      assert.ok(await page.getByTestId('keyboard').isVisible());

      await button('rec-open');
      await button('rec-window');
      await button('rec-start');
      await stop.waitFor();
      assert.deepEqual(await page.getByTestId('workspace').boundingBox(), workspace);
      assert.ok(await page.getByTestId('plugin-edit').isEnabled());
      await stop.click();
      assert.deepEqual(errors, []);
    } finally {
      await page.close();
    }
  });

  it('restores the editor when tab sharing is declined', async () => {
    const { page, errors } = await openKit(h, {
      initScript:
        VIDEO +
        `
        navigator.mediaDevices.getDisplayMedia = () => new Promise((_, reject) => {
          window.decline = () => reject(new DOMException('Declined', 'NotAllowedError'));
        });
      `,
    });
    try {
      await page.getByTestId('view-ui').click();
      const workspace = page.getByTestId('workspace');
      const before = await workspace.boundingBox();
      await page.getByTestId('rec-open').click();
      await page.getByTestId('rec-ui').click();
      await page.getByTestId('rec-start').click();
      await page.getByTestId('keyboard').waitFor({ state: 'hidden' });
      await page.evaluate('window.decline()');
      await page.getByTestId('keyboard').waitFor();
      assert.deepEqual(await workspace.boundingBox(), before);
      assert.ok(await page.getByTestId('rec-open').isEnabled());
      assert.deepEqual(errors, []);
    } finally {
      await page.close();
    }
  });
});
