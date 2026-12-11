// Random spreads are repeatable per knob and per place in nested copies.
import { describe, expect, it } from 'vite-plus/test';
import { catalog } from '../../../src/sound/blocks/index.ts';
import { currentValues, generate } from '../../../src/sound/codegen.ts';
import { applyIntents, applyResolvedOps, invertAll, type Intent } from '../../../src/work/ops.ts';
import { flatten } from '../../../src/work/parts.ts';
import { parseDocument, serializeDocument } from '../../../src/work/persistence.ts';
import type { PatchDocument, Spread } from '../../../src/work/schema.ts';
import { starter } from '../../../src/work/starters.ts';

const apply = (doc: PatchDocument, ...intents: Intent[]) => applyIntents(doc, intents, catalog);
const bass = () =>
  apply(starter('bass', catalog), { op: 'setCount', node: 'filter1', count: 4 }).doc;
const random = { kind: 'random', amount: 1 } as const;
const spread = (port: string, seed?: number): Intent => ({
  op: 'setSpread',
  node: 'filter1',
  port,
  spread: { ...random, seed },
});
const values = (doc: PatchDocument, prefix = '') => {
  const flat = flatten(doc, catalog).doc;
  return [0, 1, 2, 3].map(k => flat.nodes[`${prefix}filter1_${k}`]!.values);
};
const rank = (numbers: number[]) =>
  numbers
    .map((v, k) => ({ v, k }))
    .sort((a, b) => a.v - b.v)
    .map(({ k }) => k);
function reopen(doc: PatchDocument) {
  const read = parseDocument(serializeDocument(doc), catalog);
  if (!read.ok) throw new Error(read.error);
  expect(read.report).toEqual([]);
  return read.doc;
}

