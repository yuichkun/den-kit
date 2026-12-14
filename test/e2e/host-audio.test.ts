// den-kit's sound inside a host's own audio (src/host, HostAudio), in the
// development host with a stand-in (test/fakes/host-audio.ts, through
// KIT_HOST_AUDIO): the sound starts as den-kit opens, in the contexts the host
// makes; an effect hears the host's audio, which stays open from one patch to
// the next and is let go of when nothing is left to play; the output leaves as
// the patch puts it out, and Empty passes the host's audio through as it comes
// in; den-kit waits while the host's audio does not run, and drops a sound that
// waits when the patch empties; and the host hears once that the sound is in place.
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { chromium, type Browser, type Page } from 'playwright';
import {
  chromiumPath,
  openKit,
  outputLoudest,
  outputPeak,
  recordOutput,
  reloadKit,
  savedRecord,
  startHarness,
  waitCompiled,
  type Harness,
} from './harness.ts';

type Ready = { running: boolean; loaded: boolean; streams: number };
type K = { __kit: any; __hostAudio: any };
let h: Harness;
/** A browser that plays no sound before a click or key press, as browsers do by default. */
let strict: Browser;
before(async () => {
  h = await startHarness({ env: { KIT_HOST_AUDIO: 'test/fakes/host-audio.ts' } });
  strict = await chromium.launch({
    executablePath: chromiumPath(),
    args: ['--no-sandbox', '--autoplay-policy=document-user-activation-required'],
  });
});
after(async () => {
  await strict?.close();
  await h?.close();
});

// Run fn(window.__kit) in the page (fn is serialized; it must not close over test variables).
const kit = (page: Page, fn: (k: any) => unknown): Promise<any> =>
  page.evaluate(`(${fn.toString()})(window.__kit)`);
/** Opens den-kit and never clicks: the sound starts on its own. */
async function open(options: Parameters<typeof openKit>[1] = {}) {
  const opened = await openKit(h, { ...options, start: false });
  await opened.page.waitForFunction(
    () => (window as unknown as K).__kit.engineState.value === 'running',
    null,
    { timeout: 30000 },
  );
  return opened;
}
/** How many times den-kit told the host that its sound is in place, and what was in place each time. */
const told = (page: Page): Promise<Ready[]> =>
  page.evaluate(() => (window as unknown as K).__hostAudio.ready);
const waitTold = (page: Page) =>
  page.waitForFunction(() => (window as unknown as K).__hostAudio?.ready.length > 0, null, {
    timeout: 60000,
  });
/** The contexts den-kit asked the host for: the state of each, and whether the last one is the one it plays in. */
const contexts = (page: Page): Promise<{ states: string[]; playsInLast: boolean }> =>
  page.evaluate(() => {
    const made: AudioContext[] = (window as unknown as K).__hostAudio.contexts;
    return {
      states: made.map(c => c.state),
      playsInLast: made.at(-1) === (window as unknown as K).__kit.engine.ctx,
    };
  });
/** How many of the streams den-kit opened still run, out of how many. */
const streams = (page: Page): Promise<{ opened: number; live: number }> =>
  page.evaluate(() => {
    const all: MediaStream[] = (window as unknown as K).__hostAudio.streams;
    return {
      opened: all.length,
      live: all.filter(s => s.getTracks().some(t => t.readyState === 'live')).length,
    };
  });
const errorToasts = (page: Page): Promise<string[]> =>
  kit(page, k =>
    k.toasts.value
      .filter((t: { kind: string }) => t.kind === 'error')
      .map((t: { text: string }) => t.text),
  );
/** A structural change: a new sound to compile and load. Resolves once the compile is done. */
async function changeSound(page: Page, held: number) {
  await page.evaluate(
    held =>
      (window as unknown as K).__kit.commit([
        { op: 'setConfig', node: 'voice1', key: 'heldCapacity', value: held },
      ]),
    held,
  );
  await page.waitForFunction(
    () => {
      const k = (window as unknown as K).__kit;
      return k.compileStatus.value === 'ok' && !!k.compiler.cached(k.generated.value.hash);
    },
    null,
    { timeout: 60000 },
  );
}
const loaded = (page: Page) =>
  page.waitForFunction(
    () => {
      const k = (window as unknown as K).__kit;
      return k.engine.currentHash === k.generated.value.hash;
    },
    null,
    { timeout: 60000 },
  );
