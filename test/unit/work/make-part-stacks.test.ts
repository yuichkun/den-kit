import { describe, expect, it } from 'vite-plus/test';
import { catalog } from '../../../src/sound/blocks/index.ts';
import { applyIntents, type Intent } from '../../../src/work/ops.ts';
import { emptyDocument, type PatchDocument } from '../../../src/work/schema.ts';

const apply = (doc: PatchDocument, ...intents: Intent[]) => applyIntents(doc, intents, catalog).doc;

function filterPatch(oscCount: number, filterCount: number) {
  return apply(
    emptyDocument('filter'),
    { op: 'addNode', node: { id: 'osc1', type: 'den.oscillator', count: oscCount } },
    { op: 'addNode', node: { id: 'filter1', type: 'den.filter', count: filterCount } },
    { op: 'connect', from: { node: 'osc1', port: 'out' }, to: { node: 'filter1', port: 'input' } },
  );
}

function splayPatch(oscCount: number, port: string) {
  return apply(
    emptyDocument('splay'),
    { op: 'addNode', node: { id: 'osc1', type: 'den.oscillator', count: oscCount } },
    { op: 'addNode', node: { id: 'splay1', type: 'kit.splay' } },
    { op: 'connect', from: { node: 'osc1', port: 'out' }, to: { node: 'splay1', port } },
  );
}

function expectRefusal(doc: PatchDocument, selected: string, from: string, to: string) {
  const before = structuredClone(doc);
  expect(() => apply(doc, { op: 'makePart', ids: [selected] })).toThrow(
    expect.objectContaining({
      name: 'OpError',
      code: 'stacked',
      message: expect.stringContaining(`Select both ${from} and ${to}`),
      hint: expect.stringMatching(/select.*(both|together| and )/i),
    }),
  );
  expect(doc).toEqual(before);
}

describe('making a part across a stack cable', () => {
  it.each(['filter1', 'osc1'])('keeps the work intact when only %s is selected', selected => {
    expectRefusal(filterPatch(4, 4), selected, 'osc1', 'filter1');
  });

  it('keeps the cable inside the part when both stacks are selected', () => {
    const before = filterPatch(4, 4);
    const after = apply(before, { op: 'makePart', ids: ['osc1', 'filter1'], id: 'tone' });
    expect(after.nodes.osc1).toMatchObject({ inside: 'tone', count: 4 });
    expect(after.nodes.filter1).toMatchObject({ inside: 'tone', count: 4 });
    expect(after.edges).toEqual(before.edges);
  });

  it.each([
    [4, 1],
    [1, 4],
  ])('allows an input cable from ×%i to ×%i', (oscCount, filterCount) => {
    const after = apply(filterPatch(oscCount, filterCount), {
      op: 'makePart',
      ids: ['filter1'],
      id: 'tone',
    });
    expect(after.nodes.filter1!.inside).toBe('tone');
    expect(after.parts.tone!.inputs).toHaveLength(1);
  });

  it('keeps separate copies going into Splay', () => {
    expectRefusal(splayPatch(4, 'in'), 'splay1', 'osc1', 'splay1');
  });

  it.each([
    [4, 'width'],
    [1, 'in'],
  ] as const)('allows a ×%i cable to the %s input of Splay', (count, port) => {
    const after = apply(splayPatch(count, port), { op: 'makePart', ids: ['splay1'], id: 'pan' });
    expect(after.nodes.splay1!.inside).toBe('pan');
  });

  it('keeps copies separate between stacked part uses with different counts', () => {
    const doc = apply(
      filterPatch(1, 1),
      { op: 'makePart', ids: ['osc1'], id: 'source', node: 'source1' },
      { op: 'makePart', ids: ['filter1'], id: 'sink', node: 'sink1' },
      { op: 'setCount', node: 'source1', count: 2 },
      { op: 'setCount', node: 'sink1', count: 4 },
    );
    expectRefusal(doc, 'sink1', 'source1', 'sink1');
  });
});
