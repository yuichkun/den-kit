// The Step Sequencer in a real browser, measured from the output: steps pressed
// on the module play a Sampler in a loop, without recompiling, and each press is
// one undo step.
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { Page } from 'playwright';
import {
  openKit,
  outputPeak,
  recordOutput,
  startHarness,
  waitCompiled,
  type Harness,
} from './harness.ts';

type K = { __kit: any };
let h: Harness;
before(async () => {
  h = await startHarness();
});
after(async () => {
  await h?.close();
});

const kit = (page: Page, fn: (k: any) => unknown): Promise<any> =>
  page.evaluate(`(${fn.toString()})(window.__kit)`);
async function settle(page: Page) {
  await page.waitForFunction(
    () => {
      const k = (window as unknown as K).__kit;
      return k.compileStatus.value !== 'waiting' && k.compileStatus.value !== 'compiling';
    },
    null,
    { timeout: 60000 },
  );
  await page.waitForTimeout(300);
}
/** Adds a quarter of a second of a sine as a mono 16-bit WAV asset. */
async function addTone(page: Page, name: string): Promise<void> {
  await page.evaluate(async name => {
    const rate = 48000,
      frames = 12000;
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
    view.setUint32(24, rate, true);
    view.setUint32(28, rate * 2, true);
    view.setUint16(32, 2, true);
    view.setUint16(34, 16, true);
    text(36, 'data');
    view.setUint32(40, frames * 2, true);
    for (let i = 0; i < frames; i++)
      view.setInt16(
        44 + i * 2,
        Math.round(32767 * 0.5 * Math.sin((2 * Math.PI * 220 * i) / rate)),
        true,
      );
    const k = (window as unknown as K).__kit;
    await k.addAssetFile(new File([view.buffer], name, { type: 'audio/wav' }));
  }, name);
}

