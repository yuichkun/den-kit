// The same signal can pass through a part, a stack or a History feedback loop.
import { expect, it } from 'vite-plus/test';
import { catalog } from '../../../src/sound/blocks/index.ts';
import { applyIntents, type Intent } from '../../../src/work/ops.ts';
import { flatten, MAX_EXPANDED } from '../../../src/work/parts.ts';
import { emptyDocument, MAX_COUNT } from '../../../src/work/schema.ts';
import { signalKinds } from '../../../src/work/signals.ts';

const patch = (...intents: Intent[]) => applyIntents(emptyDocument(), intents, catalog).doc;
const add = (id: string, type: string, count = 1): Intent => ({
  op: 'addNode',
  node: { id, type, count },
});
const wire = (node: string, target: string, port: string): Intent => ({
  op: 'connect',
  from: { node, port: 'out' },
  to: { node: target, port },
});

it('distinguishes Dynamics channels from its meters, and keeps Codebox signals audible', () => {
  const doc = patch(add('d', 'den.dynamics'), add('box', 'kit.codebox'), add('note', 'kit.mtof'));
  const kind = signalKinds(doc, catalog);
  for (const port of ['envelope', 'gain', 'gainDb'])
    expect(kind({ node: 'd', port })).toBe('control');
  for (const port of ['left', 'right']) expect(kind({ node: 'd', port })).toBe('audio');
  expect(kind({ node: 'box', port: 'out' })).toBe('audio');
  expect(kind({ node: 'note', port: 'out' })).toBe('control');
});

it.each(['den.oscillator', 'den.lfo'])('follows %s through math and a History loop', type => {
  const doc = patch(
    add('src', type),
    add('sum', 'kit.add'),
    add('history', 'kit.history'),
    add('map', 'kit.map'),
    wire('src', 'sum', 'a'),
    wire('history', 'sum', 'b'),
    wire('sum', 'history', 'in'),
    wire('sum', 'map', 'in'),
  );
  const kind = signalKinds(doc, catalog);
  for (const node of ['sum', 'history', 'map'])
    expect(kind({ node, port: 'out' })).toBe(type === 'den.lfo' ? 'control' : 'audio');
});

it.each(['den.oscillator', 'den.lfo'])('follows %s through a gate used as a signal', type => {
  const doc = patch(
    add('src', type),
    add('compare', 'kit.compare'),
    add('wave', 'kit.scale'),
    wire('src', 'compare', 'a'),
    wire('compare', 'wave', 'in'),
  );
  const kind = signalKinds(doc, catalog);
  expect(kind({ node: 'compare', port: 'out' })).toBe('gate');
  expect(kind({ node: 'wave', port: 'out' })).toBe(type === 'den.lfo' ? 'control' : 'audio');
});

it('does not expand an unused third outlet once both sound outputs are found', () => {
  const rest = MAX_EXPANDED - 3 - MAX_COUNT;
  const doc = patch(
    add('left', 'den.oscillator'),
    add('right', 'den.oscillator'),
    add('out', 'kit.out'),
    wire('left', 'out', 'left'),
    wire('right', 'out', 'right'),
    { op: 'makePart', ids: ['left', 'right'], name: 'Pair' },
    { op: 'addNode', node: { inside: 'pair', id: 'extra', type: 'kit.partOut' } },
    { op: 'addNode', node: { inside: 'pair', id: 'copies', type: 'kit.mul', count: MAX_COUNT } },
    wire('copies', 'extra', 'in'),
    ...Array.from({ length: Math.ceil(rest / MAX_COUNT) }, (_, i) =>
      add(`block${i}`, 'kit.mul', Math.min(MAX_COUNT, rest - i * MAX_COUNT)),
    ),
  );
  const flat = flatten(doc, catalog, { solo: ['pair1'] });
  expect(flat.issues).toEqual([]);
  expect(Object.keys(flat.doc.nodes)).toHaveLength(MAX_EXPANDED);
  expect(flat.doc.edges['solo-right']?.from.node).toBe('pair1_right');
});

it.each(['den.oscillator', 'den.lfo'])('recognizes %s copies summed only for Hear alone', type => {
  const doc = patch(
    add('left', 'den.oscillator'),
    add('out', 'kit.out'),
    wire('left', 'out', 'left'),
    { op: 'makePart', ids: ['left'], name: 'Pair' },
    { op: 'addNode', node: { inside: 'pair', id: 'extra', type: 'kit.partOut' } },
    { op: 'addNode', node: { inside: 'pair', id: 'copies', type, count: 3 } },
    wire('copies', 'extra', 'in'),
  );
  const flat = flatten(doc, catalog, { solo: ['pair1'] });
  expect(flat.issues).toEqual([]);
  expect(flat.doc.edges['solo-left']?.from.node).toBe('pair1_left');
  const right = flat.doc.edges['solo-right']?.from.node;
  if (type === 'den.oscillator') expect(flat.doc.nodes[right!]!.type).toBe('kit.stackSum');
  else expect(right).toBeUndefined();
});
