import { describe, expect, it } from 'vite-plus/test';
import { controlFor } from '../../../src/screen/controls.ts';
import { catalog } from '../../../src/sound/blocks/index.ts';
import { currentValues, generate } from '../../../src/sound/codegen.ts';
import { controlTarget } from '../../../src/work/bindings.ts';
import { applyIntents, applyResolvedOps, invertAll, type Intent } from '../../../src/work/ops.ts';
import { flatten } from '../../../src/work/parts.ts';
import { parseDocument, serializeDocument } from '../../../src/work/persistence.ts';
import type { PatchDocument } from '../../../src/work/schema.ts';
import { starter } from '../../../src/work/starters.ts';

const bass = starter('bass', catalog);
const edit = (doc: PatchDocument, ...intents: Intent[]) => applyIntents(doc, intents, catalog).doc;
const group: Intent = { op: 'makePart', ids: ['osc1', 'filter1'], name: 'Tone' };
const unpack: Intent = { op: 'unpackPart', node: 'tone1' };
const publish = (doc: PatchDocument, node: string, port: string) =>
  edit(doc, ...controlFor(doc, catalog, { node, port, publish: true }).intents);

function reversible(doc: PatchDocument, intent: Intent) {
  const result = applyIntents(doc, [intent], catalog);
  const undone = applyResolvedOps(result.doc, invertAll(result.ops), catalog);
  expect({ ...undone, revision: doc.revision }).toEqual(doc);
  return result.doc;
}

function reopen(doc: PatchDocument) {
  const read = parseDocument(serializeDocument(doc), catalog, 'import');
  if (!read.ok) throw Error(read.error);
  expect(read.report).toEqual([]);
  return read.doc;
}

