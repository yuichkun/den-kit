// Applying a new codebox interface and opening a saved work both leave the inputs ready to play.
import { expect, it, vi } from 'vite-plus/test';
import { KitSession } from '../../../src/editor/session.ts';
import { catalog } from '../../../src/sound/blocks/index.ts';
import type { Intent } from '../../../src/work/ops.ts';
import { parseDocument, serializeDocument } from '../../../src/work/persistence.ts';
import type { SignalType, Value } from '../../../src/work/schema.ts';

function ports(type: SignalType) {
  return {
    inputs: [
      { id: 'in', type: 'signal' as const },
      { id: 'depth', type },
    ],
    outputs: [{ id: 'out', type: 'signal' as const }],
  };
}

function patch(type: SignalType, depth: Value) {
  const setParam = vi.fn();
  const kit = new KitSession({
    storage: null,
    createWorker: () => ({ postMessage() {}, terminate() {} }) as never,
    engine: { setParam, setAssets() {}, unload() {}, running: false } as never,
  });
  kit.loadStarter('bass');
  function edit(...intents: Intent[]) {
    const result = kit.commit(intents);
    if (!result.ok) throw result.error;
  }
  edit(
    {
      op: 'addNode',
      node: { type: 'kit.codebox', id: 'box', ports: ports(type), values: { depth } },
    },
    { op: 'connect', from: { node: 'gain1', port: 'out' }, to: { node: 'box', port: 'in' } },
    {
      op: 'connect',
      from: { node: 'box', port: 'out' },
      to: { node: 'out1', port: 'left' },
      replace: true,
    },
  );
  function apply(next: SignalType) {
    edit({ op: 'setCode', node: 'box', code: kit.doc.value.nodes.box.code!, ports: ports(next) });
  }
  return { kit, setParam, edit, apply };
}

it.each([
  ['gate', false, 'signal', 0],
  ['gate', true, 'signal', 1],
  ['signal', 0, 'gate', false],
  ['signal', 0.499, 'gate', false],
  ['signal', 0.5, 'gate', true],
  ['signal', 1, 'gate', true],
] as const)('converts %s at %s to %s in the same undo step', (type, depth, next, expected) => {
  const { kit, apply, edit, setParam } = patch(type, depth);
  apply(next);
  expect(kit.doc.value.nodes.box.values.depth).toBe(expected);
  expect(kit.generated.value.hash).not.toBe('');
  kit.undo();
  expect(kit.doc.value.nodes.box.ports).toEqual(ports(type));
  expect(kit.doc.value.nodes.box.values.depth).toBe(depth);
  kit.redo();
  expect(kit.doc.value.nodes.box.values.depth).toBe(expected);
  edit({ op: 'setValue', node: 'cut1', port: 'hz', value: 600 });
  expect(setParam).toHaveBeenCalledWith('cut1_hz', 600, false);
});

it('keeps a direct cable and sends knob changes to the sound right after Apply', () => {
  const { kit, apply, edit, setParam } = patch('gate', true);
  edit(
    { op: 'addNode', node: { id: 'mod', type: 'den.lfo' } },
    { op: 'connect', from: { node: 'mod', port: 'out' }, to: { node: 'box', port: 'depth' } },
  );
  const before = kit.doc.value;
  apply('signal');
  expect(kit.doc.value.edges).toEqual(before.edges);
  expect(kit.doc.value.nodes.box.values.depth).toBe(1);
  edit({ op: 'setValue', node: 'cut1', port: 'hz', value: 512 });
  expect(setParam).toHaveBeenCalledWith('cut1_hz', 512, false);
});

function withUses() {
  const s = patch('gate', false);
  s.edit(
    { op: 'makePart', ids: ['box'], id: 'fx', name: 'FX' },
    { op: 'addParam', part: 'fx', node: 'box', port: 'depth', id: 'amount' },
    { op: 'addNode', node: { id: 'fx2', type: 'kit.part', part: 'fx' } },
    { op: 'setValue', node: 'fx2', port: 'amount', value: true },
    { op: 'addNode', node: { id: 'mod', type: 'den.lfo' } },
    { op: 'connect', from: { node: 'mod', port: 'out' }, to: { node: 'fx1', port: 'amount' } },
  );
  return s;
}

it('keeps the cable and converts the stored value on each use independently', () => {
  const { kit, apply } = withUses();
  const before = kit.doc.value;
  apply('signal');
  const { nodes, edges } = kit.doc.value;
  expect(edges).toEqual(before.edges);
  expect(nodes.fx1.values.amount).toBe(0);
  expect(nodes.fx2.values.amount).toBe(1);
  expect(kit.generated.value.hash).not.toBe('');
  kit.undo();
  expect(kit.doc.value.nodes).toEqual(before.nodes);
});

it('repairs and reports mismatched saved values on the box and its uses only once', () => {
  const { kit } = withUses();
  const work = JSON.parse(serializeDocument(kit.doc.value));
  work.nodes.box.values.depth = 0.6;
  work.nodes.fx1.values.amount = 0.2;
  const opened = parseDocument(work, catalog, 'import');
  if (!opened.ok) throw new Error(opened.error);
  expect(opened.doc.nodes.box.values.depth).toBe(true);
  expect(opened.doc.nodes.fx1.values.amount).toBe(false);
  expect(opened.doc.nodes.fx2.values.amount).toBe(true);
  expect(opened.report.map(i => [i.node, i.port])).toEqual([
    ['box', 'depth'],
    ['fx1', 'amount'],
  ]);
  kit.replace(opened.doc, 'Test', false);
  expect(kit.generated.value.hash).not.toBe('');
  expect(parseDocument(serializeDocument(opened.doc), catalog)).toMatchObject({
    ok: true,
    report: [],
  });
});

it('opens a saved signal with a gate value and sends further changes to the sound', () => {
  const { kit, edit, setParam } = patch('signal', 0);
  const saved = JSON.parse(serializeDocument(kit.doc.value));
  saved.nodes.box.values.depth = true;
  expect(kit.importText(JSON.stringify(saved))).toBe(true);
  expect(kit.doc.value.nodes.box.values.depth).toBe(1);
  expect(kit.generated.value.hash).not.toBe('');
  edit({ op: 'setValue', node: 'box', port: 'depth', value: 0.25 });
  expect(setParam).toHaveBeenCalledWith('box_depth', 0.25, false);
});
