// The Step Sequencer with the real den blocks, rendered offline: its rows open
// their gates on the steps that are on, at the tempo, and Samplers on the rows
// play a beat. A pattern is values: changing it does not change the program.
import { beforeAll, describe, expect, it } from 'vite-plus/test';
import { renderOffline } from '@unworklet/offline';
import { catalog } from '../../src/sound/blocks/index.ts';
import { currentValues, generate } from '../../src/sound/codegen.ts';
import { evaluate } from '../../src/sound/compile/evaluate.ts';
import { sha256 } from '../../src/work/files.ts';
import { applyIntents, type Intent } from '../../src/work/ops.ts';
import { emptyDocument, type PatchDocument, type Value } from '../../src/work/schema.ts';
import { loadRegistry } from '../helpers/registry.ts';

let registry: Record<string, unknown>;
beforeAll(async () => {
  registry = await loadRegistry();
});

const RATE = 48000;
/** Samples in one step (a sixteenth note) at 120 bpm. */
const STEP = (RATE * 60) / 120 / 4;
const wire = (a: string, b: string): Intent => ({
  op: 'connect',
  from: { node: a.split('.')[0]!, port: a.split('.')[1]! },
  to: { node: b.split('.')[0]!, port: b.split('.')[1]! },
});
const params = (values: Record<string, number>) =>
  Object.fromEntries(Object.entries(values).map(([k, v]) => [k, [v]]));
const build = (intents: Intent[]): PatchDocument =>
  applyIntents(emptyDocument('t', 't'), intents, catalog).doc;

/** A sequencer whose rows go straight to the output, as 0 and 1: row A left, row B right. */
function gates(values: Record<string, Value>, config: Record<string, number> = {}) {
  return build([
    { op: 'addNode', node: { id: 'seq1', type: 'kit.stepSequencer', config, values } },
    { op: 'addNode', node: { id: 'left1', type: 'kit.gain' } },
    { op: 'addNode', node: { id: 'right1', type: 'kit.gain' } },
    { op: 'addNode', node: { id: 'out1', type: 'kit.out' } },
    wire('seq1.a', 'left1.in'),
    wire('seq1.b', 'right1.in'),
    wire('left1.out', 'out1.left'),
    wire('right1.out', 'out1.right'),
  ]);
}
async function render(doc: PatchDocument, seconds: number, options: object = {}) {
  const g = generate(doc, catalog);
  expect(g.issues.filter(i => i.severity === 'error')).toEqual([]);
  const { processor } = evaluate(g.source, registry);
  const result = await renderOffline(processor, {
    sampleRate: RATE,
    duration: seconds,
    params: params(g.values),
    ...options,
  });
  return result.outputs.main!;
}
/** The samples at which a gate opens. */
const opens = (gate: Float32Array) => {
  const at: number[] = [];
  for (let i = 1; i < gate.length; i++) if (gate[i]! > 0.5 && gate[i - 1]! <= 0.5) at.push(i);
  return at;
};

describe('the step sequencer opens a gate on each step that is on', () => {
  it('at the tempo, row by row, and starts over after its last step', async () => {
    const [a, b] = await render(gates({ a1: true, a5: true, b3: true }), 2.3);
    // A gate opens one sample after its step starts.
    expect(opens(a!)).toEqual([1, 4 * STEP + 1, 16 * STEP + 1]);
    expect(opens(b!)).toEqual([2 * STEP + 1, 18 * STEP + 1]);
  });

  it('keeps a gate open until the next step that is on, where it closes for one sample', async () => {
    const [a] = await render(gates({ a1: true, a2: true }), 0.3);
    expect(a![STEP - 1]).toBe(1);
    expect(a![STEP]).toBe(0);
    expect(a![STEP + 1]).toBe(1);
    expect(a![2 * STEP + 100]).toBe(1);
  });

  it('follows bpm', async () => {
    const [a] = await render(gates({ a1: true, a2: true, bpm: 60 }), 0.6);
    expect(opens(a!)).toEqual([1, 2 * STEP + 1]);
  });

  it('plays as many steps as its steps setting says', async () => {
    const [a] = await render(gates({ a1: true }, { steps: 4 }), 1.1);
    expect(opens(a!)).toEqual([1, 4 * STEP + 1, 8 * STEP + 1]);
  });

  it('with swing, starts every second step late and leaves the others in place', async () => {
    const [a] = await render(gates({ a1: true, a2: true, a3: true, swing: 0.25 }), 0.5);
    const [first, second, third] = opens(a!);
    expect(first).toBe(1);
    expect(second! - (STEP + 1)).toBeGreaterThanOrEqual(STEP / 4 - 1);
    expect(second! - (STEP + 1)).toBeLessThanOrEqual(STEP / 4 + 1);
    expect(third).toBe(2 * STEP + 1);
  });

  it('stays closed while run is off', async () => {
    const [a] = await render(gates({ a1: true, a2: true, run: false }), 0.5);
    expect(a!.every(s => s === 0)).toBe(true);
  });

  it('compiles with every row and every step', async () => {
    const [a] = await render(gates({ a32: true, h1: true }, { rows: 8, steps: 32 }), 0.1);
    expect(a!.every(s => s === 0)).toBe(true);
  });
});

