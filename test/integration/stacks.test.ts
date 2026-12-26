// Copies (×N) sound like the same modules built by hand: n copies summed ×1/√n
// into a single input, a harmonic spread, the copy number inside a part used ×n,
// Splay's left and right, random modules that differ per copy, and copies
// inside a voice. Rendered offline; audio is CANDIDATE, never golden.
import { beforeAll, describe, expect, it } from 'vite-plus/test';
import { renderOffline } from '@unworklet/offline';
import { faceIntents } from '../../src/screen/faces.ts';
import { catalog } from '../../src/sound/blocks/index.ts';
import { PARAM_GLIDE_SECONDS } from '../../src/sound/audio-engine.ts';
import { currentValues, generate } from '../../src/sound/codegen.ts';
import { applyIntents, type Intent } from '../../src/work/ops.ts';
import { flatten } from '../../src/work/parts.ts';
import { parseDocument, serializeDocument } from '../../src/work/persistence.ts';
import { PHRASES, phraseEvents } from '../../src/sound/phrases.ts';
import { emptyDocument, type PatchDocument } from '../../src/work/schema.ts';
import { validate } from '../../src/work/validate.ts';
import { evaluate } from '../../src/sound/compile/evaluate.ts';
import { loadRegistry } from '../helpers/registry.ts';

let registry: Record<string, unknown>;
beforeAll(async () => {
  registry = await loadRegistry();
});

const apply = (doc: PatchDocument, ...intents: Intent[]) => applyIntents(doc, intents, catalog).doc;
const QUANTA = 400;
async function render(doc: PatchDocument) {
  const g = generate(doc, catalog);
  expect(g.issues.filter(i => i.severity === 'error')).toEqual([]);
  expect(g.source).not.toBe('');
  const { processor } = evaluate(g.source, registry);
  const r = await renderOffline(processor, {
    sampleRate: 48000,
    duration: (QUANTA * 128) / 48000,
    events: phraseEvents(PHRASES.bass, QUANTA),
    params: Object.fromEntries(Object.entries(g.values).map(([k, v]) => [k, [v]])),
  });
  expect(r.diagnostics.scrubbedSamples).toBe(0);
  return r.outputs.main! as Float32Array[];
}
function difference(a: Float32Array, b: Float32Array) {
  let max = 0;
  for (let i = 0; i < a.length; i++) max = Math.max(max, Math.abs(a[i]! - b[i]!));
  return max;
}
const peak = (a: Float32Array) => {
  let max = 0;
  for (const v of a) max = Math.max(max, Math.abs(v));
  return max;
};
const rms = (a: Float32Array) => Math.sqrt(a.reduce((s, v) => s + v * v, 0) / a.length);
function correlation(a: Float32Array, b: Float32Array) {
  let ab = 0,
    aa = 0,
    bb = 0;
  for (let i = 0; i < a.length; i++) {
    ab += a[i]! * b[i]!;
    aa += a[i]! ** 2;
    bb += b[i]! ** 2;
  }
  return ab / Math.sqrt(aa * bb);
}

/** `sources` (ids already in the patch, all with an `out`-like output port) summed and scaled by 1/√n into Out, by hand. */
function sumByHand(
  doc: PatchDocument,
  sources: Array<{ node: string; port: string }>,
): PatchDocument {
  const intents: Intent[] = [];
  let last = sources[0]!;
  sources.slice(1).forEach((s, i) => {
    intents.push(
      { op: 'addNode', node: { id: `add${i + 1}`, type: 'kit.add' } },
      { op: 'connect', from: last, to: { node: `add${i + 1}`, port: 'a' } },
      { op: 'connect', from: s, to: { node: `add${i + 1}`, port: 'b' } },
    );
    last = { node: `add${i + 1}`, port: 'out' };
  });
  intents.push(
    {
      op: 'addNode',
      node: { id: 'gain1', type: 'kit.gain', values: { gain: 1 / Math.sqrt(sources.length) } },
    },
    { op: 'connect', from: last, to: { node: 'gain1', port: 'in' } },
    { op: 'connect', from: { node: 'gain1', port: 'out' }, to: { node: 'out1', port: 'left' } },
  );
  return apply(doc, ...intents);
}