describe('the step sequencer', () => {
  it('plays a Sampler on the steps pressed on the module, without recompiling; a press is one undo step', async () => {
    const { page, errors } = await openKit(h, {});
    await waitCompiled(page);
    await page.waitForFunction(() => (window as unknown as K).__kit.engine.hasNode, null, {
      timeout: 60000,
    });
    await addTone(page, 'kick.wav');
    assert.equal(
      await kit(
        page,
        k =>
          k.commit([
            {
              op: 'addNode',
              node: {
                id: 'seq1',
                type: 'kit.stepSequencer',
                pos: { x: 0, y: 720 },
                values: { bpm: 240 },
              },
            },
            {
              op: 'addNode',
              node: {
                id: 'kick1',
                type: 'den.samplePlayer',
                pos: { x: 480, y: 720 },
                config: { sound: 'assets/kick.wav' },
              },
            },
            {
              op: 'connect',
              from: { node: 'seq1', port: 'a' },
              to: { node: 'kick1', port: 'gate' },
            },
            {
              op: 'connect',
              from: { node: 'kick1', port: 'out' },
              to: { node: 'out1', port: 'left' },
              replace: true,
            },
          ]).ok,
      ),
      true,
    );
    await settle(page);
    assert.ok((await outputPeak(page, 600)) < 0.001, 'silent while no step is on');
    const built = await kit(page, k => ({
      hash: k.engine.currentHash,
      created: k.engine.stats.created,
    }));

    // Every fourth step: at 240 bpm, a hit every quarter of a second.
    for (const step of ['a1', 'a5', 'a9', 'a13'])
      // The click is sent to the step itself: the new modules may sit outside the view.
      await page.dispatchEvent(`[data-node="seq1"] [data-step="${step}"]`, 'click');
    assert.equal(await kit(page, k => k.doc.value.nodes.seq1.values.a5), true);
    await page.waitForTimeout(300);
    const playing = await outputPeak(page, 600);
    assert.ok(playing > 0.1, `the Sampler plays on the steps (peak ${playing})`);
    assert.deepEqual(
      await kit(page, k => ({ hash: k.engine.currentHash, created: k.engine.stats.created })),
      built,
      'pressing steps does not recompile',
    );

    // Undo takes back one press at a time.
    await kit(page, k => k.undo());
    assert.equal(await kit(page, k => k.doc.value.nodes.seq1.values.a13), false);
    assert.equal(await kit(page, k => k.doc.value.nodes.seq1.values.a9), true);

    // Stopped: silent again, and the pattern stays.
    await kit(page, k => k.commit([{ op: 'setValue', node: 'seq1', port: 'run', value: false }]));
    await page.waitForTimeout(400);
    assert.ok((await outputPeak(page, 400)) < 0.001, 'silent while run is off');
    assert.equal(await kit(page, k => k.doc.value.nodes.seq1.values.a1), true);
    assert.deepEqual(errors, []);
  });

  it("plays a Sampler's left and right on the steps", async () => {
    const { page, errors } = await openKit(h, {});
    await waitCompiled(page);
    await page.waitForFunction(() => (window as unknown as K).__kit.engine.hasNode, null, {
      timeout: 60000,
    });
    await addTone(page, 'kick.wav');
    const r = await kit(page, k => {
      const r = k.commit([
        {
          op: 'addNode',
          node: {
            id: 'seq1',
            type: 'kit.stepSequencer',
            pos: { x: 0, y: 720 },
            values: { bpm: 240, a1: true, a5: true, a9: true, a13: true },
          },
        },
        {
          op: 'addNode',
          node: {
            id: 'kick1',
            type: 'den.samplePlayer',
            pos: { x: 480, y: 720 },
            config: { sound: 'assets/kick.wav' },
          },
        },
        { op: 'connect', from: { node: 'seq1', port: 'a' }, to: { node: 'kick1', port: 'gate' } },
        ...['left', 'right'].map(port => ({
          op: 'connect',
          from: { node: 'kick1', port },
          to: { node: 'out1', port },
          replace: true,
        })),
      ]);
      return r.ok || String(r.error);
    });
    assert.equal(r, true);
    await settle(page);
    // A hit every quarter of a second: half a second holds at least one.
    const { patch } = await recordOutput(page, 24000);
    for (const [i, channel] of patch.entries()) {
      const peak = Math.max(...channel.map(Math.abs));
      assert.ok(peak > 0.1, `channel ${i} plays on the steps (peak ${peak})`);
    }
    assert.deepEqual(errors, []);
  });

  it('inside a part, a step that is a parameter of the part reads and sets the value of the use', async () => {
    const { page, errors } = await openKit(h, {});
    await waitCompiled(page);
    await kit(page, k => {
      for (const ops of [
        [{ op: 'addNode', node: { id: 'seq1', type: 'kit.stepSequencer', pos: { x: 0, y: 720 } } }],
        [{ op: 'makePart', ids: ['seq1'], name: 'Beat' }],
        [{ op: 'addParam', part: 'beat', node: 'seq1', port: 'a1' }],
      ]) {
        const r = k.commit(ops);
        if (!r.ok) throw r.error;
      }
    });
    const use = await kit(
      page,
      k => (Object.values(k.doc.value.nodes) as any[]).find(n => n.part === 'beat').id,
    );
    assert.ok(await page.evaluate(id => (window as any).__kit.enterPart(id), use));
    const step = '[data-node="seq1"] [data-step="a1"]';
    await page.waitForSelector(step, { state: 'attached' });
    const param = await kit(
      page,
      k => k.doc.value.parts.beat.params.find((p: any) => p.port === 'a1').id,
    );
    const value = () =>
      page.evaluate(
        ([id, port]) => (window as any).__kit.doc.value.nodes[id!].values[port!],
        [use, param],
      );
    await page.dispatchEvent(step, 'click');
    assert.equal(await value(), true);
    assert.equal(await page.getAttribute(step, 'aria-pressed'), 'true');
    await page.dispatchEvent(step, 'click');
    assert.equal(await value(), false);
    assert.equal(await page.getAttribute(step, 'aria-pressed'), 'false');
    assert.deepEqual(errors, []);
  });

  it('shows a cable into a step: its end on the module, and the inspector takes it out', async () => {
    const { page, errors } = await openKit(h, {});
    await waitCompiled(page);
    assert.equal(
      await kit(
        page,
        k =>
          k.commit([
            {
              op: 'addNode',
              node: { id: 'seq1', type: 'kit.stepSequencer', pos: { x: 240, y: 720 } },
            },
            { op: 'addNode', node: { id: 'cmp1', type: 'kit.compare', pos: { x: 0, y: 720 } } },
            {
              op: 'connect',
              from: { node: 'cmp1', port: 'out' },
              to: { node: 'seq1', port: 'b3' },
            },
          ]).ok,
      ),
      true,
    );
    const handle = '[data-node="seq1"] .vue-flow__handle[data-handleid="b3"]';
    await page.waitForSelector(handle, { state: 'attached' });
    assert.equal(await page.locator('[data-node="seq1"] [data-step="b3"]').isDisabled(), true);
    await kit(page, k => k.select(['seq1']));
    const row = page.locator('[data-testid=inspector] .row', {
      has: page.locator('label', { hasText: /^b3$/ }),
    });
    await row.locator('button[title="Disconnect"]').click();
    assert.equal(
      await kit(page, k => Object.values(k.doc.value.edges).some((e: any) => e.to.node === 'seq1')),
      false,
    );
    await page.waitForSelector(handle, { state: 'detached' });
    assert.equal(await page.locator('[data-node="seq1"] [data-step="b3"]').isDisabled(), false);
    assert.deepEqual(errors, []);
  });
});
