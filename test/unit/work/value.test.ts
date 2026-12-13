// Float and Int share a Value input, its dial, and the operations that change it.
import { describe, expect, it } from 'vite-plus/test';
import { patchKnobRange } from '../../../src/editor/patch-knob.ts';
import { catalog } from '../../../src/sound/blocks/index.ts';
import { generate, steppedParams } from '../../../src/sound/codegen.ts';
import { applyIntents, applyResolvedOps, invertAll, type Intent } from '../../../src/work/ops.ts';
import { parseDocument, serializeDocument } from '../../../src/work/persistence.ts';
import { emptyDocument, type ConfigValue, type PatchDocument } from '../../../src/work/schema.ts';

const edit = (doc: PatchDocument, ...intents: Intent[]) => applyIntents(doc, intents, catalog);
const patch = (config: Record<string, ConfigValue> = {}) =>
  edit(
    emptyDocument(),
    { op: 'addNode', node: { id: 'v1', type: 'kit.value', config } },
    { op: 'addNode', node: { id: 'out1', type: 'kit.out' } },
    { op: 'connect', from: { node: 'v1', port: 'out' }, to: { node: 'out1', port: 'left' } },
  ).doc;
const input = (doc: PatchDocument) => catalog.input(doc.nodes.v1!, 'value')!;
const set = (key: string, value: ConfigValue | null): Intent => ({
  op: 'setConfig',
  node: 'v1',
  key,
  value,
});

describe('Value', () => {
  it('keeps fractional values outside the dial in files with no settings', () => {
    const doc = patch();
    doc.nodes.v1!.config = {};
    doc.nodes.v1!.values.value = 440.25;
    const read = parseDocument(serializeDocument(doc), catalog);
    if (!read.ok) throw new Error(read.error);
    expect(read.report).toEqual([]);
    expect(input(read.doc)).toMatchObject({ min: -1e6, max: 1e6, uiMin: -1, uiMax: 1 });
    const sound = generate(read.doc, catalog);
    expect(sound.values.v1_value).toBe(440.25);
    expect(steppedParams(sound)).not.toContain('v1_value');
  });

  it('takes the current value to a new limit and lets either end reopen', () => {
    const doc = patch({ initial: 440, unit: 'Hz', scale: 'log' });
    const change = edit(doc, set('min', 500));
    expect(change.doc.nodes.v1!.values.value).toBe(500);
    expect(applyResolvedOps(change.doc, invertAll(change.ops)).nodes).toEqual(doc.nodes);
    const ranged = edit(change.doc, set('max', 20000)).doc;
    expect(input(ranged)).toMatchObject({
      min: 500,
      max: 20000,
      unit: 'Hz',
      scale: 'log',
      default: 500,
    });
    expect(input(edit(ranged, set('min', null), set('max', null)).doc)).toMatchObject({
      min: -1e6,
      max: 1e6,
      default: 440,
    });
  });

  it('rounds a change to Int and edits in whole steps without glide', () => {
    const doc = patch({ initial: 63.5 });
    const change = edit(doc, set('integer', true));
    expect(change.doc.nodes.v1!.values.value).toBe(64);
    expect(applyResolvedOps(change.doc, invertAll(change.ops)).nodes).toEqual(doc.nodes);
    const port = input(change.doc);
    expect(port).toMatchObject({ integer: true, uiMin: 0, uiMax: 127, default: 64 });
    expect(patchKnobRange(port).valueAt(0.5, 5)).toBe(64);
    expect(steppedParams(generate(change.doc, catalog))).toContain('v1_value');
    const intent = { op: 'setValue', node: 'v1', port: 'value', value: -1.5 } as const;
    expect(edit(change.doc, { ...intent, clamp: true }).doc.nodes.v1!.values.value).toBe(-1);
    expect(() => edit(change.doc, intent)).toThrow(/integer/);
  });

  it('rounds fractional limits and reset values, including on a reversed dial', () => {
    const doc = patch({ integer: true, min: 7.7, max: -3.2, initial: 9.1 });
    expect(input(doc)).toMatchObject({ min: 8, max: -3, default: 8 });
    expect(patchKnobRange(input(doc)).valueAt(0.5, 5)).toBe(3);
    expect(edit(doc, set('min', 1.2)).doc.nodes.v1!.values.value).toBe(1);
    expect(input(edit(doc, set('integer', false)).doc)).toMatchObject({ min: 7.7, max: -3.2 });
  });

  it('keeps the exposed parameter of a part in whole steps when the input changes to Int', () => {
    const { doc } = edit(patch({ initial: 1.75 }), {
      op: 'makePart',
      ids: ['v1'],
      id: 'level',
      node: 'level1',
    });
    const changed = edit(doc, set('integer', true)).doc;
    const use = changed.nodes.level1!;
    expect(catalog.input(use, 'value')?.integer).toBe(true);
    expect(use.values.value).toBe(2);
    expect(generate(changed, catalog).hash).not.toBe('');
  });

  it.each(['ui.knob', 'ui.slider'])('uses the configured unit on %s in the patch', type => {
    const { doc } = edit(emptyDocument(), {
      op: 'addNode',
      node: { id: 'v1', type, config: { unit: 'Hz' } },
    });
    expect(input(doc).unit).toBe('Hz');
  });
});