describe('copies sound like the same modules built by hand', () => {
  it('noise → band-pass ×3 into Out is three of them summed ×1/√3 (each noise with the seed its copy gets)', async () => {
    const stacked = apply(
      emptyDocument('rain'),
      { op: 'addNode', node: { id: 'noise1', type: 'den.seededNoise', count: 3 } },
      {
        op: 'addNode',
        node: {
          id: 'svf1',
          type: 'den.stateVariableFilter',
          count: 3,
          values: { cutoffHz: 1200, q: 6 },
        },
      },
      { op: 'addNode', node: { id: 'out1', type: 'kit.out' } },
      { op: 'connect', from: { node: 'noise1', port: 'out' }, to: { node: 'svf1', port: 'input' } },
      {
        op: 'connect',
        from: { node: 'svf1', port: 'bandpass' },
        to: { node: 'out1', port: 'left' },
      },
    );
    const seeds = [0, 1, 2].map(
      k => flatten(stacked, catalog).doc.nodes[`noise1_${k}`]!.config.seed as number,
    );
    let byHand = apply(emptyDocument('rain'), {
      op: 'addNode',
      node: { id: 'out1', type: 'kit.out' },
    });
    for (const k of [0, 1, 2])
      byHand = apply(
        byHand,
        {
          op: 'addNode',
          node: { id: `noise${k + 1}`, type: 'den.seededNoise', config: { seed: seeds[k]! } },
        },
        {
          op: 'addNode',
          node: {
            id: `svf${k + 1}`,
            type: 'den.stateVariableFilter',
            values: { cutoffHz: 1200, q: 6 },
          },
        },
        {
          op: 'connect',
          from: { node: `noise${k + 1}`, port: 'out' },
          to: { node: `svf${k + 1}`, port: 'input' },
        },
      );
    byHand = sumByHand(
      byHand,
      [1, 2, 3].map(k => ({ node: `svf${k}`, port: 'bandpass' })),
    );
    const a = await render(stacked),
      b = await render(byHand);
    expect(peak(a[0]!)).toBeGreaterThan(0.01);
    expect(difference(a[0]!, b[0]!)).toBe(0);
  });
  it('a harmonic spread plays multiples of the knob, a part parameter, its face or an incoming cable', async () => {
    const stacked = apply(
      emptyDocument('organ'),
      {
        op: 'addNode',
        node: {
          id: 'osc1',
          type: 'den.oscillator',
          count: 3,
          config: { waveform: 'sine' },
          values: { frequency: 220 },
          spread: { frequency: { kind: 'harmonic' } },
        },
      },
      { op: 'addNode', node: { id: 'out1', type: 'kit.out' } },
      { op: 'connect', from: { node: 'osc1', port: 'out' }, to: { node: 'out1', port: 'left' } },
    );
    const byHand = sumByHand(
      apply(
        emptyDocument('organ'),
        { op: 'addNode', node: { id: 'out1', type: 'kit.out' } },
        ...[1, 2, 3].map((h): Intent => ({
          op: 'addNode',
          node: {
            id: `osc${h}`,
            type: 'den.oscillator',
            config: { waveform: 'sine' },
            values: { frequency: 220 * h },
          },
        })),
      ),
      [1, 2, 3].map(h => ({ node: `osc${h}`, port: 'out' })),
    );
    const a = await render(stacked),
      b = await render(byHand);
    expect(peak(a[0]!)).toBeGreaterThan(0.1);
    expect(difference(a[0]!, b[0]!)).toBe(0);

    const part = apply(stacked, { op: 'makePart', ids: ['osc1'], name: 'Organ', node: 'organ1' });
    const face = apply(part, ...faceIntents(part, catalog, 'organ1').intents);
    const wired = apply(
      part,
      { op: 'setValue', node: 'organ1', port: 'frequency', value: 110 },
      { op: 'addNode', node: { id: 'pitch1', type: 'kit.value', values: { value: 220 } } },
      {
        op: 'connect',
        from: { node: 'pitch1', port: 'out' },
        to: { node: 'organ1', port: 'frequency' },
      },
    );
    for (const [name, doc] of Object.entries({ part, face, wired }))
      expect(difference((await render(doc))[0]!, b[0]!), name).toBe(0);
  });
  const bank = (
    value: number,
    config: { min: number; max: number; scale?: 'log'; integer?: boolean },
  ) =>
    apply(
      emptyDocument('levels'),
      {
        op: 'addNode',
        node: {
          id: 'level1',
          type: 'kit.value',
          config,
          count: 2,
          values: { value },
          spread: { value: { kind: 'harmonic' } },
        },
      },
      { op: 'addNode', node: { id: 'out1', type: 'kit.out' } },
      { op: 'connect', from: { node: 'level1', port: 'out' }, to: { node: 'out1', port: 'left' } },
      { op: 'makePart', ids: ['level1'], name: 'Bank' },
    );
  const drive = (doc: PatchDocument, value: number) =>
    apply(
      doc,
      { op: 'addNode', node: { id: 'v1', type: 'kit.value', values: { value } } },
      { op: 'connect', from: { node: 'v1', port: 'out' }, to: { node: 'bank1', port: 'value' } },
    );
  const draw = (value: number, node = 'level1'): Intent => ({
    op: 'setSpread',
    node,
    port: 'value',
    spread: { kind: 'each', values: [value, value] },
  });
  const checkGlide = async (a: PatchDocument, b: PatchDocument, first: number, last = first) => {
    const rate = 48000,
      frames = 4096;
    for (const [from, to] of [
      [a, b],
      [b, a],
    ] as const) {
      const g = generate(from, catalog);
      expect(generate(to, catalog).hash).toBe(g.hash);
      const target = currentValues(to, catalog, g);
      const params = Object.fromEntries(
        Object.entries(g.values).map(([key, start]) => {
          const end = target[key]!;
          const curve = Array.from(
            { length: frames },
            (_, i) => end + (start - end) * Math.exp(-i / ((rate * PARAM_GLIDE_SECONDS) / 3)),
          );
          return [key, curve];
        }),
      );
      const { processor } = evaluate(g.source, registry);
      const result = await renderOffline(processor, {
        sampleRate: rate,
        duration: frames / rate,
        params,
      });
      const left = result.outputs.main![0]!;
      expect(left[0]).toBeCloseTo(from === a ? first : last, 5);
      expect(left.at(-1)).toBeCloseTo(from === a ? last : first, 5);
      expect(Math.min(...left)).toBeCloseTo(Math.min(first, last), 5);
      expect(Math.max(...left)).toBeCloseTo(Math.max(first, last), 5);
      expect(result.events.some(e => e.name === 'kitHealth')).toBe(false);
    }
  };
  it('keeps a log spread steady through the glide from Harmonic to Draw and back', async () => {
    const harmonic = drive(bank(0, { min: 0, max: 1, scale: 'log' }), 0.4);
    // Both endpoints sum to (0.4 + 0.8) / √2.
    await checkGlide(harmonic, apply(harmonic, draw(0.2)), 1.2 / Math.sqrt(2));
    const positive = drive(bank(0.01, { min: 0, max: 1, scale: 'log' }), 0.4);
    const drawn = apply(positive, {
      op: 'setSpread',
      node: 'level1',
      port: 'value',
      spread: { kind: 'each', values: [0.01, 0.02] },
    });
    await checkGlide(positive, drawn, 1.2 / Math.sqrt(2));
  });
  const range = (amount: number): Intent => ({
    op: 'setSpread',
    node: 'bank1',
    port: 'value',
    spread: { kind: 'range', amount },
  });
  it('fades a log drawing to and from zero without a transient on a quiet cable', async () => {
    for (const [base, high, input] of [
      [0.01, 100, 0],
      [0.3, 1e6, 3e-8],
      [1e-6, 1e6, 0],
    ] as const) {
      const doc = apply(drive(bank(base, { min: 0, max: high, scale: 'log' }), input), draw(high));
      await checkGlide(
        doc,
        apply(doc, draw(0)),
        ((input * high) / base) * Math.SQRT2,
        (input - base) * Math.SQRT2,
      );
    }
  });
  const attenuate = (doc: PatchDocument, gain = 1e-37, id = 'gain1') => {
    const output = Object.values(doc.edges).find(e => e.to.node === 'out1')!;
    return apply(
      doc,
      { op: 'disconnect', id: output.id },
      { op: 'addNode', node: { id, type: 'kit.gain', values: { gain } } },
      { op: 'connect', from: output.from, to: { node: id, port: 'in' } },
      { op: 'connect', from: { node: id, port: 'out' }, to: output.to },
    );
  };
  it('rounds log drawings at the same half integers as a direct cable', async () => {
    const patch = apply(bank(2, { min: 1, max: 16, scale: 'log', integer: true }), draw(1));
    const face = apply(patch, ...faceIntents(patch, catalog, 'bank1').intents);
    const source = Object.values(face.edges).find(e => e.to.node === 'bank1')!.from;
    for (const value of [3, 9, 13]) {
      const wired = drive(patch, value);
      const direct = apply(wired, { op: 'unpackPart', node: 'bank1' });
      const turned = apply(face, { op: 'setValue', node: source.node, port: 'value', value });
      const expected = (await render(direct))[0]!;
      expect(expected[0]).toBeCloseTo(Math.round(value / 2) * Math.SQRT2, 5);
      for (const doc of [wired, turned])
        expect(difference((await render(doc))[0]!, expected)).toBe(0);
    }
  });
  it('normalizes each nested sum without overflowing the intermediate total', async () => {
    const outer = attenuate(
      apply(drive(bank(1e-35, { min: 0, max: 2000, scale: 'log' }), 0.9), draw(1300), {
        op: 'setCount',
        node: 'bank1',
        count: 2,
      }),
    );
    const doc = attenuate(outer, 0.01, 'gain2');
    // Each leaf reaches ±1.3e38. The second unscaled sum would reach ±3.68e38.
    const input = (value: number) =>
      apply(doc, { op: 'setValue', node: 'v1', port: 'value', value });
    await checkGlide(doc, input(1), 0.234, 0.26);
    await checkGlide(input(-0.9), input(-1), -0.234, -0.26);
  });
  it('preserves small inputs and keeps the largest copies finite at a subnormal reference', async () => {
    const base = 1e-44;
    const patch = bank(base, { min: 0, max: 1e6, scale: 'log' });
    const quiet = apply(drive(patch, 1e-12), draw(1e-35));
    await checkGlide(
      quiet,
      apply(quiet, draw(0)),
      (Math.SQRT2 * 1e-12 * 1e-35) / Math.fround(base),
      0,
    );
    // Only the final normalized sum is limited to the finite f32 range.
    const large = attenuate(apply(drive(patch, 1), draw(1e6)));
    expect(peak((await render(large))[0]!)).toBeCloseTo(
      3.4028234663852886e38 * Math.fround(1e-37),
      5,
    );
  });
  it('passes either sign through a unity log drawing even for a large intermediate signal', async () => {
    const patch = attenuate(
      apply(bank(1e6, { min: 0, max: 1e6, scale: 'log' }), draw(1e6), {
        op: 'addNode',
        node: { id: 'v1', type: 'kit.value' },
      }),
    );
    for (const factors of [
      [1e6, 1e6, 100],
      [1e6, 1e6, 1e6, 1e6, 1e6, 1e6, 10],
    ]) {
      const ops: Intent[] = [];
      let source = 'v1';
      for (const [k, b] of factors.entries()) {
        const id = `mul${k + 1}`;
        ops.push(
          { op: 'addNode', node: { id, type: 'kit.mul', values: { b } } },
          { op: 'connect', from: { node: source, port: 'out' }, to: { node: id, port: 'a' } },
        );
        source = id;
      }
      const part = apply(patch, ...ops, {
        op: 'connect',
        from: { node: source, port: 'out' },
        to: { node: 'bank1', port: 'value' },
      });
      const direct = apply(part, { op: 'unpackPart', node: 'bank1' });
      for (const value of [0.19, -0.19]) {
        const input: Intent = { op: 'setValue', node: 'v1', port: 'value', value };
        const expected = (await render(apply(direct, input)))[0]!;
        expect(expected[0]).not.toBe(0);
        expect(difference((await render(apply(part, input)))[0]!, expected)).toBe(0);
      }
    }
  });
  it('keeps a different input bounded as an outer Range moves a log drawing through zero', async () => {
    const wired = apply(
      drive(bank(0.5, { min: 0, max: 2, scale: 'log' }), 1),
      draw(0.5),
      { op: 'updatePart', part: 'bank', ranges: { value: { min: 0, max: 2, scale: 'linear' } } },
      { op: 'setCount', node: 'bank1', count: 2 },
      range(0),
    );
    await checkGlide(wired, apply(wired, range(1)), 2, 0.5 + 2 / 3);
  });
  it('uses the additive reference at zero while a log Range still multiplies each cable lane', async () => {
    const lane = (x: number): Intent => ({
      op: 'setSpread',
      node: 'v1',
      port: 'value',
      spread: { kind: 'each', values: [0, x] },
    });
    const wired = apply(
      drive(bank(0, { min: 0, max: 2, scale: 'log' }), 0),
      draw(0.25),
      { op: 'setCount', node: 'bank1', count: 2 },
      range(1),
      { op: 'setCount', node: 'v1', count: 2 },
      lane(0.2),
    );
    // The low copy adds 0.25. The high copy doubles its input and draws 0.25 relative to 1.
    await checkGlide(wired, apply(wired, lane(0.8)), 0.35, 0.65);
    const silent = apply(wired, lane(0), range(10));
    await checkGlide(silent, apply(silent, range(0)), 0.25, 0.5);
  });
  it('keeps silence and small signals distinct at a large log drawing', async () => {
    const patch = apply(
      bank(0.3, { min: 0, max: 1e6, scale: 'log' }),
      draw(1e6),
      { op: 'setCount', node: 'bank1', count: 2 },
      range(0.3),
    );
    expect(peak((await render(drive(patch, 0)))[0]!)).toBe(0);
    expect(peak((await render(drive(patch, 3e-8)))[0]!)).toBeCloseTo(0.2, 5);
  });
  it('tracks the moving reference throughout an outer Range edit, even across a limit', async () => {
    for (const max of [30, 1]) {
      const log = apply(
        drive(bank(0.02, { min: 0.00001, max, scale: 'log' }), 0.02),
        draw(0.2),
        { op: 'setCount', node: 'bank1', count: 2 },
        range(0),
      );
      await checkGlide(log, apply(log, range(10)), 0.4);
    }
    const linear = apply(
      drive(bank(32768.1, { min: 0, max: 40000 }), 32768.1),
      draw(0),
      { op: 'setCount', node: 'bank1', count: 2 },
      range(0),
    );
    await checkGlide(linear, apply(linear, range(39000)), 0);
  });
  it('draws an exact zero and crosses both signed limits inside nested parts', async () => {
    for (const [value, drawn] of [
      [32768.1, 0],
      [-1e6, 1e6],
      [1e6, -1e6],
    ] as const) {
      const plain = apply(
        bank(value, { min: -1e6, max: 1e6 }),
        { op: 'setCount', node: 'level1', count: 1 },
        { op: 'makePart', ids: ['level1'], name: 'Inner' },
        { op: 'setCount', node: 'inner1', count: 2 },
        draw(drawn, 'inner1'),
      );
      const face = apply(plain, ...faceIntents(plain, catalog, 'bank1').intents);
      const reference = (await render(plain))[0]!;
      expect(peak(reference)).toBe(Math.fround(Math.abs(drawn) * Math.sqrt(2)));
      for (const patch of [face, drive(plain, value)])
        expect(difference((await render(patch))[0]!, reference)).toBe(0);
    }
  });
  it('rounds the outer copy before applying the inner harmonic to an integer', async () => {
    for (const [value, amount, expected] of [
      [2, 0.5, 7.5],
      [0, 0.4, 0],
    ] as const) {
      const plain = apply(
        bank(value, { min: 0, max: 10, integer: true }),
        { op: 'setCount', node: 'bank1', count: 2 },
        { op: 'setSpread', node: 'bank1', port: 'value', spread: { kind: 'range', amount } },
      );
      const face = apply(plain, ...faceIntents(plain, catalog, 'bank1').intents);
      for (const patch of [plain, face, drive(plain, value)])
        expect(peak((await render(patch))[0]!)).toBeCloseTo(expected, 5);
    }
  });
  it('drawn copies follow a part knob down to tiny log values and stop at its limits', async () => {
    // The third copy receives 4 (the maximum) as the base for its drawing.
    const linear = apply(
      bank(2, { min: 0, max: 4 }),
      draw(0),
      { op: 'setCount', node: 'bank1', count: 3 },
      { op: 'setSpread', node: 'bank1', port: 'value', spread: { kind: 'harmonic' } },
    );
    const face = apply(linear, ...faceIntents(linear, catalog, 'bank1').intents);
    expect(peak((await render(face))[0]!)).toBe(0);
    // At −8 octaves, the drawing multiplies the incoming signal by 1,280,000.
    const log = apply(
      drive(bank(0.001, { min: 0, max: 30, scale: 'log' }), 0.002),
      draw(5),
      { op: 'setCount', node: 'bank1', count: 2 },
      { op: 'setSpread', node: 'bank1', port: 'value', spread: { kind: 'range', amount: 8 } },
    );
    const before = generate(
      apply(log, {
        op: 'setSpread',
        node: 'bank1',
        port: 'value',
        spread: { kind: 'range', amount: 7 },
      }),
      catalog,
    );
    expect(generate(log, catalog).hash).toBe(before.hash);
    const live = currentValues(log, catalog, before);
    for (const p of before.params) {
      expect(live[p.name]).toBeGreaterThanOrEqual(p.min);
      expect(live[p.name]).toBeLessThanOrEqual(p.max);
    }
    // Twice the knob value plays twice the drawing, across four copies summed at ×1/√4.
    expect(peak((await render(log))[0]!)).toBeCloseTo(20, 4);
    // A single use can also start close to zero.
    const single = apply(
      log,
      { op: 'setCount', node: 'bank1', count: 1 },
      { op: 'setValue', node: 'bank1', port: 'value', value: 0.000001 },
      { op: 'setValue', node: 'v1', port: 'value', value: 0.000001 },
    );
    expect(peak((await render(single))[0]!)).toBeCloseTo(5 * Math.sqrt(2), 4);
  });
  it('saved cable ids neither name the spread nodes nor collide with another copy', async () => {
    const doc = apply(
      emptyDocument('pair'),
      {
        op: 'addNode',
        node: { id: 'mul1', type: 'kit.mul', count: 2, spread: { b: { kind: 'harmonic' } } },
      },
      { op: 'addNode', node: { id: 'out1', type: 'kit.out' } },
      { op: 'connect', from: { node: 'mul1', port: 'out' }, to: { node: 'out1', port: 'left' } },
      { op: 'makePart', ids: ['mul1'], name: 'Bank' },
      { op: 'setCount', node: 'bank1', count: 2 },
      { op: 'addNode', node: { id: 'bank2', type: 'kit.part', part: 'bank' } },
      { op: 'connect', from: { node: 'bank2', port: 'out' }, to: { node: 'out1', port: 'right' } },
      { op: 'addNode', node: { id: 'v1', type: 'kit.value', values: { value: 0.1 } } },
      { op: 'connect', from: { node: 'v1', port: 'out' }, to: { node: 'bank1', port: 'b' } },
      { op: 'connect', from: { node: 'v1', port: 'out' }, to: { node: 'bank2', port: 'b' } },
    );
    const reference = await render(doc);
    for (const [bank1, bank2] of [
      ['pitch-1', '1'],
      ['pitch', 'pitch_0'],
    ] as const) {
      const saved = JSON.parse(serializeDocument(doc)) as PatchDocument;
      saved.edges = Object.fromEntries(
        Object.values(saved.edges).map(e => {
          const id = e.to.node === 'bank1' ? bank1 : e.to.node === 'bank2' ? bank2 : e.id;
          return [id, { ...e, id }];
        }),
      );
      const read = parseDocument(saved, catalog);
      if (!read.ok) throw new Error(read.error);
      const played = await render(read.doc);
      for (const ch of [0, 1]) expect(difference(played[ch]!, reference[ch]!)).toBe(0);
    }
  });
  it('the copy number inside a part used ×3 gives each copy its own pitch', async () => {
    const parted = applyIntents(
      apply(
        emptyDocument('partials'),
        { op: 'addNode', node: { id: 'copy1', type: 'kit.copy' } },
        {
          op: 'addNode',
          node: { id: 'scale1', type: 'kit.scale', values: { scale: 110, offset: 220 } },
        },
        {
          op: 'addNode',
          node: { id: 'osc1', type: 'den.oscillator', config: { waveform: 'sine' } },
        },
        { op: 'addNode', node: { id: 'out1', type: 'kit.out' } },
        {
          op: 'connect',
          from: { node: 'copy1', port: 'index' },
          to: { node: 'scale1', port: 'in' },
        },
        {
          op: 'connect',
          from: { node: 'scale1', port: 'out' },
          to: { node: 'osc1', port: 'frequency' },
        },
        { op: 'connect', from: { node: 'osc1', port: 'out' }, to: { node: 'out1', port: 'left' } },
      ),
      [{ op: 'makePart', ids: ['copy1', 'scale1', 'osc1'], name: 'Partial' }],
      catalog,
    );
    const stacked = apply(parted.doc, { op: 'setCount', node: parted.created[0]!, count: 3 });
    const byHand = sumByHand(
      apply(
        emptyDocument('partials'),
        { op: 'addNode', node: { id: 'out1', type: 'kit.out' } },
        ...[0, 1, 2].map((k): Intent => ({
          op: 'addNode',
          node: {
            id: `osc${k + 1}`,
            type: 'den.oscillator',
            config: { waveform: 'sine' },
            values: { frequency: 220 + 110 * k },
          },
        })),
      ),
      [1, 2, 3].map(k => ({ node: `osc${k}`, port: 'out' })),
    );
    const a = await render(stacked),
      b = await render(byHand);
    expect(peak(a[0]!)).toBeGreaterThan(0.1);
    expect(difference(a[0]!, b[0]!)).toBe(0);
  });
});