describe('random spreads', () => {
  it('new spreads use repeatable seeds per module and knob, through setSpread and addNode', () => {
    const before = bass();
    const edit = apply(before, spread('cutoff'), spread('resonance'));
    const doc = edit.doc;
    const seeds = doc.nodes.filter1!.spread!;
    expect(seeds.cutoff!.seed).not.toBe(seeds.resonance!.seed);
    const copyValues = values(doc);
    expect(rank(copyValues.map(v => Number(v.cutoff)))).not.toEqual(
      rank(copyValues.map(v => Number(v.resonance))),
    );
    expect(apply(bass(), spread('cutoff'), spread('resonance')).doc.nodes.filter1!.spread).toEqual(
      seeds,
    );
    expect(values(reopen(doc))).toEqual(copyValues);
    expect(applyResolvedOps(doc, invertAll(edit.ops)).nodes.filter1).toEqual(before.nodes.filter1);
    const added = apply(before, {
      op: 'addNode',
      node: {
        id: 'filter2',
        type: before.nodes.filter1!.type,
        count: 4,
        spread: { cutoff: random, resonance: random },
      },
    }).doc;
    expect(added.nodes.filter2!.spread!.cutoff!.seed).not.toBe(seeds.cutoff!.seed);
    expect(added.nodes.filter2!.spread!.resonance!.seed).not.toBe(seeds.resonance!.seed);
    const reset = apply(added, { op: 'setSpread', node: 'filter2', port: 'cutoff', spread: null });
    expect(
      apply(reset.doc, { op: 'setSpread', node: 'filter2', port: 'cutoff', spread: random }).doc
        .nodes.filter2!.spread,
    ).toEqual(added.nodes.filter2!.spread);
  });

  it('saved seed 1 and seedless files retain their root-copy values; explicit zero is kept', () => {
    const doc = apply(bass(), spread('cutoff', 1), spread('resonance', 1)).doc;
    const expected = [
      [880.0975788925026, 0.5],
      [707.190630794655, 0.5],
      [2383.2167240195863, 1.6968757468909024],
      [1171.1468326787012, 0.6718875594139099],
    ];
    // Pin the existing random sequence, independent of the random helper under test.
    const actual = values(reopen(doc));
    actual.forEach((v, k) => {
      expect(Number(v.cutoff)).toBeCloseTo(expected[k]![0]!, 6);
      expect(v.resonance).toBeCloseTo(expected[k]![1]!, 6);
    });
    const raw = JSON.parse(serializeDocument(doc));
    delete raw.nodes.filter1.spread.cutoff.seed;
    const legacy = parseDocument(JSON.stringify(raw), catalog);
    if (!legacy.ok) throw new Error(legacy.error);
    expect(legacy.doc.nodes.filter1!.spread!.cutoff!.seed).toBe(1);
    expect(values(legacy.doc)).toEqual(actual);
    expect(apply(doc, spread('cutoff', 0)).doc.nodes.filter1!.spread!.cutoff!.seed).toBe(0);
  });

  it('random spreads differ across nested use copies and grow without changing earlier copies', () => {
    const doc = apply(bass(), spread('cutoff', 1), spread('resonance', 1)).doc;
    const part = apply(doc, { op: 'makePart', ids: ['filter1'], name: 'Filter' });
    const inner = part.created[0]!;
    // A single use does not add a copy position or change the existing sound.
    expect(values(part.doc, `${inner}_`)).toEqual(values(doc));
    const outer = apply(apply(part.doc, { op: 'setCount', node: inner, count: 2 }).doc, {
      op: 'makePart',
      ids: [inner],
      name: 'Layer',
    });
    const use = outer.created[0]!;
    const nested = apply(outer.doc, { op: 'setCount', node: use, count: 2 }).doc;
    const a = values(nested, `${use}_0_${inner}_0_`);
    expect(a).not.toEqual(values(nested, `${use}_0_${inner}_1_`));
    expect(a).not.toEqual(values(nested, `${use}_1_${inner}_0_`));
    expect(values(reopen(nested), `${use}_0_${inner}_0_`)).toEqual(a);
    const more = apply(
      nested,
      { op: 'setCount', node: use, count: 4 },
      { op: 'setCount', node: inner, count: 4 },
    ).doc;
    expect(values(more, `${use}_0_${inner}_0_`)).toEqual(a);
    expect(nested.nodes.filter1!.spread).toEqual(doc.nodes.filter1!.spread);
  });

  it('nested cable spreads match the knob values, and rerolling updates them without recompiling', () => {
    const doc = apply(
      bass(),
      spread('cutoff', 1),
      spread('resonance', 1),
      { op: 'addNode', node: { id: 'source1', type: 'kit.value', values: { value: 1 } } },
      ...['cutoff', 'resonance'].map((port): Intent => ({
        op: 'connect',
        from: { node: 'source1', port: 'out' },
        to: { node: 'filter1', port },
        replace: true,
      })),
    ).doc;
    const part = apply(doc, { op: 'makePart', ids: ['filter1', 'source1'], name: 'Filter' });
    const use = part.created[0]!;
    const nested = apply(part.doc, { op: 'setCount', node: use, count: 2 }).doc;
    const shapes = (d: PatchDocument) => {
      const flat = flatten(d, catalog).doc;
      return [0, 1].map(i =>
        [0, 1, 2, 3].map(k => {
          const id = `${use}_${i}_filter1_${k}`;
          return ['cutoff', 'resonance'].map(port => {
            const edge = Object.values(flat.edges).find(
              e => e.to.node === id && e.to.port === port,
            )!;
            const shape = flat.nodes[edge.from.node]!;
            const base = Number(d.nodes.filter1!.values[port]);
            const moved = base * Number(shape.values.scale) + Number(shape.values.offset);
            const def = catalog.input(d.nodes.filter1!, port)!;
            expect(Math.min(def.max!, Math.max(def.min!, moved))).toBeCloseTo(
              Number(flat.nodes[id]!.values[port]),
            );
            return {
              id: shape.id,
              scale: Number(shape.values.scale),
              offset: Number(shape.values.offset),
            };
          });
        }),
      );
    };
    const before = shapes(nested);
    expect(before[0]![0]![0]!.scale).not.toBe(before[1]![0]![0]!.scale);
    const built = generate(nested, catalog);
    expect(built.issues.filter(i => i.severity === 'error')).toEqual([]);
    const rerolled = apply(nested, spread('cutoff', 7932)).doc;
    const after = shapes(rerolled);
    expect(after).not.toEqual(before);
    expect(generate(rerolled, catalog).hash).toBe(built.hash);
    const live = currentValues(rerolled, catalog, built);
    for (const copies of after)
      for (const ports of copies)
        for (const shape of ports) {
          expect(live[`${shape.id}_scale`]).toBe(shape.scale);
          expect(live[`${shape.id}_offset`]).toBe(shape.offset);
        }
  });

  for (const s of [
    { kind: 'range', amount: 1 },
    { kind: 'harmonic' },
    { kind: 'each', values: [400, 800, 1600, 3200] },
  ] satisfies Spread[]) {
    it(`${s.kind} keeps its values in nested copies`, () => {
      const doc = apply(bass(), {
        op: 'setSpread',
        node: 'filter1',
        port: 'cutoff',
        spread: s,
      }).doc;
      const part = apply(doc, { op: 'makePart', ids: ['filter1'], name: 'Filter' });
      const use = part.created[0]!;
      const nested = apply(part.doc, { op: 'setCount', node: use, count: 2 }).doc;
      expect(values(nested, `${use}_0_`)).toEqual(values(doc));
      expect(values(nested, `${use}_1_`)).toEqual(values(doc));
    });
  }
});
