// A knob's or slider's range (its min and max config) can be set one end at a time, in
// either order: a value the new range leaves out moves to its nearest end in the same
// step, and a range whose min is above its max runs the other way, takes the values
// between them and still compiles. A part's use does the same when a newer version of
// the part gives a parameter another range.
import { describe, expect, it } from 'vite-plus/test';
import { catalog } from '../../../src/sound/blocks/index.ts';
import { generate } from '../../../src/sound/codegen.ts';
import { History, commit } from '../../../src/work/history.ts';
import { extractBundle } from '../../../src/work/library.ts';
import { applyIntents, type Intent } from '../../../src/work/ops.ts';
import { emptyDocument, type PatchDocument } from '../../../src/work/schema.ts';
import { starter } from '../../../src/work/starters.ts';
import { validate } from '../../../src/work/validate.ts';

const errors = (doc: PatchDocument) =>
  validate(doc, catalog)
    .issues.filter(i => i.severity === 'error')
    .map(i => i.message);

function work(type = 'ui.knob', config?: Record<string, number>) {
  const history = new History();
  let doc = starter('bass', catalog);
  const step = (intents: Intent[]) => {
    const r = commit(history, doc, intents, catalog);
    if (!r.ok) throw r.error;
    doc = r.doc;
    return r;
  };
  step([
    {
      op: 'addNode',
      node: { id: 'c1', type, config, panel: { x: 0, y: 0, w: 60, h: 70 } },
    },
  ]);
  return { history, step, doc: () => doc };
}

describe('a control range set one end at a time', () => {
  for (const type of ['ui.knob', 'ui.slider'])
    it(`${type}: a min above the value takes the value along, in the same step`, () => {
      const w = work(type);
      expect(w.doc().nodes.c1!.values.value).toBe(0);
      const r = w.step([{ op: 'setConfig', node: 'c1', key: 'min', value: 9 }]);
      expect(r.ops.map(o => o.op)).toEqual(['setConfig', 'setValue']);
      // Between 1 (max) and 9 (min), 0 is nearest to 1.
      expect(w.doc().nodes.c1!.values.value).toBe(1);
      expect(errors(w.doc())).toEqual([]);
      expect(generate(w.doc(), catalog).hash).not.toBe('');
      const undone = w.history.undo(w.doc());
      expect(undone && 'doc' in undone).toBe(true);
      if (undone && 'doc' in undone) {
        expect(undone.doc.nodes.c1!.config.min).toBe(0);
        expect(undone.doc.nodes.c1!.values.value).toBe(0);
      }
    });

  it('min 20 then max 2000 ends inside 20 … 2000', () => {
    const w = work();
    w.step([{ op: 'setConfig', node: 'c1', key: 'min', value: 20 }]);
    w.step([{ op: 'setConfig', node: 'c1', key: 'max', value: 2000 }]);
    expect(w.doc().nodes.c1!.values.value).toBe(20);
    expect(errors(w.doc())).toEqual([]);
  });

  it('a min above the max runs the other way: values between them fit, and it compiles', () => {
    const w = work('ui.knob', { min: 1, max: 0 });
    // Unset, the initial value is the min.
    expect(w.doc().nodes.c1!.values.value).toBe(1);
    expect(errors(w.doc())).toEqual([]);
    w.step([{ op: 'setValue', node: 'c1', port: 'value', value: 0.25 }]);
    expect(w.doc().nodes.c1!.values.value).toBe(0.25);
    const r = commit(
      w.history,
      w.doc(),
      [{ op: 'setValue', node: 'c1', port: 'value', value: 2 }],
      catalog,
    );
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error.message).toBe('value must be <= 1');
    w.step([
      {
        op: 'connect',
        from: { node: 'c1', port: 'out' },
        to: { node: 'filter1', port: 'resonance' },
      },
    ]);
    const g = generate(w.doc(), catalog);
    expect(g.hash).not.toBe('');
    const param = g.params.find(p => p.node === 'c1')!;
    expect(g.source).toContain(`const ${param.name} = param.f32({ default: 1, min: 0, max: 1,`);
  });

  it("a part's newer version with another range for a parameter takes a use's value along", () => {
    /** A part `p` (use `p1`) made of one module of `type` that plays into Out. */
    const work = (type: string) => {
      const blank = emptyDocument('t', 't');
      const probe = { id: 'm1', type, pos: { x: 0, y: 0 }, config: {}, values: {} };
      const [out] = catalog.outputs(probe);
      return applyIntents(
        blank,
        [
          { op: 'addNode', node: { id: 'm1', type } },
          { op: 'addNode', node: { id: 'out1', type: 'kit.out' } },
          {
            op: 'connect',
            from: { node: 'm1', port: out!.id },
            to: { node: 'out1', port: 'left' },
          },
          { op: 'makePart', ids: ['m1'], name: 'P', id: 'p', node: 'p1' },
        ],
        catalog,
      ).doc;
    };
    // The LFO's rate goes from 0 to 20, the sample player's from -16 to 16.
    const history = new History();
    let doc = work('den.lfo');
    const step = (intents: Intent[]) => {
      const r = commit(history, doc, intents, catalog);
      if (!r.ok) throw r.error;
      doc = r.doc;
    };
    step([{ op: 'setValue', node: 'p1', port: 'rate', value: 18 }]);
    step([{ op: 'replacePart', part: 'p', bundle: extractBundle(work('den.samplePlayer'), 'p') }]);
    expect(doc.nodes.p1!.values.rate).toBe(16);
    expect(errors(doc)).toEqual([]);
    const undone = history.undo(doc);
    if (!undone || 'error' in undone) throw new Error('undo failed');
    expect(undone.doc.nodes.p1!.values.rate).toBe(18);
  });
});
