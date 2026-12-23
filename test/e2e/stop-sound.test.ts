// ⌘. in a real browser: it stops everything that sounds, also an effect's test input and a work that sounds by
// itself, says so at the top of the view, and the sound comes back when something is played or changed.
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { Page } from 'playwright';
import { openKit, outputPeak, startHarness, waitCompiled, type Harness } from './harness.ts';

let h: Harness;
before(async () => {
  h = await startHarness();
});
after(async () => {
  await h?.close();
});

// Run fn(window.__kit) in the page (fn is serialized; it must not close over test variables).
const kit = (page: Page, fn: (k: any) => unknown): Promise<any> =>
  page.evaluate(`(${fn.toString()})(window.__kit)`);
async function openWork(page: Page, id: string) {
  await page.keyboard.press('Control+Alt+KeyN');
  await page.waitForSelector('[data-testid=start-screen]');
  await page.click(`[data-work=${id}]`);
  await page.waitForSelector('[data-testid=start-screen]', { state: 'detached' });
  return waitCompiled(page);
}
/** The loudest sample over a time that begins once the stop's fade is over. */
async function peakAfterStop(page: Page, ms = 500) {
  await page.waitForTimeout(150);
  return outputPeak(page, ms);
}
/** The loudest sample once something sounds, or over ten seconds. */
async function peakOnceSounding(page: Page) {
  let peak = 0;
  for (let i = 0; i < 10 && peak <= 0.01; i++) peak = await outputPeak(page, 1000);
  return peak;
}
const banner = (page: Page) => page.locator('[data-testid=banner]');

