// Recording from den-kit (src/editor/record), in the development host: the sound alone is saved as a WAV
// file of what the speakers got, named after the work; what cannot be recorded where den-kit runs is shown
// as out of reach, with why; and a UI recording can give the editor the full screen after sharing.
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import type { Page } from 'playwright';
import {
  openKit,
  reloadKit,
  startAudio,
  startHarness,
  waitCompiled,
  type Harness,
} from './harness.ts';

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

/** Keep the real menu, full-screen requests and recorder, without capturing or encoding a video. */
async function fakeVideo(page: Page) {
  await kit(page, k => {
    k.recorder.parts.begin = async (choice: { enterFullScreen?(): Promise<void> }) => {
      await choice.enterFullScreen?.();
      return { finish: async () => ({ file: new Blob(), extension: 'mp4' }) };
    };
    k.recorder.parts.save = () => {};
  });
}

async function chooseUI(page: Page) {
  await page.getByTestId('rec-open').click();
  await page.getByTestId('rec-ui').click();
}

async function backInWindow(page: Page) {
  await page.waitForFunction(() => !document.fullscreenElement);
  await page.getByTestId('rec-open').waitFor();
  assert.ok(await page.getByTestId('rec-open').isEnabled());
  assert.equal(await kit(page, k => k.recorder.state.value.is), 'idle');
}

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
      assert.ok(await page.getByTestId('rec-fullscreen').isHidden());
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
      assert.ok(await page.getByTestId('rec-fullscreen').isHidden());
      assert.deepEqual(errors, []);
    } finally {
      await page.close();
    }
  });

  it('keeps Full screen and Start in reach after Rec wraps onto another row', async () => {
    const viewport = { width: 526, height: 345 };
    const { page, errors } = await openKit(h, { initScript: VIDEO, viewport });
    try {
      await chooseUI(page);
      for (const id of ['rec-menu', 'rec-fullscreen', 'rec-start']) {
        const box = (await page.getByTestId(id).boundingBox())!;
        assert.ok(box.x >= 0 && box.x + box.width <= viewport.width);
        assert.ok(box.y >= 0 && box.y + box.height <= viewport.height);
      }
      await page.keyboard.press('Escape');
      assert.ok(await page.getByTestId('rec-menu').isHidden());
      await backInWindow(page);
      assert.deepEqual(errors, []);
    } finally {
      await page.close();
    }
  });

  it('starts UI recording in full screen by default and keeps the editor playable', async () => {
    const { page, errors } = await openKit(h, { initScript: VIDEO });
    try {
      await waitCompiled(page);
      await fakeVideo(page);
      const click = (id: string) => page.getByTestId(id).click();
      await click('view-ui');
      await click('plugin-edit');
      const ui = page.getByTestId('ui-view');
      const screen = ui.getByTestId('plugin-screen');
      const original = await screen.elementHandle();
      const workspace = page.getByTestId('workspace');
      const before = await workspace.boundingBox();
      await chooseUI(page);
      assert.ok(await page.getByRole('checkbox', { name: 'Full screen' }).isChecked());
      assert.equal(await page.evaluate(() => !!document.fullscreenElement), false);
      await click('rec-start');
      const stop = page.getByTestId('rec-stop');
      await stop.waitFor();
      assert.ok(await page.evaluate(() => document.fullscreenElement === document.documentElement));
      assert.equal(await page.getByRole('dialog').count(), 0);
      assert.match(await stop.innerText(), /^\d+:\d\d$/);
      assert.ok(await page.getByTestId('inspector-dock').isVisible());
      assert.ok(await page.getByTestId('ai-dock').isVisible());
      await page.keyboard.press('Control+e');
      assert.ok(await ui.locator('.stage:not(.editing)').isVisible());
      await page.keyboard.down('a');
      assert.deepEqual(await kit(page, k => k.heldNotes.value), [48]);
      await page.keyboard.up('a');
      for (const view of ['sound', 'code', 'ui']) {
        await click(`view-${view}`);
        assert.equal(await ui.evaluate(el => el.hasAttribute('inert')), view !== 'ui');
        assert.ok(await screen.evaluate((el, first) => el === first, original));
        assert.ok(await page.getByTestId('keyboard').isVisible());
        assert.ok(await page.evaluate(() => !!document.fullscreenElement));
        assert.ok(await stop.isVisible());
      }
      await stop.click();
      await backInWindow(page);
      assert.deepEqual(await workspace.boundingBox(), before);
      assert.ok(await page.getByTestId('plugin-edit').isEnabled());
      assert.deepEqual(errors, []);
    } finally {
      await page.close();
    }
  });

  it('remembers turning Full screen off and back on across reloads', async () => {
    const { page, errors } = await openKit(h, { initScript: VIDEO, clearStorage: false });
    try {
      const full = page.getByTestId('rec-fullscreen');
      const stop = page.getByTestId('rec-stop');
      for (const checked of [false, true]) {
        await chooseUI(page);
        await full.setChecked(checked);
        await reloadKit(page);
        await startAudio(page);
        await fakeVideo(page);
        await chooseUI(page);
        assert.equal(await full.isChecked(), checked);
        await page.getByTestId('rec-start').click();
        await stop.waitFor();
        assert.equal(await page.evaluate(() => !!document.fullscreenElement), checked);
        assert.equal(await kit(page, k => k.recorder.state.value.target), 'ui');
        if (!checked) {
          await page.getByTestId('plugin-fullscreen').click();
          await page.getByTestId('leave-focus').waitFor();
          assert.ok(await stop.isVisible());
          await page.getByTestId('leave-focus').click();
          await page.getByTestId('keyboard').waitFor();
        }
        await stop.click();
        await backInWindow(page);
      }
      assert.deepEqual(errors, []);
    } finally {
      await page.close();
    }
  });

  it('records in the current window if the browser refuses full screen', async () => {
    const { page, errors } = await openKit(h, { initScript: VIDEO });
    try {
      await fakeVideo(page);
      await page.evaluate(() => {
        document.documentElement.requestFullscreen = async () => {
          throw new TypeError('Full screen denied');
        };
      });
      await chooseUI(page);
      await page.getByTestId('rec-start').click();
      await page.getByTestId('rec-stop').waitFor();
      await page.getByTestId('toast').filter({ hasText: 'Full screen is unavailable' }).waitFor();
      assert.equal(await page.evaluate(() => !!document.fullscreenElement), false);
      assert.equal(await kit(page, k => k.recorder.state.value.target), 'ui');
      await page.getByTestId('rec-stop').click();
      await backInWindow(page);
      assert.deepEqual(errors, []);
    } finally {
      await page.close();
    }
  });

  it('keeps full screen when the person entered it before or during a recording', async () => {
    const { page, errors } = await openKit(h, { initScript: VIDEO });
    try {
      await fakeVideo(page);
      const click = (id: string) => page.getByTestId(id).click();
      const enter = () => page.evaluate(() => document.documentElement.requestFullscreen());
      const leave = () => page.evaluate(() => document.exitFullscreen());
      await chooseUI(page);
      await click('rec-start');
      await page.getByTestId('rec-stop').waitFor();
      await leave();
      await page.waitForFunction(() => !document.fullscreenElement);
      assert.ok(await page.getByTestId('rec-stop').isVisible());
      await enter();
      await click('rec-stop');
      await page.getByTestId('rec-open').waitFor();
      assert.ok(await page.evaluate(() => !!document.fullscreenElement));

      // Opening the browser's tab picker can take the editor out of full screen.
      await kit(page, k => {
        const begin = k.recorder.parts.begin;
        k.recorder.parts.begin = async (choice: unknown) => {
          await document.exitFullscreen();
          return begin(choice);
        };
      });
      await chooseUI(page);
      await click('rec-start');
      await page.getByTestId('rec-stop').waitFor();
      assert.ok(await page.evaluate(() => !!document.fullscreenElement));
      await click('rec-stop');
      await page.getByTestId('rec-open').waitFor();
      assert.ok(await page.evaluate(() => !!document.fullscreenElement));
      await leave();
      assert.deepEqual(errors, []);
    } finally {
      await page.close();
    }
  });

  it('never requests full screen when tab sharing is declined', async () => {
    const { page, errors } = await openKit(h, {
      initScript:
        VIDEO +
        `
        window.fullScreenRequests = 0;
        Element.prototype.requestFullscreen = async () => { window.fullScreenRequests++; };
        navigator.mediaDevices.getDisplayMedia = () => new Promise((_, reject) => {
          window.decline = () => reject(new DOMException('Declined', 'NotAllowedError'));
        });
      `,
    });
    try {
      await chooseUI(page);
      assert.equal(await page.evaluate('typeof window.decline'), 'undefined');
      await page.getByTestId('rec-start').click();
      await page.waitForFunction('!!window.decline');
      assert.equal(await page.evaluate('window.fullScreenRequests'), 0);
      await page.evaluate('window.decline()');
      await backInWindow(page);
      assert.equal(await page.evaluate('window.fullScreenRequests'), 0);
      assert.ok(await page.getByTestId('keyboard').isVisible());
      assert.ok(await page.getByTestId('plugin-edit').isEnabled());
      assert.deepEqual(errors, []);
    } finally {
      await page.close();
    }
  });

  it('ignores the UI display preference when recording the whole window', async () => {
    const { page, errors } = await openKit(h, { initScript: VIDEO });
    try {
      await fakeVideo(page);
      await chooseUI(page);
      assert.ok(await page.getByTestId('rec-fullscreen').isChecked());
      await page.getByTestId('rec-window').click();
      const workspace = page.getByTestId('workspace');
      const before = await workspace.boundingBox();
      await page.getByTestId('rec-start').click();
      await page.getByTestId('rec-stop').waitFor();
      assert.equal(await kit(page, k => k.recorder.state.value.target), 'window');
      assert.equal(await page.evaluate(() => !!document.fullscreenElement), false);
      assert.deepEqual(await workspace.boundingBox(), before);
      assert.ok(await page.getByTestId('plugin-edit').isEnabled());
      await page.getByTestId('rec-stop').click();
      assert.deepEqual(errors, []);
    } finally {
      await page.close();
    }
  });
});
