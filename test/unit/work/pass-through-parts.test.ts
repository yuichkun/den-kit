// Copies of a part with one cable share the source of its input.
import { expect, it } from 'vite-plus/test';
import { catalog } from '../../../src/sound/blocks/index.ts';
import { generate } from '../../../src/sound/codegen.ts';
import { flatten } from '../../../src/work/parts.ts';
import { parseDocument } from '../../../src/work/persistence.ts';
import { edgesInto, emptyDocument, type PatchNode } from '../../../src/work/schema.ts';

function through(uses: string[]) {
  const doc = emptyDocument('Through');
  const add = (id: string, type: string, extra: Partial<PatchNode> = {}) => {
    doc.nodes[id] = { id, type, pos: { x: 0, y: 0 }, config: {}, values: {}, ...extra };
  };
  const connect = (from: string, to: string, port = 'in') => {
    doc.edges[to] = { id: to, from: { node: from, port: 'out' }, to: { node: to, port } };
  };
  doc.parts.link = {
    id: 'link',
    name: 'Link',
    inputs: [{ id: 'in', node: 'inlet' }],
    outputs: [{ id: 'out', node: 'outlet' }],
    params: [],
  };
  add('inlet', 'kit.partIn', { inside: 'link' });
  add('outlet', 'kit.partOut', { inside: 'link' });
  connect('inlet', 'outlet');
  add('osc', 'den.oscillator');
  add('out', 'kit.out');
  let source = 'osc';
  for (const id of uses) {
    add(id, 'kit.part', { part: 'link', count: 2 });
    connect(source, id);
    source = id;
  }
  connect(source, 'out', 'left');
  const read = parseDocument(doc, catalog, 'import');
  if (!read.ok) throw new Error(read.error);
  expect(read.report).toEqual([]);
  return read.doc;
}

it('follows each input at most once per copy when later copies share its output', () => {
  const uses = ['a', 'b', 'c', 'd'];
  const doc = through(uses);
  const { inputs } = doc.parts.link!;
  const inlet = inputs[0]!;
  let reads = 0;
  inputs[0] = {
    id: inlet.id,
    get node() {
      reads++;
      return inlet.node;
    },
  };
  const flat = flatten(doc, catalog);
  expect(flat.issues).toEqual([]);
  expect(reads).toBeLessThanOrEqual(uses.length * 2);
});

it('keeps the sound of one link and the order of distinct source copies', () => {
  const doc = through(['a', 'b']);
  const direct = generate(through(['b']), catalog);
  expect(direct.source).not.toBe('');
  expect(generate(doc, catalog).source).toBe(direct.source);

  doc.nodes.osc!.count = 2;
  const flat = flatten(doc, catalog);
  expect(flat.issues).toEqual([]);
  expect(edgesInto(flat.doc, 'b_out$sum', 'in0')[0]?.from.node).toBe('osc_0');
  expect(edgesInto(flat.doc, 'b_out$sum', 'in1')[0]?.from.node).toBe('osc_1');
});

it('reports a part feeding its own input even when it has copies', () => {
  const doc = through(['a']);
  doc.edges.a!.from.node = 'a';
  expect(flatten(doc, catalog).issues).toContainEqual({
    severity: 'error',
    code: 'cycle',
    node: 'a',
    message:
      'A part feeds its own input without a History node in between. Insert a History node to delay one sample.',
  });
});

it('reports a loop from both outputs that lead into it', () => {
  const doc = through(['a', 'b']);
  doc.edges.a!.from.node = 'b';
  doc.edges.right = {
    id: 'right',
    from: { node: 'a', port: 'out' },
    to: { node: 'out', port: 'right' },
  };
  const cycles = flatten(doc, catalog).issues.filter(i => i.code === 'cycle');
  expect(cycles.map(i => i.node).sort()).toEqual(['a', 'b']);
});
