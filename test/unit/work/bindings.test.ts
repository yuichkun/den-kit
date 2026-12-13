// Publishing changes the presentation, while the source module keeps the editable value.
import { describe, expect, it } from 'vite-plus/test';
import { catalog } from '../../../src/sound/blocks/index.ts';
import { generate, currentValues } from '../../../src/sound/codegen.ts';
import { pluginSpec } from '../../../src/screen/build.ts';
import { controlFor } from '../../../src/screen/controls.ts';
import { checkPlugin } from '../../../src/screen/checks.ts';
import { isPluginOnly, type PatchDocument } from '../../../src/work/schema.ts';
import { starter } from '../../../src/work/starters.ts';
import { parameters } from '../../../src/work/parameters.ts';
import {
  applyIntents,
  applyResolvedOps,
  invertAll,
  isStructural,
  type Intent,
} from '../../../src/work/ops.ts';
import { parseDocument, serializeDocument } from '../../../src/work/persistence.ts';

const edit = (doc: PatchDocument, ...intents: Intent[]) => applyIntents(doc, intents, catalog).doc;
function publish(doc: PatchDocument, node: string, port: string) {
  return controlFor(doc, catalog, { node, port, publish: true });
}
function reopen(doc: PatchDocument) {
  const read = parseDocument(serializeDocument(doc), catalog, 'import');
  if (!read.ok) throw Error(read.error);
  expect(read.report).toEqual([]);
  return read.doc;
}
const spec = (doc: PatchDocument) => pluginSpec(doc, catalog, { probes: [] });
const base = starter('bass', catalog);
const cutoff = publish(base, 'cut1', 'hz');
const direct = edit(base, ...cutoff.intents);

