// The audio engine in a real browser: create → sound → rewire → keeps sounding →
// failure keeps the previous sound; plus what goes wrong (runaway feedback, a
// codebox that never finishes building or tries to reach out, a device at another rate,
// a device that closes).
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Page } from 'playwright';
import {
  openKit,
  outputLoudest,
  outputPeak,
  recordOutput,
  reloadKit,
  savedRecord,
  startAudio,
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

// Run fn(window.__kit) in the page (fn is serialized; it must not close over test variables).
const kit = (page: Page, fn: (k: any) => unknown): Promise<any> =>
  page.evaluate(`(${fn.toString()})(window.__kit)`);
async function ready(query = '') {
  const { page, errors } = await openKit(h, { query });
  await waitCompiled(page);
  await page.waitForFunction(() => (window as unknown as K).__kit.engine.hasNode, null, {
    timeout: 60000,
  });
  return { page, errors };
}
async function settle(page: Page) {
  await page.waitForFunction(
    () => {
      const k = (window as unknown as K).__kit;
      return k.compile.value.is !== 'waiting' && k.compile.value.is !== 'compiling';
    },
    null,
    { timeout: 60000 },
  );
  await page.waitForTimeout(150);
}

/** Puts a feedback loop on the left output: noise, and the sample before times `gain`. */
async function addFeedback(page: Page, gain: number) {
  const ok = await page.evaluate(
    gain =>
      (window as unknown as K).__kit.commit([
        { op: 'addNode', node: { id: 'noise1', type: 'den.seededNoise' } },
        { op: 'addNode', node: { id: 'h1', type: 'kit.history' } },
        { op: 'addNode', node: { id: 'sum1', type: 'kit.add' } },
        { op: 'addNode', node: { id: 'fb1', type: 'kit.gain', values: { gain } } },
        { op: 'connect', from: { node: 'noise1', port: 'out' }, to: { node: 'sum1', port: 'a' } },
        { op: 'connect', from: { node: 'h1', port: 'out' }, to: { node: 'fb1', port: 'in' } },
        { op: 'connect', from: { node: 'fb1', port: 'out' }, to: { node: 'sum1', port: 'b' } },
        { op: 'connect', from: { node: 'sum1', port: 'out' }, to: { node: 'h1', port: 'in' } },
        {
          op: 'connect',
          from: { node: 'sum1', port: 'out' },
          to: { node: 'out1', port: 'left' },
          replace: true,
        },
      ]).ok,
    gain,
  );
  assert.equal(ok, true);
  await settle(page);
}

describe('audio engine', () => {
  it('plays, survives a structural edit while a note is held, and keeps the old sound when compilation fails', async () => {
    const { page, errors } = await ready();
    await kit(page, k => k.engine.noteOn(48, 100));
    assert.ok((await outputPeak(page)) > 0.005, 'bass should sound');
    const firstHash = await kit(page, k => k.engine.currentHash);
    // Structural edit while the key is held: new artifact, held note re-sent.
    await kit(page, k =>
      k.commit([{ op: 'setConfig', node: 'osc1', key: 'waveform', value: 'sine' }]),
    );
    await settle(page);
    await page.waitForFunction(
      h0 => (window as unknown as K).__kit.engine.currentHash !== h0,
      firstHash,
    );
    assert.ok((await outputPeak(page)) > 0.005, 'still sounding after the swap');
    // Now break it: a codebox with a syntax error in the signal path.
    const before = await kit(page, k => k.engine.currentHash);
    const r = await kit(
      page,
      k =>
        k.commit([
          {
            op: 'addNode',
            node: {
              id: 'box1',
              type: 'kit.codebox',
              code: "import { defineSubgraph } from '@unworklet/core';\nexport default defineSubgraph(() => ({ tick(i) { return { out: i.in.mul( } } }));",
            },
          },
          { op: 'connect', from: { node: 'gain1', port: 'out' }, to: { node: 'box1', port: 'in' } },
          {
            op: 'connect',
            from: { node: 'box1', port: 'out' },
            to: { node: 'out1', port: 'left' },
            replace: true,
          },
        ]).ok,
    );
    assert.equal(r, true);
    const status = await waitCompiled(page);
    assert.equal(status.status, 'error');
    const issues = await kit(page, k => k.compileIssues.value);
    assert.ok(
      issues.some((i: { node?: string; line?: number }) => i.node === 'box1' && i.line),
      `codebox error attributed with a line: ${JSON.stringify(issues)}`,
    );
    assert.equal(
      await kit(page, k => k.engine.currentHash),
      before,
      'previous artifact stays loaded',
    );
    assert.ok((await outputPeak(page)) > 0.005, 'previous sound keeps playing');
    // Undo returns to a compilable patch.
    await kit(page, k => k.undo());
    assert.equal((await waitCompiled(page)).status, 'ok');
    await kit(page, k => k.engine.noteOff(48));
    assert.deepEqual(
      errors.filter(e => !e.includes('favicon')),
      [],
    );
    await page.close();
  });

  it('the same note held from two places at once sounds until the last one lets go', async () => {
    const { page } = await ready();
    // A computer key and a click on the keyboard, or two MIDI devices: each holds the note on its own.
    await kit(page, k => {
      k.noteOn(48, 100);
      k.noteOn(48, 100);
      k.noteOff(48);
    });
    assert.deepEqual(await kit(page, k => k.engine.heldNotes), [48]);
    assert.ok((await outputPeak(page)) > 0.005, 'still sounding while one place holds the note');
    await kit(page, k => k.noteOff(48));
    await page.waitForTimeout(1500);
    assert.deepEqual(await kit(page, k => k.engine.heldNotes), []);
    assert.ok((await outputPeak(page)) < 0.002, 'quiet once both let go');
    await page.close();
  });

  it('value edits reach the AudioParam without recompiling', async () => {
    const { page } = await ready();
    const started = await kit(page, k => k.compiler.stats.started);
    await kit(page, k => k.commit([{ op: 'setValue', node: 'gain1', port: 'gain', value: 0.5 }]));
    await page.waitForTimeout(100);
    assert.equal(await kit(page, k => k.compiler.stats.started), started);
    assert.equal(await kit(page, k => k.compile.value.is), 'ok');
    const value = await kit(page, async k => {
      await new Promise(r => setTimeout(r, 50));
      return (k.engine as any).current.node.params.gain1_gain.value;
    });
    assert.ok(Math.abs(value - 0.5) < 1e-6, `param value ${value}`);
    await page.close();
  });

  it('a value set at once glides there: a typed value, a reset, the AI and undo move the sound without a jump', async () => {
    const { page } = await ready();
    // A steady 0.5 through a Gain to the left output: the output is 0.5 × gain, so a jump in the gain is a jump in
    // the sound. A note number (pitch in steps) feeds a silent Gain on the right.
    await kit(page, k =>
      k.commit([
        { op: 'addNode', node: { id: 'dc1', type: 'kit.value', values: { value: 0.5 } } },
        { op: 'addNode', node: { id: 'g1', type: 'kit.gain', values: { gain: 1 } } },
        { op: 'addNode', node: { id: 'note1', type: 'kit.mtof', values: { note: 60 } } },
        { op: 'addNode', node: { id: 'mute1', type: 'kit.gain', values: { gain: 0 } } },
        { op: 'connect', from: { node: 'dc1', port: 'out' }, to: { node: 'g1', port: 'in' } },
        {
          op: 'connect',
          from: { node: 'g1', port: 'out' },
          to: { node: 'out1', port: 'left' },
          replace: true,
        },
        { op: 'connect', from: { node: 'note1', port: 'out' }, to: { node: 'mute1', port: 'in' } },
        {
          op: 'connect',
          from: { node: 'mute1', port: 'out' },
          to: { node: 'out1', port: 'right' },
          replace: true,
        },
      ]),
    );
    await settle(page);
    await page.waitForFunction(
      () => {
        const k = (window as unknown as K).__kit;
        return k.engine.currentHash === k.generated.value.hash;
      },
      null,
      { timeout: 60000 },
    );
    await page.waitForTimeout(100);
    // Records while `change` runs; the largest step between two samples, and where the sound starts and ends.
    const across = async (change: (k: any) => unknown) => {
      const recording = recordOutput(page, 14400);
      await page.waitForTimeout(150);
      await kit(page, change);
      const left = (await recording).patch[0];
      let step = 0;
      for (let i = 1; i < left.length; i++)
        step = Math.max(step, Math.abs(left[i]! - left[i - 1]!));
      return { step, from: left[0]!, to: left[left.length - 1]! };
    };
    const glides = async (what: string, change: (k: any) => unknown, from: number, to: number) => {
      const r = await across(change);
      assert.ok(
        Math.abs(r.from - 0.5 * from) < 1e-4 && Math.abs(r.to - 0.5 * to) < 1e-4,
        `${what}: ${JSON.stringify(r)}`,
      );
      // Set at once, the whole change lands between two samples; it is spread over the glide instead.
      assert.ok(r.step < (0.5 * Math.abs(to - from)) / 100, `${what}: a step of ${r.step}`);
    };
    await glides(
      'a typed value',
      k => k.commit([{ op: 'setValue', node: 'g1', port: 'gain', value: 0.2 }]),
      1,
      0.2,
    );
    // What a double-click on a knob commits: its default, as its own gesture.
    await glides(
      'a reset',
      k =>
        k.commit([{ op: 'setValue', node: 'g1', port: 'gain', value: 1 }], { gesture: 'reset-1' }),
      0.2,
      1,
    );
    await glides(
      'the AI',
      k =>
        k.commit([{ op: 'setValue', node: 'g1', port: 'gain', value: 0.3 }], {
          author: { kind: 'ai-llm', take: 'quieter' },
        }),
      1,
      0.3,
    );
    await glides('undo', k => k.undo(), 0.3, 1);
    await kit(page, k => k.select(['g1']));
    const glide = page.locator('[data-glide=gain]');
    assert.equal(await glide.getAttribute('aria-pressed'), 'true');
    await glide.click();
    const jump = await across(k =>
      k.commit([{ op: 'setValue', node: 'g1', port: 'gain', value: 0.2 }]),
    );
    assert.ok(Math.abs(jump.step - 0.4) < 1e-5, JSON.stringify(jump));
    await kit(page, k => {
      k.undo();
      k.undo();
    });
    assert.equal(await glide.getAttribute('aria-pressed'), 'true');
    // Pitch in steps is not glided: the first new note number the sound takes is 72, not a step on the way there.
    const note = await kit(page, async k => {
      const param = k.engine.current.node.params.note1_note;
      k.commit([{ op: 'setValue', node: 'note1', port: 'note', value: 72 }]);
      // `value` follows the audio thread, which a busy machine can hold back past a fixed wait.
      for (let waited = 0; param.value === 60 && waited < 2000; waited += 2)
        await new Promise(r => setTimeout(r, 2));
      return param.value;
    });
    assert.equal(note, 72);
    await page.close();
  });

  it('a drag that moves a value every frame keeps up with the hand and does not click', async () => {
    const { page } = await ready();
    await kit(page, k =>
      k.commit([
        { op: 'addNode', node: { id: 'dc1', type: 'kit.value', values: { value: 0.5 } } },
        { op: 'addNode', node: { id: 'g1', type: 'kit.gain', values: { gain: 1 } } },
        { op: 'connect', from: { node: 'dc1', port: 'out' }, to: { node: 'g1', port: 'in' } },
        {
          op: 'connect',
          from: { node: 'g1', port: 'out' },
          to: { node: 'out1', port: 'left' },
          replace: true,
        },
      ]),
    );
    await settle(page);
    await page.waitForFunction(
      () => {
        const k = (window as unknown as K).__kit;
        return k.engine.currentHash === k.generated.value.hash;
      },
      null,
      { timeout: 60000 },
    );
    await page.waitForTimeout(100);
    const recording = recordOutput(page, 48000);
    await page.waitForTimeout(150);
    // 1 → 0.2 in 40 moves, one a frame, as one gesture; how far the AudioParam is behind the hand at each move.
    const behind: number[] = await kit(page, async k => {
      const param = k.engine.current.node.params.g1_gain;
      const lags: number[] = [];
      for (let n = 1; n <= 40; n++) {
        const value = 1 - (0.8 * n) / 40;
        k.commit([{ op: 'setValue', node: 'g1', port: 'gain', value }], { gesture: 'drag-1' });
        await new Promise(r => setTimeout(r, 16));
        lags.push(Math.abs(param.value - value));
      }
      await new Promise(r => setTimeout(r, 100));
      lags.push(Math.abs(param.value - 0.2));
      return lags;
    });
    const left = (await recording).patch[0];
    let step = 0;
    for (let i = 1; i < left.length; i++) step = Math.max(step, Math.abs(left[i]! - left[i - 1]!));
    // Each move is 0.02 of gain (0.01 of the sound): never more than a fraction of it between two samples.
    assert.ok(step < 0.002, `a step of ${step}`);
    // A frame after each move the AudioParam has (nearly) caught up, and it ends where the hand stopped.
    assert.ok(Math.max(...behind.slice(0, -1)) < 0.02, `behind the hand by ${behind}`);
    assert.ok(behind.at(-1)! < 1e-6, `ends ${behind.at(-1)} away`);
    await page.close();
  });

  it('the speakers receive the patch samples at unity gain below the clipping threshold', async () => {
    const { page } = await ready();
    await kit(page, k => k.engine.noteOn(48, 100));
    await page.waitForTimeout(200);
    const { patch, speakers } = await recordOutput(page, 9600);
    assert.equal(await kit(page, k => k.engine.volume), 1);
    const peak = Math.max(...patch.flat().map(Math.abs));
    // Sounding, and under the level where the clipper starts to act.
    assert.ok(peak > 0.01 && peak < 0.98, `patch peak ${peak}`);
    let worst = 0;
    for (const channel of [0, 1])
      for (let i = 0; i < patch[channel]!.length; i++)
        worst = Math.max(worst, Math.abs(speakers[channel]![i]! - patch[channel]![i]!));
    assert.ok(worst < 1e-5, `the speakers differ from the patch by up to ${worst}`);
    await page.close();
  });

  it('a knob turned while a new sound loads is heard once it plays', async () => {
    const { page } = await ready();
    const attack = await kit(page, async k => {
      const engine = k.engine;
      const load = engine.load;
      let loaded: Promise<void> = Promise.resolve();
      let started: () => void = () => {};
      const loading = new Promise<void>(resolve => (started = resolve));
      engine.load = (...args: unknown[]) => {
        engine.load = load;
        loaded = load.apply(engine, args);
        started();
        return loaded;
      };
      k.commit([{ op: 'setConfig', node: 'osc1', key: 'waveform', value: 'sine' }]);
      await loading;
      k.commit([{ op: 'setValue', node: 'aenv1', port: 'attack', value: 2 }]);
      await loaded;
      await new Promise(r => setTimeout(r, 100));
      return engine.current.node.params.aenv1_attack.value;
    });
    assert.equal(attack, 2);
    await page.close();
  });

  it('a burst of structural edits ends on the latest patch with few compiles', async () => {
    const { page } = await ready();
    const started = await kit(page, k => k.compiler.stats.started);
    for (let n = 0; n < 12; n++)
      await kit(page, k =>
        k.commit([
          {
            op: 'setConfig',
            node: 'osc1',
            key: 'waveform',
            value: k.doc.value.nodes.osc1.config.waveform === 'saw' ? 'sine' : 'saw',
          },
        ]),
      );
    await settle(page);
    await page.waitForFunction(
      () => {
        const k = (window as unknown as K).__kit;
        return k.engine.currentHash === k.generated.value.hash;
      },
      null,
      { timeout: 60000 },
    );
    const compiles = (await kit(page, k => k.compiler.stats.started)) - started;
    assert.ok(compiles <= 3, `compiled ${compiles} times`);
    await page.close();
  });

  it('many swaps rotate the AudioContext and leak no nodes', async () => {
    const { page, errors } = await ready('?rotateAfter=6');
    await kit(page, k => k.engine.noteOn(50, 100));
    for (let n = 0; n < 14; n++) {
      await page.evaluate(
        held =>
          (window as unknown as K).__kit.commit([
            { op: 'setValue', node: 'filter1', port: 'resonance', value: 0.6 },
            { op: 'setConfig', node: 'voice1', key: 'heldCapacity', value: held },
          ]),
        8 + n,
      );
      await settle(page);
    }
    await page.waitForTimeout(300);
    const stats = await kit(page, k => k.engine.stats);
    assert.ok(stats.rotations >= 1, JSON.stringify(stats));
    assert.ok(
      stats.created - stats.disposed <= 2 && stats.created - stats.disposed >= 1,
      JSON.stringify(stats),
    );
    assert.ok((await outputPeak(page)) > 0.005, 'sounding after rotation');
    assert.deepEqual(errors, []);
    await page.close();
  });

  it('swapping back and forth between two versions replaces the AudioContext too, and keeps sounding', async () => {
    const { page, errors } = await ready();
    await kit(page, k => k.engine.noteOn(45, 100));
    // Adding a module and taking it away again: after the first two, every load is a sound compiled before.
    for (let n = 0; n < 20; n++) {
      const swaps = await kit(page, k => k.engine.stats.swaps);
      await page.evaluate(
        add =>
          (window as unknown as K).__kit.commit(
            add
              ? [
                  { op: 'addNode', node: { id: 'g9', type: 'kit.gain' } },
                  {
                    op: 'connect',
                    from: { node: 'gain1', port: 'out' },
                    to: { node: 'g9', port: 'in' },
                  },
                  {
                    op: 'connect',
                    from: { node: 'g9', port: 'out' },
                    to: { node: 'out1', port: 'right' },
                  },
                ]
              : [{ op: 'removeNode', id: 'g9' }],
          ),
        n % 2 === 0,
      );
      await page.waitForFunction(
        swaps => (window as unknown as K).__kit.engine.stats.swaps > swaps,
        swaps,
        { timeout: 30000 },
      );
    }
    await page.waitForTimeout(300);
    const stats = await kit(page, k => k.engine.stats);
    assert.ok(stats.rotations >= 1, JSON.stringify(stats));
    assert.ok(stats.created - stats.disposed <= 2, JSON.stringify(stats));
    assert.ok((await outputPeak(page)) > 0.005, 'sounding after the context was replaced');
    assert.deepEqual(errors, []);
    await page.close();
  });

  it('a sound that cannot start shows as an error until one does, and the previous sound keeps playing', async () => {
    const { page, errors } = await ready();
    await kit(page, k => k.engine.noteOn(45, 100));
    await kit(page, k => {
      const load = k.engine.load.bind(k.engine);
      k.engine.load = async () => {
        k.engine.load = load;
        throw new Error('No room for another processor.');
      };
    });
    await kit(page, k =>
      k.commit([{ op: 'setConfig', node: 'osc1', key: 'waveform', value: 'sine' }]),
    );
    await page.waitForFunction(() => (window as unknown as K).__kit.compile.value.is === 'error');
    assert.match(
      (await page.textContent('[data-testid=banner]')) ?? '',
      /could not start.*No room for another processor/,
    );
    assert.ok((await outputPeak(page)) > 0.005, 'the previous sound keeps playing');
    await kit(page, k =>
      k.commit([{ op: 'setConfig', node: 'osc1', key: 'waveform', value: 'saw' }]),
    );
    await page.waitForFunction(
      () => (window as unknown as K).__kit.compile.value.is === 'ok',
      null,
      {
        timeout: 60000,
      },
    );
    await page.waitForFunction(() => !document.querySelector('[data-testid=banner]'));
    assert.deepEqual(errors, []);
    await page.close();
  });

  it('the test input of an effect stops when an empty patch replaces it', async () => {
    const { page } = await ready();
    await kit(page, k => k.loadStarter('chorus'));
    await page.waitForFunction(
      () => (window as unknown as K).__kit.engine.current?.info.audioIn,
      null,
      { timeout: 60000 },
    );
    await kit(page, k => k.setInput('chords'));
    const input = (k: any) => ({
      timer: !!k.engine.inputTimer,
      sources: k.engine.inputSources.length,
      bus: k.engine.inputBus.gain.value,
    });
    assert.equal((await kit(page, input)).timer, true, 'the chords play');
    await kit(page, async k => {
      const { emptyDocument } = await import('/src/work/schema.ts' as string);
      k.replace(emptyDocument('Untitled'), 'New patch');
    });
    await page.waitForFunction(
      () => (window as unknown as K).__kit.compile.value.is === 'empty',
      null,
      { timeout: 30000 },
    );
    assert.deepEqual(await kit(page, input), { timer: false, sources: 0, bus: 0 });
    await page.close();
  });

  it('a sound still loading when the patch empties is not heard', async () => {
    const { page } = await ready();
    const hasNode = await kit(page, async k => {
      const g = k.generated.value;
      k.engine.noteOn(48, 100);
      const loading = k.engine.load(k.compiler.cached(g.hash), {
        values: { ...g.values },
        voices: !!g.voices,
        audioIn: g.audioIn,
        probes: g.probes.length,
      });
      // The patch empties before the load ends, as when Out is deleted: nothing to play.
      k.engine.unload();
      await loading;
      await new Promise(r => setTimeout(r, 200));
      return k.engine.hasNode;
    });
    assert.equal(hasNode, false);
    assert.ok((await outputPeak(page)) < 0.002, 'quiet');
    await kit(page, k => k.engine.noteOff(48));
    await page.close();
  });

  it('ignores invalid output with mute off and checks the sounding patch when mute is turned on', async () => {
    const { page } = await ready();
    await page.click('[data-testid=desktop-settings-open]');
    await page.getByTestId('settings-sound').click();
    const mute = page.getByRole('checkbox', { name: 'Mute runaway sound' });
    await mute.uncheck();
    await kit(page, k =>
      k.commit([
        {
          op: 'addNode',
          node: {
            id: 'invalid',
            type: 'kit.codebox',
            code: `import { defineSubgraph, f32, type Node } from '@unworklet/core';
export default defineSubgraph(() => ({
  tick(i: { in: Node<'f32'> }) {
    return { out: f32(0).div(f32(0)) };
  },
}));`,
          },
        },
        {
          op: 'connect',
          from: { node: 'invalid', port: 'out' },
          to: { node: 'out1', port: 'left' },
          replace: true,
        },
      ]),
    );
    await settle(page);
    assert.equal(
      await kit(page, k => k.compile.value.is),
      'ok',
      await kit(page, k => k.compile.value.message),
    );
    await page.waitForFunction(() => {
      const k = (window as unknown as K).__kit;
      return k.engine.currentHash === k.generated.value.hash;
    });
    assert.equal(await kit(page, k => k.engine.stats.healthEvents), 0);
    assert.equal(
      await kit(page, k =>
        k.toasts.value.some((t: { text: string }) => /runaway|NaN/.test(t.text)),
      ),
      false,
    );
    await mute.check();
    await page.waitForFunction(
      () => (window as unknown as K).__kit.engine.stats.healthEvents > 0,
      null,
      { timeout: 10000 },
    );
    await page.close();
  });

  it('runaway feedback is muted, reported and recoverable; the safety stage bounds the output', async () => {
    const { page } = await ready();
    await addFeedback(page, 1.5);
    await page.waitForFunction(
      () => (window as unknown as K).__kit.engine.stats.healthEvents > 0,
      null,
      { timeout: 15000 },
    );
    const peak = await outputPeak(page, 400);
    assert.ok(peak <= 0.99, `post-safety peak ${peak}`);
    assert.ok(
      await kit(page, k =>
        k.toasts.value.some((t: { text: string }) => /runaway|NaN/.test(t.text)),
      ),
    );
    // It keeps running away: muted, explained in a banner (not a blocking overlay)…
    await page.waitForSelector('[data-testid=banner]', { timeout: 20000 });
    assert.match((await page.textContent('[data-testid=banner]')) ?? '', /muted/i);
    assert.equal(await page.$('[data-testid=start-overlay]'), null);
    // …and the next change (here: undo) brings the sound back without any button.
    await kit(page, k => k.undo());
    await settle(page);
    await page.waitForFunction(() => !document.querySelector('[data-testid=banner]'), null, {
      timeout: 20000,
    });
    assert.equal(await kit(page, k => k.healthMuted.value), false);
    await page.close();
  });

  it('a muted feedback loop sounds again once its gain is turned down, and after ⌘.', async () => {
    const { page, errors } = await ready();
    const says = (text: string) =>
      page.getByTestId('banner').getByText(text).waitFor({ timeout: 20000 });
    /** A value in each frame, as a quick turn of the knob gives: the loop runs away until the last one reaches it. */
    const turn = (gains: number[]) =>
      page.evaluate(async gains => {
        for (const value of gains) {
          (window as unknown as K).__kit.commit([
            { op: 'setValue', node: 'fb1', port: 'gain', value },
          ]);
          await new Promise(requestAnimationFrame);
        }
      }, gains);
    /** Whether the loop is heard, and not muted again, within ten seconds. */
    const heard = async () => {
      for (let i = 0; i < 20; i++) {
        const peak = await outputPeak(page, 500);
        if (peak > 0.01 && !(await kit(page, k => k.healthMuted.value))) return true;
      }
      return false;
    };
    await addFeedback(page, 1.5);
    await says('Sound is muted');
    await turn([1.3, 1.1, 0.9]);
    assert.ok(await heard(), 'the loop sounds at the lower gain');

    await turn([1.5]);
    await says('Sound is muted');
    await turn([0.9]);
    await page.keyboard.press('Control+Period');
    await says('Sound is stopped');
    await page.keyboard.press('KeyA');
    assert.ok(await heard(), 'the loop sounds again after the stop');
    assert.deepEqual(errors, []);
    await page.close();
  });

  it('the first sound plays even when loading Binaryen takes longer than the compile limit', async () => {
    const limit = 4000;
    let loads = 0;
    const delay = {
      route: '',
      handle(req: { url?: string }, _res: unknown, next: () => void) {
        if (!req.url?.includes('/binaryen.js')) return next();
        loads++;
        setTimeout(next, limit + 500);
      },
    };
    h.server.middlewares.stack.unshift(delay);
    try {
      const { page } = await openKit(h, { query: `?compileTimeout=${limit}` });
      try {
        assert.equal((await waitCompiled(page)).status, 'ok');
        assert.equal(loads, 1);
        assert.equal(await kit(page, k => k.compiler.stats.timeouts), 0);
        await page.waitForFunction(() => (window as unknown as K).__kit.engine.hasNode);
        await page.keyboard.down('a');
        assert.ok((await outputPeak(page)) > 0.005, 'the first note sounds');
      } finally {
        await page.close();
      }
    } finally {
      h.server.middlewares.stack.splice(h.server.middlewares.stack.indexOf(delay), 1);
    }
  });

  it('a codebox that loops forever while building times out; the worker is replaced', async () => {
    const { page } = await ready('?compileTimeout=4000');
    const before = await kit(page, k => k.engine.currentHash);
    await kit(page, k =>
      k.commit([
        {
          op: 'addNode',
          node: {
            id: 'box1',
            type: 'kit.codebox',
            code: "import { defineSubgraph, type Node } from '@unworklet/core';\nexport default defineSubgraph(() => { while (Date.now() > 0) { /* never ends */ } return { tick(i: { in: Node<'f32'> }) { return { out: i.in }; } }; });",
          },
        },
        { op: 'connect', from: { node: 'gain1', port: 'out' }, to: { node: 'box1', port: 'in' } },
        {
          op: 'connect',
          from: { node: 'box1', port: 'out' },
          to: { node: 'out1', port: 'left' },
          replace: true,
        },
      ]),
    );
    const status = await waitCompiled(page, 30000);
    assert.equal(status.status, 'error');
    assert.match(status.message, /timed out/);
    assert.equal(await kit(page, k => k.engine.currentHash), before);
    assert.equal(await kit(page, k => k.compiler.stats.timeouts), 1);
    await kit(page, k => k.undo());
    assert.equal((await waitCompiled(page)).status, 'ok');
    await page.close();
  });

  it("a codebox's code has no network or storage while the sound is built", async () => {
    const { page } = await ready();
    const before = await kit(page, k => k.engine.currentHash);
    await kit(page, k =>
      k.commit([
        {
          op: 'addNode',
          node: {
            id: 'box1',
            type: 'kit.codebox',
            code: "import { defineSubgraph, type Node } from '@unworklet/core';\nexport default defineSubgraph(() => { const g = globalThis as unknown as Record<string, unknown>; const reach = ['fetch', 'XMLHttpRequest', 'WebSocket', 'EventSource', 'importScripts', 'indexedDB', 'caches'].filter(name => g[name] !== undefined); if (reach.length) throw new Error(`reachable: ${reach.join(', ')}`); if (Date.now() > 0) throw new Error('nothing reachable'); return { tick(i: { in: Node<'f32'> }) { return { out: i.in }; } }; });",
          },
        },
        { op: 'connect', from: { node: 'gain1', port: 'out' }, to: { node: 'box1', port: 'in' } },
        {
          op: 'connect',
          from: { node: 'box1', port: 'out' },
          to: { node: 'out1', port: 'left' },
          replace: true,
        },
      ]),
    );
    const status = await waitCompiled(page, 30000);
    assert.equal(status.status, 'error');
    assert.match(status.message, /nothing reachable/);
    assert.equal(await kit(page, k => k.engine.currentHash), before);
    await page.close();
  });

  it("a codebox's code reaches no network while the sound is built, whatever code it evaluates", async () => {
    // A server that records every request; the codebox tries every way out of the worker it has.
    const reached: string[] = [];
    // And den-kit's own server, which records the requests marked as the codebox's before it
    // handles them: the AI bridge it passes requests to, and files of the checkout.
    const local: string[] = [];
    const recorder = {
      route: '',
      handle: (req: { url?: string }, _res: unknown, next: () => void) => {
        if (req.url?.includes('codebox-probe')) local.push(req.url);
        next();
      },
    };
    h.server.middlewares.stack.unshift(recorder);
    const record = createServer((req, res) => {
      reached.push(req.url ?? '');
      res.writeHead(200, {
        'content-type': 'text/javascript',
        'access-control-allow-origin': '*',
        'cross-origin-resource-policy': 'cross-origin',
      });
      res.end('export {};');
    });
    record.on('upgrade', (req, socket) => {
      reached.push(req.url ?? '');
      socket.destroy();
    });
    await new Promise<void>(resolve => record.listen(0, '127.0.0.1', resolve));
    const at = `127.0.0.1:${(record.address() as AddressInfo).port}`;
    try {
      const { page } = await ready();
      const tries = String.raw`
const g = globalThis as unknown as Record<string, any>;
const http = 'http://${at}';
const settle = (p: any) => void p?.then?.(undefined, () => undefined);
settle(import(http + '/import'));
settle((0, eval)("import('" + http + "/eval')"));
settle(new Function("return import('" + http + "/function')")());
settle((async () => {}).constructor("return import('" + http + "/async-function')")());
g.setTimeout("import('" + http + "/timer')", 0);
settle((0, eval)("import('data:text/javascript,import \"" + http + "/data-module\"')"));
settle((0, eval)("import(URL.createObjectURL(new Blob(['import \"" + http + "/blob-module\"'], { type: 'text/javascript' })))"));
try { settle(new g.FontFace('probe', 'url(' + http + '/font)').load()); } catch {}
try { settle(new g.WebSocketStream('ws://${at}/socket').opened); } catch {}
settle((0, eval)("import('/__kit/token?codebox-probe')"));
settle((0, eval)("import('/package.json?import&codebox-probe')"));
settle((0, eval)("import('/package.json?codebox-probe', { with: { type: 'json' } })"));`;
      await kit(
        page,
        new Function(
          'k',
          `return k.commit(${JSON.stringify([
            {
              op: 'addNode',
              node: {
                id: 'box1',
                type: 'kit.codebox',
                code: `import { defineSubgraph, type Node } from '@unworklet/core';\nexport default defineSubgraph(() => {${tries}\nif (Date.now() > 0) throw new Error('tried every way out'); return { tick(i: { in: Node<'f32'> }) { return { out: i.in }; } }; });`,
              },
            },
            {
              op: 'connect',
              from: { node: 'gain1', port: 'out' },
              to: { node: 'box1', port: 'in' },
            },
            {
              op: 'connect',
              from: { node: 'box1', port: 'out' },
              to: { node: 'out1', port: 'left' },
              replace: true,
            },
          ])})`,
        ) as (k: any) => unknown,
      );
      const status = await waitCompiled(page, 30000);
      assert.equal(status.status, 'error');
      assert.match(status.message, /tried every way out/);
      // What the code started settles after the build; give it time to arrive.
      await page.waitForTimeout(2000);
      assert.deepEqual(reached, []);
      assert.deepEqual(local, []);
      await page.close();
    } finally {
      record.close();
      h.server.middlewares.stack.splice(h.server.middlewares.stack.indexOf(recorder), 1);
    }
  });

  it("a compile worker without the host's policy runs no codebox's code", async () => {
    const { page } = await ready();
    // The compile worker started from a blob takes the page's policies, not its own.
    const reply = await page.evaluate(async script => {
      const { default: url } = await import(script);
      const blob = new Blob([`import ${JSON.stringify(new URL(url, location.href).href)};`], {
        type: 'text/javascript',
      });
      const worker = new Worker(URL.createObjectURL(blob), { type: 'module' });
      const data = await new Promise<{ error?: { message: string; issues: unknown[] } }>(
        resolve => {
          worker.onmessage = e => {
            if (!('phase' in e.data)) resolve(e.data);
          };
          worker.postMessage({
            id: 1,
            hash: 'unguarded',
            source: 'export default 1;',
            nodes: ['box1'],
            codeboxes: [{ node: 'box1', code: '', inputs: [], outputs: [], line: 1 }],
          });
        },
      );
      worker.terminate();
      return data;
    }, '/src/sound/compile/compiler.worker.ts?worker&url');
    assert.match(reply.error?.message ?? '', /cannot keep their code off the network/);
    assert.deepEqual(reply.error?.issues, [
      {
        severity: 'error',
        code: 'codebox-isolation',
        node: 'box1',
        message: reply.error?.message,
      },
    ]);
    await page.close();
  });

  it('opens behind a start overlay: the first key press starts audio and that note sounds; the bottom is just the keyboard', async () => {
    const { page, errors } = await openKit(h, { start: false });
    await waitCompiled(page);
    assert.match(
      (await page.textContent('[data-testid=start-overlay]')) ?? '',
      /Click anywhere to start/,
    );
    await page.keyboard.down('a');
    await page.waitForSelector('[data-testid=start-overlay]', {
      state: 'detached',
      timeout: 30000,
    });
    await page.waitForFunction(() => (window as unknown as K).__kit.engine.hasNode, null, {
      timeout: 60000,
    });
    assert.ok((await outputPeak(page)) > 0.005, 'the key that started audio also plays');
    await page.keyboard.up('a');
    assert.equal(
      await page.$('[data-testid=enable-audio], [data-testid=volume], [data-phrase]'),
      null,
      'no audio buttons, volume or phrase buttons',
    );
    const printed = await page.evaluate(() =>
      [
        ...(document
          .querySelector('[data-testid=keyboard] dk-keyboard')
          ?.shadowRoot?.querySelectorAll('.k') ?? []),
      ]
        .map(e => e.textContent)
        .join(''),
    );
    assert.equal(
      [...printed].sort().join(''),
      [...'AWSEDFTGYHUJK'].sort().join(''),
      'the computer keys are printed on the keyboard',
    );
    assert.deepEqual(errors, []);
    await page.close();
    // A click on the overlay works the same.
    const second = await openKit(h, { start: false });
    await startAudio(second.page);
    assert.equal(await kit(second.page, k => k.engineState.value), 'running');
    await second.page.close();
  });

  it('a non-48 kHz device is refused with a clear message (and compiling still works)', async () => {
    const context = await h.browser.newContext();
    const page = await context.newPage();
    await page.addInitScript(() => {
      const Real = AudioContext;
      (window as unknown as { AudioContext: unknown }).AudioContext = class extends Real {
        constructor(o?: AudioContextOptions) {
          super({ ...o, sampleRate: 44100 });
        }
      };
    });
    await page.goto(`${h.url}?noStart`);
    await page.waitForFunction(() => (window as unknown as K).__kit, null, { timeout: 60000 });
    await waitCompiled(page);
    await page.click('[data-testid=start-overlay]');
    await page.waitForFunction(() => (window as unknown as K).__kit.engineState.value === 'error');
    assert.match(await kit(page, k => k.engineMessage.value), /48 kHz/);
    assert.match(
      (await page.textContent('[data-testid=start-error]')) ?? '',
      /48 kHz/,
      'the overlay explains it',
    );
    assert.equal(await kit(page, k => k.compile.value.is), 'ok');
    await page.close();
  });

  it("without a host's audio, an effect hears the computer's audio input once it is picked, and den-kit asks the browser for MIDI", async () => {
    type Asked = { audio: Array<{ constraints: unknown; stream: MediaStream }>; midi: number };
    const asked = (page: Page): Promise<{ audio: unknown[]; live: number; midi: number }> =>
      page.evaluate(() => {
        const a = (window as unknown as { __asked: Asked }).__asked;
        return {
          audio: a.audio.map(o => o.constraints),
          live: a.audio.filter(o => o.stream.getTracks().some(t => t.readyState === 'live')).length,
          midi: a.midi,
        };
      });
    // The computer's input is a 1 kHz tone here; the browser refuses MIDI.
    const { page, errors } = await openKit(h, {
      initScript: `
        window.__asked = { audio: [], midi: 0 };
        navigator.mediaDevices.getUserMedia = async constraints => {
          const context = new AudioContext();
          await context.resume();
          const out = context.createMediaStreamDestination();
          const tone = new OscillatorNode(context, { frequency: 1000 });
          tone.connect(new GainNode(context, { gain: 0.2 })).connect(out);
          tone.start();
          window.__asked.audio.push({ constraints, stream: out.stream });
          return out.stream;
        };
        navigator.requestMIDIAccess = () => {
          window.__asked.midi++;
          return Promise.reject(new Error('refused'));
        };`,
    });
    await waitCompiled(page);
    await page.waitForFunction(() => (window as unknown as K).__kit.midiState.value === 'denied');
    assert.equal(await kit(page, k => k.input.value), 'chords');
    const loaded = () =>
      page.waitForFunction(
        () => {
          const k = (window as unknown as K).__kit;
          return k.engine.currentHash === k.generated.value.hash;
        },
        null,
        { timeout: 60000 },
      );
    await kit(page, k => k.loadStarter('chorus'));
    await settle(page);
    await loaded();
    let peak = 0;
    for (let i = 0; i < 20 && peak <= 0.005; i++) peak = await outputPeak(page);
    assert.ok(peak > 0.005, 'the test material sounds through the effect');
    assert.ok((await outputLoudest(page)).hz < 800, 'the test material is lower than the tone');
    assert.deepEqual(await asked(page), { audio: [], live: 0, midi: 1 });
    await page.click('[data-testid=view-ui]');
    assert.equal(
      await page.locator('[data-testid=test-signal] option[value=input]').textContent(),
      'Audio input (mic / line)',
    );
    await page.selectOption('[data-testid=test-signal]', 'input');
    await page.waitForFunction(
      () => (window as unknown as { __asked: Asked }).__asked.audio.length === 1,
    );
    assert.deepEqual(await asked(page), {
      audio: [
        { audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false } },
      ],
      live: 1,
      midi: 1,
    });
    await page.waitForFunction(() => {
      const a: AnalyserNode = (window as unknown as K).__kit.engine.outAnalyser;
      const bins = new Float32Array(a.frequencyBinCount);
      a.getFloatFrequencyData(bins);
      let best = 0;
      for (let i = 1; i < bins.length; i++) if (bins[i]! > bins[best]!) best = i;
      return Math.abs((best * a.context.sampleRate) / a.fftSize - 1000) < 60;
    });
    // The input stays open from one patch to the next: den-kit does not ask for it again.
    await kit(page, k =>
      k.commit([
        {
          op: 'connect',
          from: { node: 'in1', port: 'left' },
          to: { node: 'out1', port: 'left' },
          replace: true,
        },
      ]),
    );
    await loaded();
    await kit(page, k => k.engine.settled());
    assert.deepEqual(await asked(page).then(a => [a.audio.length, a.live]), [1, 1]);
    // Picking something else lets go of the input.
    await page.selectOption('[data-testid=test-signal]', 'off');
    assert.equal((await asked(page)).live, 0);
    assert.deepEqual(errors, []);
    await page.close();
  });

  // Fake MIDI keyboards for the tests below: each can play, send a controller and be unplugged.
  const fakeMidi = `
    const access = { inputs: new Map(), outputs: new Map(), onstatechange: null };
    const keyboard = id => {
      const input = { id, type: 'input', name: id, state: 'connected', onmidimessage: null };
      access.inputs.set(id, input);
      return input;
    };
    const inputs = { kb1: keyboard('kb1'), kb2: keyboard('kb2') };
    window.__midi = {
      send: (id, bytes) => inputs[id].onmidimessage?.({ data: new Uint8Array(bytes) }),
      unplug: id => {
        inputs[id].state = 'disconnected';
        access.inputs.delete(id);
        access.onstatechange?.({ port: inputs[id] });
      },
    };
    navigator.requestMIDIAccess = async () => access;`;
  type Midi = { __midi: { send(id: string, bytes: number[]): void; unplug(id: string): void } };
  const midi = (page: Page, id: string, bytes: number[]) =>
    page.evaluate(([id, bytes]) => (window as unknown as Midi).__midi.send(id, bytes), [
      id,
      bytes,
    ] as const);
  const unplug = (page: Page, id: string) =>
    page.evaluate(id => (window as unknown as Midi).__midi.unplug(id), id);
  async function midiReady() {
    const { page, errors } = await openKit(h, { initScript: fakeMidi });
    await waitCompiled(page);
    await page.waitForFunction(() => (window as unknown as K).__kit.midiState.value === 'on');
    await kit(page, k => k.loadStarter('pad'));
    await settle(page);
    await page.waitForFunction(
      () => {
        const k = (window as unknown as K).__kit;
        return k.engine.currentHash === k.generated.value.hash;
      },
      null,
      { timeout: 60000 },
    );
    return { page, errors };
  }
  /** Wait until the output has been quiet, or give up after `ms`. */
  async function quietWithin(page: Page, ms: number) {
    const end = Date.now() + ms;
    let peak = await outputPeak(page);
    while (peak >= 0.002 && Date.now() < end) peak = await outputPeak(page);
    return peak < 0.002;
  }
  const held = (page: Page): Promise<number[]> => kit(page, k => k.heldNotes.value);

  it('a MIDI keyboard that goes away lets go of the notes it held, and only those', async () => {
    const { page, errors } = await midiReady();
    await midi(page, 'kb1', [0x90, 64, 100]);
    await midi(page, 'kb2', [0x91, 67, 100]);
    await kit(page, k => k.noteOn(60, 100)); // the on-screen keyboard
    assert.deepEqual((await held(page)).sort(), [60, 64, 67]);
    await unplug(page, 'kb1');
    assert.deepEqual((await held(page)).sort(), [60, 67]);
    await unplug(page, 'kb2');
    assert.deepEqual(await held(page), [60]);
    await kit(page, k => k.noteOff(60));
    assert.ok(await quietWithin(page, 6000), 'quiet once every note is let go');
    assert.deepEqual(errors, []);
    await page.close();
  });

  it('All Notes Off lets go of every held note and leaves the release; All Sound Off stops everything like ⌘.', async () => {
    const { page, errors } = await midiReady();
    await midi(page, 'kb1', [0x90, 64, 100]);
    await midi(page, 'kb2', [0x90, 67, 100]);
    await page.waitForTimeout(300);
    await midi(page, 'kb2', [0xb0, 123, 0]);
    assert.deepEqual(await held(page), []);
    assert.ok((await outputPeak(page, 100)) > 0.002, 'the release still sounds');
    assert.ok(await quietWithin(page, 6000), 'quiet once the release ends');
    // The first keyboard's note-off after All Notes Off changes nothing.
    await midi(page, 'kb1', [0x80, 64, 0]);
    await midi(page, 'kb1', [0x90, 64, 100]);
    await page.waitForTimeout(300);
    await midi(page, 'kb1', [0xb0, 120, 0]);
    assert.deepEqual(await held(page), []);
    assert.ok(await quietWithin(page, 400), 'All Sound Off cuts the release too');
    assert.deepEqual(errors, []);
    await page.close();
  });

  it('a held sustain pedal does not keep notes sounding after the keyboard goes away or sends All Notes Off', async () => {
    const { page, errors } = await midiReady();
    await midi(page, 'kb1', [0xb0, 64, 127]);
    await midi(page, 'kb1', [0x90, 64, 100]);
    await midi(page, 'kb1', [0xb0, 123, 0]);
    assert.deepEqual(await held(page), []);
    assert.ok(await quietWithin(page, 6000), 'quiet after All Notes Off with the pedal down');
    await midi(page, 'kb1', [0x90, 67, 100]);
    await unplug(page, 'kb1');
    assert.deepEqual(await held(page), []);
    assert.ok(
      await quietWithin(page, 6000),
      'quiet after the keyboard went away with the pedal down',
    );
    assert.deepEqual(errors, []);
    await page.close();
  });

  it('a closed audio device is named on the overlay, and a click there brings the sound back', async () => {
    const { page, errors } = await ready();
    // The device goes away under the engine: den-kit did not close it.
    await kit(page, k => k.engine.ctx.close());
    await page.waitForFunction(() => (window as unknown as K).__kit.engineState.value === 'error');
    assert.equal(await page.textContent('[data-testid=start-error]'), 'Audio device closed.');
    assert.match(
      (await page.textContent('[data-testid=start-overlay]')) ?? '',
      /Click anywhere to try again\./,
    );
    await startAudio(page);
    await kit(page, k => k.engine.noteOn(48, 100));
    let peak = 0;
    for (let i = 0; i < 20 && peak <= 0.005; i++) peak = await outputPeak(page);
    assert.ok(peak > 0.005, 'the patch sounds again');
    assert.deepEqual(errors, []);
    await page.close();
  });

  it('autosave restores after reload; a corrupted autosave falls back with a warning', async () => {
    const { page } = await openKit(h);
    await waitCompiled(page);
    await kit(page, k => {
      k.commit([
        { op: 'setName', name: 'Persist me' },
        { op: 'setValue', node: 'filter1', port: 'resonance', value: 2.5 },
      ]);
      k.saveNow();
    });
    // The host keeps the record (here: the page's own storage), written through after each change.
    const written = await savedRecord(page, 'den-kit:editor:work', 'Persist me');
    await page.evaluate(() => sessionStorage.setItem('kit-e2e-keep', '1'));
    await reloadKit(page);
    await page.waitForFunction(
      () => (window as unknown as K).__kit?.doc.value.name === 'Persist me',
      null,
      { timeout: 60000 },
    );
    assert.equal(await kit(page, k => k.doc.value.nodes.filter1.values.resonance), 2.5);
    await page.close();
    // A torn write: the checksum no longer matches. Inject it before the app starts.
    const context = await h.browser.newContext();
    const broken = JSON.stringify({
      ...JSON.parse(written),
      text: (JSON.parse(written).text as string).replace('Persist', 'Broken'),
    });
    await context.addInitScript(value => {
      if (!sessionStorage.getItem('seeded')) {
        sessionStorage.setItem('seeded', '1');
        localStorage.setItem('den-kit:editor:work', value);
      }
    }, broken);
    const second = await context.newPage();
    await second.goto(h.url);
    await second.waitForFunction(
      () => (window as unknown as K).__kit?.toasts.value.length > 0,
      null,
      { timeout: 60000 },
    );
    assert.ok(
      await kit(second, k =>
        k.toasts.value.some((t: { text: string }) => /Autosave could not be read/.test(t.text)),
      ),
    );
    assert.equal(await kit(second, k => k.doc.value.name), 'Bass');
    // The broken record is kept next to the record, written through to the host.
    const brokenKeys = () => kit(second, k => k.host.storage.keys('den-kit:editor:work:broken:'));
    for (const start = Date.now(); !(await brokenKeys()).length; await second.waitForTimeout(100))
      assert.ok(Date.now() - start < 10000, 'the broken record is kept');
    await context.close();
  });

  it('a name typed but not entered yet is kept when the page goes away', async () => {
    const { page } = await openKit(h);
    await waitCompiled(page);
    await page.click('[data-testid=patch-name]');
    await page.keyboard.press('ControlOrMeta+a');
    await page.keyboard.type('My first synth');
    assert.equal(await kit(page, k => k.doc.value.name), 'Bass', 'not entered yet');
    await page.evaluate(() => sessionStorage.setItem('kit-e2e-keep', '1'));
    await reloadKit(page);
    await page.waitForFunction(() => (window as unknown as K).__kit !== undefined, null, {
      timeout: 60000,
    });
    assert.equal(await kit(page, k => k.doc.value.name), 'My first synth');
    assert.equal(await page.inputValue('[data-testid=patch-name]'), 'My first synth');
    await page.close();
  });

  it('leaving the page closes the audio while the page is still whole; a page kept in the back/forward cache keeps playing', async () => {
    const { page, errors } = await ready();
    await page.evaluate(() =>
      dispatchEvent(new PageTransitionEvent('pagehide', { persisted: true })),
    );
    assert.equal(await kit(page, k => k.engine.ctx?.state), 'running');
    // Closed by the time pagehide returns, before the browser tears the page down.
    assert.equal(
      await kit(page, k => {
        const ctx = k.engine.ctx;
        dispatchEvent(new PageTransitionEvent('pagehide', { persisted: false }));
        return ctx.state;
      }),
      'closed',
    );
    await page.waitForFunction(() => (window as unknown as K).__kit.engineState.value === 'off');
    assert.deepEqual(errors, []);
    await page.close();
  });
});