describe('published inputs when making and unpacking a part', () => {
  it('keeps the same dial and changes the playing parameter through the part', () => {
    const before = edit(
      publish(bass, 'filter1', 'resonance'),
      { op: 'setLabel', node: 'knob1', label: 'Peak' },
      { op: 'setPanel', node: 'knob1', panel: { x: 92, y: 16, w: 90, h: 110 } },
      { op: 'setStyle', node: 'knob1', style: { skin: { name: 'ring' } } },
      { op: 'setValue', node: 'knob1', port: 'value', value: 2 },
    );
    const grouped = reopen(reversible(before, group));
    expect(grouped.nodes.filter1!.inside).toBe('tone');
    expect(grouped.nodes.knob1).toEqual({
      ...before.nodes.knob1,
      binding: { node: 'tone1', port: 'resonance' },
    });
    const program = generate(grouped, catalog);
    expect(program.values.tone1_filter1_resonance).toBe(2);
    const moved = edit(grouped, { op: 'setValue', node: 'knob1', port: 'value', value: 3 });
    expect(currentValues(moved, catalog, program).tone1_filter1_resonance).toBe(3);
    const restored = reversible(moved, unpack);
    expect(restored.nodes.knob1).toEqual(before.nodes.knob1);
    expect(restored.nodes.filter1!.values.resonance).toBe(3);
  });

  it('follows the fresh module id of the unpacked use and leaves other uses alone', () => {
    const shared = edit(bass, group, {
      op: 'addNode',
      node: { id: 'tone2', type: 'kit.part', part: 'tone' },
    });
    const before = edit(publish(publish(shared, 'tone1', 'resonance'), 'tone2', 'resonance'), {
      op: 'setValue',
      node: 'knob2',
      port: 'value',
      value: 4,
    });
    const after = reversible(before, { op: 'unpackPart', node: 'tone2' });
    expect(after.nodes.knob1).toEqual(before.nodes.knob1);
    expect(after.nodes.tone1).toEqual(before.nodes.tone1);
    expect(after.nodes.knob2).toEqual({
      ...before.nodes.knob2,
      binding: { node: 'filter2', port: 'resonance' },
    });
    expect(after.nodes.filter2!.values.resonance).toBe(4);
    expect(after.nodes.filter2!.inside).toBeUndefined();
  });

  it('keeps a hidden control and both pad axes through nested parts and repeated port names', () => {
    const ids = Array.from({ length: 9 }, (_, i) => 'v' + i);
    const values = edit(
      bass,
      ...ids.map((id, i): Intent => ({
        op: 'addNode',
        node: { id, type: 'kit.value', pos: { x: i * 200, y: 0 } },
      })),
    );
    const before = edit(
      publish(publish(values, 'v0', 'value'), 'v8', 'value'),
      { op: 'setPanel', node: 'knob2', panel: null },
      { op: 'addNode', node: { id: 'pad', type: 'ui.xy' } },
      { op: 'setXYBindings', node: 'pad', bindings: { x: 'knob1', y: 'knob2' } },
    );
    const inner = reversible(before, { op: 'makePart', ids, name: 'Dials' });
    const outer = reopen(reversible(inner, { op: 'makePart', ids: ['dials1'], name: 'Layer' }));
    expect(outer.nodes.knob2!.panel).toBeUndefined();
    expect(outer.nodes.pad).toEqual(before.nodes.pad);
    const x = controlTarget(outer, catalog, outer.nodes.pad!, 'x', 0.25);
    const y = controlTarget(outer, catalog, outer.nodes.pad!, 'y', 0.75);
    const moved = edit(
      outer,
      { op: 'setValue', node: 'pad', port: 'x', value: 0.25 },
      { op: 'setValue', node: 'pad', port: 'y', value: 0.75 },
    );
    const flat = flatten(moved, catalog).doc;
    expect(x.value).not.toBe(y.value);
    expect(flat.nodes.layer1_dials1_v0!.values.value).toBe(x.value);
    expect(flat.nodes.layer1_dials1_v8!.values.value).toBe(y.value);
    const back = edit(
      moved,
      { op: 'unpackPart', node: 'layer1' },
      { op: 'unpackPart', node: 'dials1' },
    );
    expect(back.nodes.knob2).toEqual(before.nodes.knob2);
  });

  it('keeps a published global gate even when it is not a main knob', () => {
    const doc = edit(bass, { op: 'addNode', node: { id: 'env1', type: 'den.envelope' } });
    const grouped = reopen(
      edit(publish(doc, 'env1', 'gate'), { op: 'makePart', ids: ['env1'], name: 'Shape' }),
    );
    const on = edit(grouped, { op: 'setValue', node: 'toggle1', port: 'value', value: true });
    expect(flatten(on, catalog).doc.nodes.shape1_env1!.values.gate).toBe(true);
    expect(edit(on, { op: 'unpackPart', node: 'shape1' }).nodes.env1!.values.gate).toBe(true);
  });

  it('gives published inputs priority at the part limit and never drops one', () => {
    const ids = Array.from({ length: 33 }, (_, i) => 'n' + i);
    let doc = edit(
      bass,
      ...ids.map((id, i): Intent => ({
        op: 'addNode',
        node: { id, type: 'kit.value', pos: { x: i * 200, y: 0 } },
      })),
    );
    for (const id of ids.slice(1)) doc = publish(doc, id, 'value');
    const all: Intent = { op: 'makePart', ids, name: 'Values' };
    const grouped = reversible(doc, all);
    expect(grouped.parts.values!.params).toHaveLength(32);
    expect(grouped.parts.values!.params.some(p => p.node === 'n0')).toBe(false);
    const extra = publish(doc, 'n0', 'value');
    expect(() => edit(extra, all)).toThrow(/32 parameters/);
  });

  it('restores a published value even when the file omitted the module default', () => {
    const doc = edit(bass, group);
    delete doc.nodes.filter1!.values.resonance;
    const before = edit(publish(reopen(doc), 'tone1', 'resonance'), {
      op: 'setValue',
      node: 'knob1',
      port: 'value',
      value: 3,
    });
    const after = reversible(before, unpack);
    expect(after.nodes.knob1!.binding).toEqual({ node: 'filter1', port: 'resonance' });
    expect(after.nodes.filter1!.values.resonance).toBe(3);
  });

  it('keeps cable-driven knobs on their cable', () => {
    const wired = edit(
      bass,
      ...controlFor(bass, catalog, { node: 'filter1', port: 'resonance' }).intents,
    );
    const grouped = reversible(wired, group);
    expect(
      Object.values(grouped.edges).some(e => e.from.node === 'knob1' && e.to.node === 'tone1'),
    ).toBe(true);
    expect(reversible(grouped, unpack).nodes.knob1).toEqual(wired.nodes.knob1);
  });
});