describe('published inputs', () => {
  it('keeps the exact patch and sound program and writes one value from either view', () => {
    expect(applyIntents(base, cutoff.intents, catalog).ops.some(isStructural)).toBe(false);
    expect(Object.values(direct.nodes).filter(n => !isPluginOnly(n))).toEqual(
      Object.values(base.nodes),
    );
    expect(direct.edges).toEqual(base.edges);
    expect(checkPlugin(direct, catalog).filter(i => i.code === 'unwired')).toEqual([]);
    const sound = generate(base, catalog);
    expect(generate(direct, catalog).source).toBe(sound.source);
    const moved = edit(direct, { op: 'setValue', node: 'cut1', port: 'hz', value: 422 });
    expect(spec(moved).controls[cutoff.id]?.values.value).toBe(422);
    const play = applyIntents(
      moved,
      [{ op: 'setValue', node: cutoff.id, port: 'value', value: 871 }],
      catalog,
    );
    expect(play.ops).toEqual([{ op: 'setValue', node: 'cut1', port: 'hz', from: 422, to: 871 }]);
    expect(currentValues(play.doc, catalog, sound).cut1_hz).toBe(871);
    expect(parameters(play.doc, catalog)[cutoff.id]?.value.value).toBe(871);
    expect(applyResolvedOps(play.doc, invertAll(play.ops)).nodes).toEqual(moved.nodes);
  });
  it('retains a hidden slider and its code id across a file round trip, independently of its source', () => {
    const changed = edit(
      direct,
      { op: 'setControlType', node: cutoff.id, type: 'ui.slider' },
      { op: 'setPanel', node: cutoff.id, panel: null },
    );
    expect(JSON.parse(serializeDocument(base)).version).toBe(5);
    expect(JSON.parse(serializeDocument(changed)).version).toBe(6);
    const doc = reopen(changed);
    expect(spec(doc).widgets.some(w => w.id === cutoff.id)).toBe(false);
    expect(spec(doc).controls[cutoff.id]?.type).toBe('ui.slider');
    const unpublish = edit(
      doc,
      { op: 'setValue', node: cutoff.id, port: 'value', value: 440 },
      { op: 'removeNode', id: cutoff.id },
    );
    expect(unpublish.nodes.cut1?.values.hz).toBe(440);
    expect(parameters(unpublish, catalog)[cutoff.id]).toBeUndefined();
    expect(unpublish.edges).toEqual(base.edges);
  });
  it('keeps a descending dial, its reset value and its current value when published', () => {
    const doc = edit(base, {
      op: 'addNode',
      node: {
        type: 'kit.value',
        id: 'notes',
        config: { integer: true, min: 8, max: -3, initial: 6 },
        values: { value: 4 },
      },
    });
    const k = publish(doc, 'notes', 'value');
    const published = reopen(edit(doc, ...k.intents));
    expect(spec(published).controls[k.id]).toMatchObject({
      config: { min: 8, max: -3, default: 6 },
      values: { value: 4 },
    });
    const moved = edit(published, { op: 'setValue', node: k.id, port: 'value', value: -3 });
    expect(moved.nodes.notes!.values.value).toBe(-3);
  });
  it('rounds integer parameters on playback and leaves decimal parameters alone', () => {
    const doc = edit(base, {
      op: 'addNode',
      node: { type: 'kit.value', config: { integer: true }, id: 'notes' },
    });
    const k = publish(doc, 'notes', 'value');
    const moved = edit(doc, ...k.intents, {
      op: 'setValue',
      node: k.id,
      port: 'value',
      value: 43.6,
    });
    expect(moved.nodes.notes!.values.value).toBe(44);
    expect(spec(moved).controls[k.id]!.values.value).toBe(44);
  });
  it('binds a momentary button to a gate and keeps patch-only switches off the plugin', () => {
    const doc = edit(
      base,
      { op: 'addNode', node: { id: 'switch1', type: 'ui.toggle', patchOnly: true } },
      { op: 'addNode', node: { id: 'gate1', type: 'den.envelope' } },
    );
    expect(parameters(doc, catalog).switch1).toBeUndefined();
    expect(spec(doc).controls.switch1).toBeUndefined();
    const gate = publish(doc, 'gate1', 'gate');
    const press = edit(
      doc,
      ...gate.intents,
      { op: 'setControlType', node: gate.id, type: 'ui.button' },
      { op: 'setValue', node: gate.id, port: 'value', value: true },
    );
    expect(press.nodes.gate1!.values.gate).toBe(true);
    expect(spec(press).controls[gate.id]!.values.value).toBe(true);
    expect(
      edit(press, { op: 'setValue', node: gate.id, port: 'value', value: 0 }).nodes.gate1!.values
        .gate,
    ).toBe(false);
  });
  it('maps both axes to existing controls, including logarithmic frequency, and undoes a removal', () => {
    const amount = publish(direct, 'filter1', 'resonance');
    const doc = reopen(
      edit(
        direct,
        ...amount.intents,
        { op: 'addNode', node: { id: 'pad', type: 'ui.xy' } },
        { op: 'setXYBindings', node: 'pad', bindings: { x: cutoff.id, y: amount.id } },
      ),
    );
    const moved = edit(
      doc,
      { op: 'setValue', node: 'pad', port: 'x', value: 0.5 },
      { op: 'setValue', node: 'pad', port: 'y', value: 0.2 },
    );
    const config = moved.nodes[cutoff.id]!.config;
    expect(moved.nodes.cut1!.values.hz).toBeCloseTo(
      Math.sqrt(Number(config.min) * Number(config.max)),
    );
    expect(spec(moved).controls.pad!.values.x).toBeCloseTo(0.5);
    expect(spec(moved).controls.pad!.values.y).toBeCloseTo(0.2);
    const removed = applyIntents(moved, [{ op: 'removeNode', id: 'cut1' }], catalog);
    expect(removed.doc.nodes[cutoff.id]).toBeUndefined();
    expect(removed.doc.nodes.pad?.xyBindings).toBeUndefined();
    expect(applyResolvedOps(removed.doc, invertAll(removed.ops)).nodes).toEqual(moved.nodes);
  });
  it('rejects duplicate bindings, hidden patch cables and corrupt references', () => {
    expect(() => edit(direct, ...publish(direct, 'cut1', 'hz').intents)).toThrow(/Unpublish/);
    expect(() =>
      edit(direct, {
        op: 'connect',
        from: { node: cutoff.id, port: 'out' },
        to: { node: 'filter1', port: 'resonance' },
      }),
    ).toThrow(/cables/);
    const broken = JSON.parse(serializeDocument(direct));
    broken.nodes[cutoff.id].binding.node = 'missing';
    expect(parseDocument(broken, catalog).ok).toBe(false);
  });
});
