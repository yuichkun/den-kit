// Recording from den-kit (src/editor/record), in the development host: the sound alone is saved as a WAV
// file of what the speakers got, named after the work; what cannot be recorded where den-kit runs is shown
// as out of reach, with why; and while the person chooses, a frame shows what a video will hold.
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
});