/** Replaces the work's patch with one that has nothing to play. */
async function emptyPatch(page: Page) {
  await kit(page, async k => {
    const { emptyDocument } = await import('/src/work/schema.ts' as string);
    k.replace(emptyDocument('Untitled'), 'New patch');
  });
  await page.waitForFunction(
    () => (window as unknown as K).__kit.compileStatus.value === 'empty',
    null,
    { timeout: 30000 },
  );
}
/** Opens the page again with the work as it is now. */
async function reopenWith(page: Page, name: string) {
  await kit(page, k => k.saveNow());
  await savedRecord(page, 'den-kit:editor:work', name);
  await page.evaluate(() => sessionStorage.setItem('kit-e2e-keep', '1'));
  await reloadKit(page);
  await page.waitForFunction(() => (window as unknown as K).__kit !== undefined, null, {
    timeout: 60000,
  });
}

describe("den-kit's sound inside a host's audio", () => {
  it('the sound starts as den-kit opens, in a context the host makes, and the host hears once that it is in place', async () => {
    const { page, errors } = await open();
    await page.waitForSelector('[data-testid=start-overlay]', { state: 'detached', timeout: 5000 });
    assert.deepEqual(await contexts(page), { states: ['running'], playsInLast: true });
    assert.deepEqual(await page.evaluate(() => (window as unknown as K).__hostAudio.asked), [
      { sampleRate: 48000, latencyHint: 'interactive' },
    ]);
    // The host's module ran before the page had loaded.
    assert.notEqual(
      await page.evaluate(() => (window as unknown as K).__hostAudio.ranAt),
      'complete',
    );
    await waitTold(page);
    assert.deepEqual(await told(page), [{ running: true, loaded: true, streams: 0 }]);
    await kit(page, k => k.engine.noteOn(48, 100));
    assert.ok((await outputPeak(page)) > 0.005, 'the bass should sound');
    // A later sound does not tell the host again.
    await changeSound(page, 9);
    await loaded(page);
    assert.equal((await told(page)).length, 1);
    assert.deepEqual(errors, []);
    await page.close();
  });

  it("an effect hears the host's audio from the start, and den-kit stops the stream it lets go of", async () => {
    const { page, errors } = await open();
    await waitCompiled(page);
    assert.equal(await kit(page, k => k.input.value), 'input');
    await kit(page, k => k.loadStarter('chorus'));
    await page.waitForFunction(
      () => {
        const live = (window as unknown as K).__hostAudio.streams.filter((s: MediaStream) =>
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
    await page.click('[data-testid=view-ui]');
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
      opened => (window as unknown as K).__hostAudio.streams.length === opened + 1,
      before.opened,
    );
    assert.deepEqual(await streams(page), { opened: before.opened + 1, live: 1 });
    // Of two openings at once, den-kit keeps the later one and stops the other.
    await kit(page, k => {
      k.setInput('off');
      k.setInput('input');
      k.setInput('off');
      k.setInput('input');
    });
    await page.waitForFunction(
      opened => (window as unknown as K).__hostAudio.streams.length === opened + 3,
      before.opened,
    );
    await page.waitForFunction(
      () =>
        (window as unknown as K).__hostAudio.streams.filter((s: MediaStream) =>
          s.getTracks().some(t => t.readyState === 'live'),
        ).length === 1,
      null,
      { timeout: 5000 },
    );
    // Opened with an effect, den-kit tells the host once the effect hears the host's audio.
    await kit(page, k => k.commit([{ op: 'setName', name: 'Opens as an effect' }]));
    await reopenWith(page, 'Opens as an effect');
    await waitTold(page);
    assert.deepEqual(await told(page), [{ running: true, loaded: true, streams: 1 }]);
    assert.deepEqual(errors, []);
    await page.close();
  });

  it("the host's audio stays open from one patch to the next; den-kit opens it again in a replaced context, and once it has ended", async () => {
    const { page, errors } = await open({ query: '?rotateAfter=2' });
    await waitCompiled(page);
    await kit(page, k => k.loadStarter('chorus'));
    await loaded(page);
    await kit(page, k => k.engine.settled());
    const before = await streams(page);
    assert.deepEqual(before, { opened: 1, live: 1 });
    const stats = (): Promise<{ swaps: number; rotations: number }> =>
      kit(page, k => ({ ...k.engine.stats }));
    const start = await stats();
    /** A new patch for the effect: the input straight to the output, or with left and right the other way round. */
    const passThrough = async (swapped: boolean) => {
      await page.evaluate(swapped => {
        const [left, right] = swapped ? ['right', 'left'] : ['left', 'right'];
        (window as unknown as K).__kit.commit(
          [
            ['left', left],
            ['right', right],
          ].map(([to, from]) => ({
            op: 'connect',
            from: { node: 'in1', port: from },
            to: { node: 'out1', port: to },
            replace: true,
          })),
        );
      }, swapped);
      await loaded(page);
      await kit(page, k => k.engine.settled());
    };
    for (let n = 0; n < 4; n++) await passThrough(n % 2 === 1);
    const changed = await stats();
    assert.equal(changed.swaps, start.swaps + 4);
    // Some of the four patches came in the same context, and some in one that replaced it.
    const replaced = changed.rotations - start.rotations;
    assert.ok(replaced >= 1 && replaced < 4, `contexts replaced: ${replaced}`);
    assert.deepEqual(await streams(page), { opened: 1 + replaced, live: 1 });
    const heard = await outputLoudest(page);
    assert.ok(Math.abs(heard.hz - 1000) < 60, `loudest at ${heard.hz} Hz`);
    // The host ends the stream: the next patch opens the input again.
    await page.evaluate(() => {
      for (const track of (window as unknown as K).__hostAudio.streams.at(-1).getTracks())
        track.stop();
    });
    await passThrough(false);
    assert.equal((await stats()).rotations, changed.rotations);
    assert.deepEqual(await streams(page), { opened: 2 + replaced, live: 1 });
    assert.deepEqual(errors, []);
    await page.close();
  });

  it('clips the host output by default and bypasses and restores clipping while playing', async () => {
    const { page, errors } = await open();
    await waitCompiled(page);
    assert.equal(await kit(page, k => k.engine.volume), 1);
    // The host's fixed tone, four times as loud, exceeds both clipping thresholds.
    await kit(page, k => k.loadStarter('chorus'));
    await kit(page, k =>
      k.commit([
        { op: 'addNode', node: { id: 'loud1', type: 'kit.gain', values: { gain: 4 } } },
        { op: 'connect', from: { node: 'in1', port: 'left' }, to: { node: 'loud1', port: 'in' } },
        {
          op: 'connect',
          from: { node: 'loud1', port: 'out' },
          to: { node: 'out1', port: 'left' },
          replace: true,
        },
        {
          op: 'connect',
          from: { node: 'loud1', port: 'out' },
          to: { node: 'out1', port: 'right' },
          replace: true,
        },
      ]),
    );
    await waitCompiled(page);
    await loaded(page);
    await page.waitForFunction(
      () => {
        const a: AnalyserNode = (window as unknown as K).__kit.engine.rawAnalyser;
        const data = new Float32Array(a.fftSize);
        a.getFloatTimeDomainData(data);
        return data.some(v => Math.abs(v) > 1.5);
      },
      null,
      { timeout: 30000 },
    );
    const clipped = async () => {
      const { patch, speakers } = await recordOutput(page, 9600);
      const peak = Math.max(...speakers.flat().map(Math.abs));
      assert.ok(Math.abs(peak - 0.98) < 1e-5, `clipped peak ${peak}`);
      for (const ch of [0, 1])
        for (let i = 0; i < patch[ch]!.length; i++)
          assert.ok(
            Math.abs(speakers[ch]![i]! - Math.max(-0.98, Math.min(0.98, patch[ch]![i]!))) < 1e-5,
          );
    };
    await clipped();
    await page.click('[data-testid=desktop-settings-open]');
    await page.getByTestId('settings-sound').click();
    const clip = page.getByRole('checkbox', { name: 'Clip output at ±0.98' });
    assert.equal(await clip.isChecked(), true);
    assert.equal(
      await page.getByRole('checkbox', { name: 'Mute runaway sound' }).isChecked(),
      true,
    );
    await clip.uncheck();
    const { patch, speakers } = await recordOutput(page, 9600);
    const peak = Math.max(...speakers.flat().map(Math.abs));
    assert.ok(peak > 1.5, `peak ${peak}`);
    let worst = 0;
    for (const channel of [0, 1])
      for (let i = 0; i < patch[channel]!.length; i++)
        worst = Math.max(worst, Math.abs(speakers[channel]![i]! - patch[channel]![i]!));
    assert.equal(worst, 0, 'the speakers get the very samples the patch puts out');
    await clip.check();
    await clipped();
    assert.deepEqual(errors, []);
    await page.close();
  });

  it("Empty on the start screen passes the host's audio through as it comes in", async () => {
    const { page, errors } = await open();
    await waitCompiled(page);
    await page.keyboard.press('Control+Alt+KeyN');
    await page.waitForSelector('[data-testid=start-screen]');
    await page.click('[data-card=empty]');
    await page.waitForSelector('[data-testid=start-screen]', { state: 'detached' });
    assert.deepEqual(
      await kit(page, k =>
        Object.values<any>(k.doc.value.edges).map(
          (e: any) => `${e.from.node}.${e.from.port} → ${e.to.node}.${e.to.port}`,
        ),
      ),
      ['in1.left → out1.left', 'in1.right → out1.right'],
    );
    await waitCompiled(page);
    await loaded(page);
    // The stand-in passes its tone in at 0.5: it leaves at 0.5 on both channels.
    await page.waitForFunction(
      () => {
        const a: AnalyserNode = (window as unknown as K).__kit.engine.outAnalyser;
        const data = new Float32Array(a.fftSize);
        a.getFloatTimeDomainData(data);
        return data.some(v => Math.abs(v) > 0.4);
      },
      null,
      { timeout: 30000 },
    );
    const { speakers } = await recordOutput(page, 9600);
    for (const channel of [0, 1]) {
      const peak = Math.max(...speakers[channel]!.map(Math.abs));
      assert.ok(Math.abs(peak - 0.5) < 0.02, `channel ${channel}: peak ${peak}`);
    }
    const heard = await outputLoudest(page);
    assert.ok(Math.abs(heard.hz - 1000) < 60, `loudest at ${heard.hz} Hz`);
    assert.deepEqual(errors, []);
    await page.close();
  });

  it("while the host's audio stands still, den-kit waits, and loads the sound once it runs again", async () => {
    const { page, errors } = await open({ initScript: 'window.__holdHostAudio = true;' });
    await waitCompiled(page);
    // Longer than den-kit gives a device of the computer to start rendering.
    await page.waitForTimeout(4000);
    assert.equal(await kit(page, k => k.engine.hasNode), false);
    assert.equal(await kit(page, k => k.engineState.value), 'running');
    assert.deepEqual(await told(page), []);
    assert.deepEqual(await errorToasts(page), []);
    await page.evaluate(() => (window as unknown as K).__hostAudio.hold(false));
    await waitTold(page);
    assert.deepEqual(await told(page), [{ running: true, loaded: true, streams: 0 }]);
    // The same for a sound that changes while the audio stands still.
    await loaded(page);
    const before = await kit(page, k => k.engine.currentHash);
    await page.evaluate(() => (window as unknown as K).__hostAudio.hold(true));
    await changeSound(page, 9);
    await page.waitForTimeout(4000);
    assert.equal(await kit(page, k => k.engine.currentHash), before);
    assert.deepEqual(await errorToasts(page), []);
    await page.evaluate(() => (window as unknown as K).__hostAudio.hold(false));
    await loaded(page);
    assert.equal((await told(page)).length, 1);
    assert.deepEqual(errors, []);
    await page.close();
  });

  it('when the context stops before the sound is in place, the host hears once it runs again', async () => {
    const { page, errors } = await open({ initScript: 'window.__holdHostAudio = true;' });
    await waitCompiled(page);
    const run = (on: boolean) =>
      page.evaluate(async on => {
        const ctx: AudioContext = (window as unknown as K).__hostAudio.contexts[0];
        await (on ? ctx.resume() : ctx.suspend());
      }, on);
    // The sound waits for the host's clock when the host stops the context.
    await run(false);
    await loaded(page);
    assert.equal(await kit(page, k => k.engineState.value), 'suspended');
    assert.deepEqual(await told(page), []);
    await run(true);
    await waitTold(page);
    assert.deepEqual(await told(page), [{ running: true, loaded: true, streams: 0 }]);
    assert.deepEqual(errors, []);
    await page.close();
  });

  it('a sound compiled while the context was stopped is loaded once it runs again, before the host hears', async () => {
    const { page, errors } = await open({ initScript: 'window.__holdHostAudio = true;' });
    await waitCompiled(page);
    const run = (on: boolean) =>
      page.evaluate(async on => {
        const ctx: AudioContext = (window as unknown as K).__hostAudio.contexts[0];
        await (on ? ctx.resume() : ctx.suspend());
      }, on);
    await run(false);
    await loaded(page);
    // The sound changes while the context is stopped: den-kit compiles it and keeps the one it has.
    const before = await kit(page, k => k.engine.currentHash);
    await changeSound(page, 9);
    assert.equal(await kit(page, k => k.engine.currentHash), before);
    assert.deepEqual(await told(page), []);
    await page.evaluate(() => (window as unknown as K).__hostAudio.hold(false));
    await run(true);
    await waitTold(page);
    assert.deepEqual(await told(page), [{ running: true, loaded: true, streams: 0 }]);
    assert.equal(
      await kit(page, k => k.engine.currentHash),
      await kit(page, k => k.generated.value.hash),
    );
    assert.deepEqual(errors, []);
    await page.close();
  });

  it('with nothing to play, the host still hears that the sound is in place', async () => {
    const { page, errors } = await open();
    await waitCompiled(page);
    await kit(page, k =>
      k.commit([
        { op: 'setName', name: 'Nothing to play' },
        { op: 'removeNode', id: 'out1' },
      ]),
    );
    await reopenWith(page, 'Nothing to play');
    await waitTold(page);
    assert.equal(await kit(page, k => k.compileStatus.value), 'empty');
    assert.deepEqual(await told(page), [{ running: true, loaded: false, streams: 0 }]);
    assert.deepEqual(errors, []);
    await page.close();
  });

  it("with nothing left to play, den-kit lets go of the host's audio, and opens it again for the next patch that hears it", async () => {
    const { page, errors } = await open();
    await waitCompiled(page);
    await kit(page, k => k.loadStarter('chorus'));
    await loaded(page);
    await kit(page, k => k.engine.settled());
    assert.deepEqual(await streams(page), { opened: 1, live: 1 });
    await emptyPatch(page);
    assert.deepEqual(await streams(page), { opened: 1, live: 0 });
    await kit(page, k => k.loadStarter('chorus'));
    await loaded(page);
    await kit(page, k => k.engine.settled());
    assert.deepEqual(await streams(page), { opened: 2, live: 1 });
    const heard = await outputLoudest(page);
    assert.ok(Math.abs(heard.hz - 1000) < 60, `loudest at ${heard.hz} Hz`);
    assert.deepEqual(await errorToasts(page), []);
    assert.deepEqual(errors, []);
    await page.close();
  });

  it("a sound waiting for the host's audio to run is not heard once the patch empties meanwhile", async () => {
    const { page, errors } = await open();
    await waitCompiled(page);
    await loaded(page);
    const before = await kit(page, k => k.engine.currentHash);
    await page.evaluate(() => (window as unknown as K).__hostAudio.hold(true));
    await changeSound(page, 9);
    assert.equal(await kit(page, k => k.engine.currentHash), before);
    await emptyPatch(page);
    await page.evaluate(() => (window as unknown as K).__hostAudio.hold(false));
    await page.waitForTimeout(1000);
    assert.equal(await kit(page, k => k.engine.hasNode), false);
    assert.deepEqual(await errorToasts(page), []);
    assert.deepEqual(errors, []);
    await page.close();
  });

  it('with a patch that does not compile, the host still hears from den-kit, which says what is wrong', async () => {
    const { page } = await open();
    await waitCompiled(page);
    await kit(page, k =>
      k.commit([
        { op: 'setName', name: 'Does not compile' },
        {
          op: 'addNode',
          node: {
            id: 'box1',
            type: 'kit.codebox',
            code: "import { defineSubgraph } from '@unworklet/core';\nexport default defineSubgraph(() => ({ tick(i) { return { out: i.in.mul( } } }));",
          },
        },
        {
          op: 'connect',
          from: { node: 'box1', port: 'out' },
          to: { node: 'out1', port: 'left' },
          replace: true,
        },
      ]),
    );
    await reopenWith(page, 'Does not compile');
    await waitTold(page);
    assert.equal(await kit(page, k => k.compileStatus.value), 'error');
    assert.ok((await kit(page, k => k.compileIssues.value)).some((i: any) => i.node === 'box1'));
    assert.deepEqual(await told(page), [{ running: true, loaded: false, streams: 0 }]);
    await page.close();
  });

  it('a replaced context comes from the host too; den-kit closes the old one and does not tell the host again', async () => {
    const { page, errors } = await open({ query: '?rotateAfter=2' });
    await waitTold(page);
    await kit(page, k => k.engine.noteOn(50, 100));
    for (let n = 0; n < 4; n++) {
      await changeSound(page, 9 + n);
      await loaded(page);
    }
    const rotations = await kit(page, k => k.engine.stats.rotations);
    assert.ok(rotations >= 1, `rotations ${rotations}`);
    // A replaced context plays on until the swap has faded it out.
    await page.waitForFunction(() =>
      (window as unknown as K).__hostAudio.contexts
        .slice(0, -1)
        .every((c: AudioContext) => c.state === 'closed'),
    );
    const made = await contexts(page);
    assert.deepEqual(made, {
      states: [...Array.from({ length: rotations }, () => 'closed'), 'running'],
      playsInLast: true,
    });
    assert.ok((await outputPeak(page)) > 0.005, 'sounding in the new context');
    assert.equal((await told(page)).length, 1);
    assert.deepEqual(errors, []);
    await page.close();
  });

  // Playwright's page.evaluate counts as a click to the browser, so these two let the page keep its own record and
  // read it at the end.
  const record = `
    window.__seen = [];
    setInterval(() => {
      const kit = window.__kit, host = window.__hostAudio;
      window.__seen.push({
        state: kit ? kit.engineState.value : null,
        contexts: host ? host.contexts.map(c => c.state) : [],
        overlay: document.querySelector('[data-testid=start-overlay] h1')?.textContent ?? null,
        told: host ? host.ready.length : 0,
      });
    }, 100);`;
  type Seen = { state: string | null; contexts: string[]; overlay: string | null; told: number };
  async function openStrict() {
    const context = await strict.newContext({ viewport: { width: 1440, height: 900 } });
    const page = await context.newPage();
    await page.addInitScript({ content: `localStorage.clear();${record}` });
    await page.goto(`${h.url}?noStart`);
    return { page, context };
  }
  /** Where den-kit waits for a click: its start gave up, the overlay asks for a click, and the host's context is kept. */
  const waiting = (seen: Seen[]) =>
    seen.findIndex(
      s => s.state === 'off' && s.overlay === 'Click anywhere to start' && s.contexts.length === 1,
    );

  it('where the browser wants a click first, den-kit waits for it and goes on in the same context', async () => {
    const { page, context } = await openStrict();
    await new Promise(resolve => setTimeout(resolve, 6000));
    await page.mouse.click(700, 450);
    await new Promise(resolve => setTimeout(resolve, 6000));
    const seen: Seen[] = await page.evaluate(
      () => (window as unknown as { __seen: Seen[] }).__seen,
    );
    const waited = waiting(seen);
    assert.ok(waited >= 0, JSON.stringify(seen.slice(0, 60)));
    assert.deepEqual(seen[waited]!.contexts, ['suspended']);
    assert.deepEqual(
      { ...seen.at(-1)! },
      { state: 'running', contexts: ['running'], overlay: null, told: 1 },
    );
    await context.close();
  });

  it("where the host's context begins to run on its own, den-kit goes on without a click", async () => {
    const { page, context } = await openStrict();
    await new Promise(resolve => setTimeout(resolve, 6000));
    // The stand-in's context starts, as a host's audio does when it begins to run.
    await page.evaluate(() => (window as unknown as K).__hostAudio.contexts[0].resume());
    await new Promise(resolve => setTimeout(resolve, 6000));
    const seen: Seen[] = await page.evaluate(
      () => (window as unknown as { __seen: Seen[] }).__seen,
    );
    assert.ok(waiting(seen) >= 0, JSON.stringify(seen.slice(0, 60)));
    assert.deepEqual(
      { ...seen.at(-1)! },
      { state: 'running', contexts: ['running'], overlay: null, told: 1 },
    );
    await context.close();
  });
});