describe('across left and right', () => {
  it('Splay puts the first copy left and the last right (each ×1/√2 for two)', async () => {
    const doc = apply(
      emptyDocument('splay'),
      {
        op: 'addNode',
        node: {
          id: 'osc1',
          type: 'den.oscillator',
          count: 2,
          config: { waveform: 'sine' },
          values: { frequency: 300 },
          spread: { frequency: { kind: 'harmonic' } },
        },
      },
      { op: 'addNode', node: { id: 'splay1', type: 'kit.splay' } },
      { op: 'addNode', node: { id: 'out1', type: 'kit.out' } },
      { op: 'connect', from: { node: 'osc1', port: 'out' }, to: { node: 'splay1', port: 'in' } },
      { op: 'connect', from: { node: 'splay1', port: 'left' }, to: { node: 'out1', port: 'left' } },
      {
        op: 'connect',
        from: { node: 'splay1', port: 'right' },
        to: { node: 'out1', port: 'right' },
      },
    );
    const one = (frequency: number) =>
      apply(
        emptyDocument('one'),
        {
          op: 'addNode',
          node: {
            id: 'osc1',
            type: 'den.oscillator',
            config: { waveform: 'sine' },
            values: { frequency },
          },
        },
        { op: 'addNode', node: { id: 'gain1', type: 'kit.gain', values: { gain: Math.SQRT1_2 } } },
        { op: 'addNode', node: { id: 'out1', type: 'kit.out' } },
        { op: 'connect', from: { node: 'osc1', port: 'out' }, to: { node: 'gain1', port: 'in' } },
        { op: 'connect', from: { node: 'gain1', port: 'out' }, to: { node: 'out1', port: 'left' } },
      );
    const [l, r] = await render(doc);
    const [low] = await render(one(300)),
      [high] = await render(one(600));
    expect(difference(l!, low!)).toBeLessThan(1e-6);
    expect(difference(r!, high!)).toBeLessThan(1e-6);
    // width 0: every copy in the middle, both sides the same.
    const middle = await render(
      apply(doc, { op: 'setValue', node: 'splay1', port: 'width', value: 0 }),
    );
    expect(difference(middle[0]!, middle[1]!)).toBe(0);
    expect(peak(middle[0]!)).toBeGreaterThan(0.1);
  });
  it('copies of a noise each get their own seed: splayed, left and right are unrelated', async () => {
    const doc = apply(
      emptyDocument('wide'),
      { op: 'addNode', node: { id: 'noise1', type: 'den.seededNoise', count: 2 } },
      { op: 'addNode', node: { id: 'splay1', type: 'kit.splay' } },
      { op: 'addNode', node: { id: 'out1', type: 'kit.out' } },
      { op: 'connect', from: { node: 'noise1', port: 'out' }, to: { node: 'splay1', port: 'in' } },
      { op: 'connect', from: { node: 'splay1', port: 'left' }, to: { node: 'out1', port: 'left' } },
      {
        op: 'connect',
        from: { node: 'splay1', port: 'right' },
        to: { node: 'out1', port: 'right' },
      },
    );
    const [l, r] = await render(doc);
    expect(rms(l!)).toBeGreaterThan(0.1);
    expect(Math.abs(correlation(l!, r!))).toBeLessThan(0.05);
  });
});