describe('a pattern is values', () => {
  it('turning a step on changes a value and not the program', () => {
    const doc = gates({ a1: true });
    const before = generate(doc, catalog);
    const next = applyIntents(
      doc,
      [{ op: 'setValue', node: 'seq1', port: 'b7', value: true }],
      catalog,
    ).doc;
    const after = generate(next, catalog);
    expect(after.hash).toBe(before.hash);
    expect(currentValues(next, catalog, before).seq1_b7).toBe(1);
    expect(currentValues(doc, catalog, before).seq1_b7).toBe(0);
  });

  it('refuses a step the sequencer does not have', () => {
    expect(() =>
      applyIntents(
        gates({}),
        [{ op: 'setValue', node: 'seq1', port: 'a17', value: true }],
        catalog,
      ),
    ).toThrow();
  });
});

describe('a beat: kick, snare and hat Samplers on three rows', () => {
  const SOUNDS = { kick: 0.5, snare: 0.25, hat: 0.125 };
  /** A sound longer than a step, at one level, so what plays when can be read from the output. */
  const sound = (level: number) => new Float32Array(STEP + 1000).fill(level);

  async function beat() {
    const assets: Intent[] = [];
    for (const name of Object.keys(SOUNDS)) {
      const bytes = new TextEncoder().encode(name);
      assets.push({
        op: 'addAsset',
        asset: {
          id: `assets/${name}.wav`,
          name: `${name}.wav`,
          mime: 'audio/wav',
          bytes: bytes.length,
          hash: await sha256(bytes),
        },
      });
    }
    const sampler = (id: string): Intent => ({
      op: 'addNode',
      node: { id, type: 'den.samplePlayer', config: { sound: `assets/${id}.wav` } },
    });
    return build([
      ...assets,
      {
        op: 'addNode',
        node: {
          id: 'seq1',
          type: 'kit.stepSequencer',
          // Kick on the beats, snare on the backbeat, hat on the off-beats.
          values: { a1: true, a5: true, b5: true, c3: true, c7: true },
        },
      },
      sampler('kick'),
      sampler('snare'),
      sampler('hat'),
      { op: 'addNode', node: { id: 'mix1', type: 'kit.mix', config: { channels: 4 } } },
      { op: 'addNode', node: { id: 'out1', type: 'kit.out' } },
      wire('seq1.a', 'kick.gate'),
      wire('seq1.b', 'snare.gate'),
      wire('seq1.c', 'hat.gate'),
      wire('kick.out', 'mix1.in1'),
      wire('snare.out', 'mix1.in2'),
      wire('hat.out', 'mix1.in3'),
      wire('mix1.out', 'out1.left'),
    ]);
  }

  it('each Sampler plays its sound to the end on its steps, at the tempo', async () => {
    const doc = await beat();
    const g = generate(doc, catalog);
    const messages = g.assets.map(slot => ({
      name: slot.event,
      payload: { data: sound(SOUNDS[slot.node as keyof typeof SOUNDS]), offset: 0 },
      atQuantum: 0,
    }));
    // A slot for each channel of each Sampler; a mono sound is the same in both, and out is their mean.
    expect(messages).toHaveLength(6);
    const [out] = await render(doc, 1.1, { messages });
    const at = (step: number, offset = 200) => out![step * STEP + offset]!;
    // Step 1: the kick. It is longer than a step, so it still sounds in step 2 and is over in step 3.
    expect(at(0)).toBeCloseTo(0.5, 5);
    expect(at(1, 900)).toBeCloseTo(0.5, 5);
    expect(at(1, 1200)).toBe(0);
    // Step 3: the hat alone.
    expect(at(2)).toBeCloseTo(0.125, 5);
    // Step 5: kick and snare together.
    expect(at(4)).toBeCloseTo(0.75, 5);
    // Step 7: the hat again; step 9: nothing.
    expect(at(6)).toBeCloseTo(0.125, 5);
    expect(at(8)).toBe(0);
  });
});