describe('⌘. stops all sound', () => {
  it("stops an effect's test input until a note is played", async () => {
    const { page, errors } = await openKit(h);
    await waitCompiled(page);
    assert.equal((await openWork(page, 'tapeecho')).status, 'ok');
    assert.equal(await kit(page, k => k.input.value), 'chords');
    assert.ok((await peakOnceSounding(page)) > 0.01, 'the echo plays the chords');
    await page.keyboard.press('Control+Period');
    assert.ok((await peakAfterStop(page, 3000)) < 0.001, 'quiet, and it stays quiet');
    // The banner names the key as the host does: Ctrl+. on Windows and Linux, ⌘. on a Mac.
    const stopKey = await kit(page, k => k.keys.name('mod+.'));
    assert.match(await banner(page).innerText(), /Sound is stopped/);
    assert.ok((await banner(page).innerText()).includes(`Sound is stopped (${stopKey}).`));
    assert.equal(await kit(page, k => k.input.value), 'chords', 'the Input is as it was');
    await page.keyboard.press('KeyA');
    assert.ok((await peakOnceSounding(page)) > 0.01, 'the chords again');
    assert.equal(await banner(page).count(), 0);
    assert.deepEqual(errors, []);
    await page.close();
  });

  it('stops a work that sounds by itself until the Input is picked, the patch changes or another work opens', async () => {
    const { page, errors } = await openKit(h);
    await waitCompiled(page);
    assert.equal((await openWork(page, 'rain')).status, 'ok');
    assert.ok((await peakOnceSounding(page)) > 0.01, 'it rains with no keys held');
    await page.keyboard.press('Control+Period');
    assert.ok((await peakAfterStop(page, 4000)) < 0.001, 'the rain stops, and it stays stopped');
    assert.match(await banner(page).innerText(), /Sound is stopped/);
    await page.keyboard.press('Control+Period');
    assert.ok((await peakAfterStop(page)) < 0.001, 'pressed again, it is stopped still');

    await kit(page, k => k.setInput('drums'));
    assert.ok((await peakOnceSounding(page)) > 0.01, 'picking the Input brings the rain back');
    assert.equal(await banner(page).count(), 0);

    await page.keyboard.press('Control+Period');
    assert.ok((await peakAfterStop(page)) < 0.001);
    const swaps = await kit(page, k => k.engine.stats.swaps);
    const ok = await kit(
      page,
      k =>
        k.commit([
          { op: 'addNode', node: { id: 'extra1', type: 'kit.gain' } },
          {
            op: 'connect',
            from: { node: 'extra1', port: 'out' },
            to: { node: 'out1', port: 'right' },
            replace: true,
          },
        ]).ok,
    );
    assert.equal(ok, true);
    await page.waitForFunction(n => (window as any).__kit.engine.stats.swaps > n, swaps, {
      timeout: 60000,
    });
    assert.ok((await peakOnceSounding(page)) > 0.01, 'a changed patch brings the rain back');

    await page.keyboard.press('Control+Period');
    assert.ok((await peakAfterStop(page)) < 0.001);
    assert.equal((await openWork(page, 'tide')).status, 'ok');
    assert.ok((await peakOnceSounding(page)) > 0.01, 'another work sounds');

    // A work whose sound compiles to the patch already playing brings it back too.
    assert.equal((await openWork(page, 'rain')).status, 'ok');
    assert.ok((await peakOnceSounding(page)) > 0.01, 'it rains again');
    await page.keyboard.press('Control+Period');
    assert.ok((await peakAfterStop(page)) < 0.001);
    const swapsBefore = await kit(page, k => k.engine.stats.swaps);
    assert.equal((await openWork(page, 'rain')).status, 'ok');
    assert.ok((await peakOnceSounding(page)) > 0.01, 'the same work opened again sounds');
    assert.equal(await banner(page).count(), 0);
    assert.equal(await kit(page, k => k.engine.stats.swaps), swapsBefore, 'with no new patch');
    assert.deepEqual(errors, []);
    await page.close();
  });

  it('keeps stopped rain silent while opening Contour, including the swap', async () => {
    const { page, errors } = await openKit(h);
    await waitCompiled(page);
    assert.equal((await openWork(page, 'rain')).status, 'ok');
    assert.ok((await peakOnceSounding(page)) > 0.01);
    await page.keyboard.press('Control+Period');
    assert.ok((await peakAfterStop(page)) < 0.001);
    const swaps = await kit(page, k => k.engine.stats.swaps);
    await page.keyboard.press('Control+Alt+KeyN');
    await page.locator('[data-work=acid]').click();
    const deadline = Date.now() + 60000;
    do {
      const peak = await outputPeak(page);
      assert.ok(peak >= 0 && peak < 0.001, `the old work stays quiet (peak ${peak})`);
      assert.ok(Date.now() < deadline, 'Contour loads');
    } while ((await kit(page, k => k.engine.stats.swaps)) === swaps);
    assert.equal((await waitCompiled(page)).status, 'ok');
    assert.equal(await kit(page, k => k.soundStopped.value), false);
    await page.keyboard.down('KeyA');
    assert.ok((await peakOnceSounding(page)) > 0.01, 'Contour plays');
    await page.keyboard.up('KeyA');
    assert.deepEqual(errors, []);
    await page.close();
  });

  it('stops held notes, and the next note sounds', async () => {
    const { page, errors } = await openKit(h);
    await waitCompiled(page);
    await page.waitForFunction(() => (window as any).__kit.engine.hasNode, null, {
      timeout: 60000,
    });
    await page.keyboard.down('KeyA');
    assert.ok((await outputPeak(page, 500)) > 0.005, 'the note sounds');
    await page.keyboard.press('Control+Period');
    assert.deepEqual(await kit(page, k => k.heldNotes.value), []);
    assert.ok((await peakAfterStop(page)) < 0.001);
    assert.match(await banner(page).innerText(), /Sound is stopped/);
    await page.keyboard.up('KeyA');
    await page.keyboard.down('KeyS');
    assert.ok((await outputPeak(page, 500)) > 0.005, 'the next note sounds');
    assert.equal(await banner(page).count(), 0);
    // A note played at once after the stop reaches the sound together with it.
    await kit(page, k => {
      k.panic();
      k.noteOn(50);
    });
    assert.ok((await peakAfterStop(page)) > 0.005, 'a note played at once after the stop sounds');
    await kit(page, k => k.noteOff(50));
    await page.keyboard.up('KeyS');
    assert.deepEqual(errors, []);
    await page.close();
  });
});