describe('copies inside a voice (voice stacking)', () => {
  it('a seven-saw stack per voice, detuned by a spread, plays the phrase; its estimated load is reported', async () => {
    const doc = apply(
      emptyDocument('supersaw'),
      {
        op: 'addNode',
        node: { id: 'voice1', type: 'kit.voiceIn', config: { mode: 'poly', capacity: 4 } },
      },
      {
        op: 'addNode',
        node: {
          id: 'detune1',
          type: 'kit.pitchMod',
          count: 7,
          values: { semitones: 0 },
          spread: { semitones: { kind: 'range', amount: 0.25 } },
        },
      },
      {
        op: 'addNode',
        node: { id: 'osc1', type: 'den.oscillator', count: 7, config: { waveform: 'saw' } },
      },
      { op: 'addNode', node: { id: 'env1', type: 'den.envelope' } },
      { op: 'addNode', node: { id: 'vca1', type: 'kit.mul' } },
      { op: 'addNode', node: { id: 'mix1', type: 'kit.voiceMix' } },
      { op: 'addNode', node: { id: 'gain1', type: 'kit.gain', values: { gain: 0.2 } } },
      { op: 'addNode', node: { id: 'out1', type: 'kit.out' } },
      {
        op: 'connect',
        from: { node: 'voice1', port: 'pitch' },
        to: { node: 'detune1', port: 'hz' },
      },
      {
        op: 'connect',
        from: { node: 'detune1', port: 'out' },
        to: { node: 'osc1', port: 'frequency' },
      },
      { op: 'connect', from: { node: 'osc1', port: 'out' }, to: { node: 'vca1', port: 'a' } },
      { op: 'connect', from: { node: 'env1', port: 'level' }, to: { node: 'vca1', port: 'b' } },
      { op: 'connect', from: { node: 'vca1', port: 'out' }, to: { node: 'mix1', port: 'in' } },
      { op: 'connect', from: { node: 'env1', port: 'done' }, to: { node: 'mix1', port: 'done' } },
      { op: 'connect', from: { node: 'mix1', port: 'out' }, to: { node: 'gain1', port: 'in' } },
      { op: 'connect', from: { node: 'gain1', port: 'out' }, to: { node: 'out1', port: 'left' } },
    );
    const v = validate(doc, catalog);
    expect(v.analysis.scope.get('osc1')).toBe('voice');
    expect(v.cost.byNode.osc1).toBeGreaterThan(v.cost.byNode.env1!);
    const stacked = await render(doc);
    const single = await render(
      apply(
        doc,
        { op: 'setCount', node: 'osc1', count: 1 },
        { op: 'setCount', node: 'detune1', count: 1 },
      ),
    );
    expect(peak(stacked[0]!)).toBeGreaterThan(0.01);
    // Seven detuned saws are not one saw: they beat against each other.
    expect(difference(stacked[0]!, single[0]!)).toBeGreaterThan(0.01);
  });
});
