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

describe('unpacking across a stack cable', () => {
  const unpack: Intent = { op: 'unpackPart', node: 'tone1' };
  const make = (...ids: string[]): Intent => ({ op: 'makePart', ids, name: 'Tone' });
  const copies = (node: string, count = 4): Intent => ({ op: 'setCount', node, count });

  function refused(doc: PatchDocument, message: RegExp, ...first: Intent[]) {
    const before = structuredClone(doc);
    expect(() => apply(doc, ...first, unpack)).toThrow(
      expect.objectContaining({
        name: 'OpError',
        code: 'stacked',
        message: expect.stringMatching(message),
      }),
    );
    expect(doc).toEqual(before);
  }

  it.each([
    ['filter1', 4, 4],
    ['osc1', 16, 16],
    ['filter1', 4, 2],
  ] as const)('keeps the mix with %s inside, from ×%i to ×%i', (inside, source, target) => {
    const doc = apply(
      filterPatch(1, 1),
      make(inside),
      copies('osc1', source),
      copies('filter1', target),
    );
    refused(doc, /osc1.*filter1.*×1 Gain/);
  });

  it.each(['osc1', 'splay1'])('keeps a mixed signal going to Splay with %s inside', inside => {
    refused(apply(splayPatch(1, 'in'), make(inside), copies('osc1')), /osc1.*splay1.*×1 Gain/);
  });

  it('allows the width input of Splay and cables entirely inside the part', () => {
    const width = apply(splayPatch(4, 'width'), make('splay1'), unpack);
    expect(width.nodes.splay1!.inside).toBeUndefined();
    const before = filterPatch(4, 4);
    const both = apply(before, make('osc1', 'filter1'), unpack);
    expect(Object.values(both.edges)).toContainEqual(
      expect.objectContaining({
        from: { node: 'osc1', port: 'out' },
        to: { node: 'filter1', port: 'input' },
      }),
    );
  });

  it('checks a cable driving a parameter before giving shared modules fresh ids', () => {
    const doc = apply(
      filterPatch(1, 4),
      make('filter1'),
      { op: 'addNode', node: { id: 'tone2', type: 'kit.part', part: 'tone' } },
      { op: 'addNode', node: { id: 'lfo1', type: 'den.oscillator', count: 4 } },
      {
        op: 'connect',
        from: { node: 'lfo1', port: 'out' },
        to: { node: 'tone1', port: 'resonance' },
      },
    );
    refused(doc, /lfo1\.out.*filter1\.resonance.*×1 Gain/);
    expect(apply(doc, { op: 'unpackPart', node: 'tone2' }).nodes.filter2!.count).toBe(4);
  });

  it('checks every destination of a cable passing straight through a part', () => {
    const doc = apply(
      filterPatch(4, 1),
      { op: 'addNode', node: { id: 'second', type: 'den.filter', count: 4 } },
      {
        op: 'connect',
        from: { node: 'filter1', port: 'out' },
        to: { node: 'second', port: 'input' },
      },
      make('filter1'),
    );
    const through = apply(
      doc,
      {
        op: 'connect',
        replace: true,
        from: { node: doc.parts.tone!.inputs[0]!.node, port: 'out' },
        to: { node: doc.parts.tone!.outputs[0]!.node, port: 'in' },
      },
      { op: 'removeNode', id: 'filter1' },
      { op: 'addNode', node: { id: 'single', type: 'kit.gain' } },
      { op: 'connect', from: { node: 'tone1', port: 'out' }, to: { node: 'single', port: 'in' } },
    );
    refused(through, /osc1.*second.*×1 Gain/);
  });

  it('names the original modules when unpacking a selection would undo an earlier shared copy', () => {
    const doc = apply(
      filterPatch(1, 1),
      { op: 'makePart', ids: ['osc1'], name: 'Source' },
      { op: 'addNode', node: { id: 'source2', type: 'kit.part', part: 'source' } },
      make('filter1'),
      copies('osc1'),
      copies('filter1'),
    );
    refused(doc, /osc1\.out.*filter1\.input/, { op: 'unpackPart', node: 'source1' });
  });

  it('explains how to keep gates combined without converting them to audio', () => {
    const doc = apply(
      emptyDocument('gates'),
      { op: 'addNode', node: { id: 'env1', type: 'den.envelope', count: 4 } },
      { op: 'addNode', node: { id: 'env2', type: 'den.envelope' } },
      { op: 'connect', from: { node: 'env1', port: 'done' }, to: { node: 'env2', port: 'gate' } },
      make('env2'),
      copies('env2'),
    );
    refused(doc, /env1.*env2.*×1 part/);
  });
});
