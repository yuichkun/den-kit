// The live input a host passes in (src/host, LiveInput), in the development host
// with a stand-in (test/fakes/live-input.ts, through KIT_LIVE_INPUT): an effect
// hears the host's audio in place of the computer's audio input, and the host's
// notes play the patch in place of the computer's MIDI inputs.
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { Page } from 'playwright';
import {
  openKit,
  outputLoudest,
  outputPeak,
  startHarness,
  waitCompiled,
  type Harness,
} from './harness.ts';

type K = { __kit: any; __liveInput: any; __midiAsked?: boolean };
let h: Harness;
before(async () => {
  h = await startHarness({ env: { KIT_LIVE_INPUT: 'test/fakes/live-input.ts' } });
});
after(async () => {
  await h?.close();
});

// Run fn(window.__kit) in the page (fn is serialized; it must not close over test variables).
const kit = (page: Page, fn: (k: any) => unknown): Promise<any> =>
  page.evaluate(`(${fn.toString()})(window.__kit)`);
/** How many of the streams den-kit opened still run, out of how many. */
const streams = (page: Page): Promise<{ opened: number; live: number }> =>
  page.evaluate(() => {
    const all: MediaStream[] = (window as unknown as K).__liveInput.streams;
    return {
      opened: all.length,
      live: all.filter(s => s.getTracks().some(t => t.readyState === 'live')).length,
    };
  });

describe('live input from the host', () => {
  it("an effect hears the host's audio from the start, and den-kit stops the stream it lets go of", async () => {
    const { page, errors } = await openKit(h);
    await waitCompiled(page);
    assert.equal(await kit(page, k => k.input.value), 'input');
    await kit(page, k => k.loadStarter('chorus'));
    await page.waitForFunction(
      () => {
        const live = (window as unknown as K).__liveInput.streams.filter((s: MediaStream) =>
          s.getTracks().some(t => t.readyState === 'live'),
        );
        return live.length === 1 && (window as unknown as K).__kit.engine.hasNode;
      },
      null,
      { timeout: 60000 },
    );
    // The stand-in's 1 kHz tone, through the effect; the test material is far lower.
    await page.waitForFunction(
      () => {
        const a: AnalyserNode = (window as unknown as K).__kit.engine.outAnalyser;
        const bins = new Float32Array(a.frequencyBinCount);
        a.getFloatFrequencyData(bins);
        return Math.max(...bins) > -60;
      },
      null,
      { timeout: 30000 },
    );
    const heard = await outputLoudest(page);
    assert.ok(Math.abs(heard.hz - 1000) < 60, `loudest at ${heard.hz} Hz`);
    await page.click('[data-testid=view-plugin]');
    assert.equal(
      await page.locator('[data-testid=test-signal] option[value=input]').textContent(),
      'Audio input',
    );
    assert.equal(await page.locator('[data-testid=test-signal]').inputValue(), 'input');
    // Picking something else lets go of the stream; picking the input again opens a new one.
    const before = await streams(page);
    await kit(page, k => k.setInput('off'));
    assert.deepEqual(await streams(page), { opened: before.opened, live: 0 });
    await kit(page, k => k.setInput('input'));
    await page.waitForFunction(
      opened => (window as unknown as K).__liveInput.streams.length === opened + 1,
      before.opened,
    );
    assert.deepEqual(await streams(page), { opened: before.opened + 1, live: 1 });
    // Of two openings at once, den-kit keeps the later one and stops the other.
    await kit(page, k => {
      k.setInput('input');
      k.setInput('input');
    });
    await page.waitForFunction(
      opened => (window as unknown as K).__liveInput.streams.length === opened + 3,
      before.opened,
    );
    await page.waitForFunction(
      () =>
        (window as unknown as K).__liveInput.streams.filter((s: MediaStream) =>
          s.getTracks().some(t => t.readyState === 'live'),
        ).length === 1,
      null,
      { timeout: 5000 },
    );
    assert.deepEqual(errors, []);
    await page.close();
  });

  it("the host's notes play the patch, and den-kit does not ask the browser for MIDI", async () => {
    const { page, errors } = await openKit(h, {
      initScript: `navigator.requestMIDIAccess = () => { window.__midiAsked = true; return Promise.reject(new Error('refused')); };`,
    });
    await waitCompiled(page);
    await page.waitForFunction(
      () =>
        (window as unknown as K).__liveInput.listening &&
        (window as unknown as K).__kit.engine.hasNode,
      null,
      { timeout: 60000 },
    );
    assert.equal(await kit(page, k => k.midiState.value), 'on');
    await page.evaluate(() =>
      (window as unknown as K).__liveInput.play({ note: 48, velocity: 100 }),
    );
    assert.deepEqual(await kit(page, k => k.heldNotes.value), [48]);
    assert.ok((await outputPeak(page)) > 0.005, 'the note should sound');
    await page.evaluate(() => (window as unknown as K).__liveInput.play({ note: 48, velocity: 0 }));
    assert.deepEqual(await kit(page, k => k.heldNotes.value), []);
    assert.equal(await page.evaluate(() => (window as unknown as K).__midiAsked), undefined);
    assert.deepEqual(errors, []);
    await page.close();
  });
});
