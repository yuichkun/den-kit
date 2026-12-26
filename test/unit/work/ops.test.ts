import { describe, expect, it } from 'vite-plus/test';
import { catalog } from '../../../src/sound/blocks/index.ts';
import {
  applyIntents,
  applyResolvedOps,
  droppedCables,
  invertAll,
  OpError,
  type Intent,
} from '../../../src/work/ops.ts';
import { emptyDocument, type PatchDocument } from '../../../src/work/schema.ts';
import { starter } from '../../../src/work/starters.ts';
import { extractBundle } from '../../../src/work/library.ts';
import { parseDocument, serializeDocument } from '../../../src/work/persistence.ts';
import { generate } from '../../../src/sound/codegen.ts';
import { validate } from '../../../src/work/validate.ts';
import { useModuleLimit } from '../../helpers/module-limit.ts';

const apply = (doc: PatchDocument, ...intents: Intent[]) => applyIntents(doc, intents, catalog);
const failure = (fn: () => unknown) => {
  try {
    fn();
  } catch (e) {
    if (e instanceof OpError) return e;
    throw e;
  }
  throw new Error('expected OpError');
};
const base = () =>
  apply(
    emptyDocument('t', 't'),
    { op: 'addNode', node: { id: 'osc1', type: 'den.oscillator' } },
    { op: 'addNode', node: { id: 'filter1', type: 'den.filter' } },
    { op: 'addNode', node: { id: 'out1', type: 'kit.out' } },
  ).doc;

describe('ops: rejection keeps the document untouched', () => {
  it('accepts edits up to the module limit and refuses the whole transaction above it', () => {
    useModuleLimit(3);
    const doc = base();
    const before = serializeDocument(doc);
    const add: Intent = { op: 'addNode', node: { id: 'level', type: 'kit.value' } };
    const error = failure(() => apply(doc, { op: 'setName', name: 'Changed' }, add));
    expect(error).toMatchObject({
      code: 'too-large',
      index: 1,
      message: 'A work holds at most 3 modules.',
    });
    expect(serializeDocument(doc)).toBe(before);
    const swap = apply(doc, add, { op: 'removeNode', id: 'osc1' });
    expect(Object.keys(swap.doc.nodes)).toEqual(['filter1', 'out1', 'level']);
    expect(applyResolvedOps(swap.doc, invertAll(swap.ops)).nodes).toEqual(doc.nodes);
    expect(failure(() => applyResolvedOps(doc, [swap.ops[0]!])).code).toBe('too-large');
  });

  it('counts modules inside parts, including copies created by unpacking a shared part', () => {
    useModuleLimit(5);
    const part = apply(base(), {
      op: 'makePart',
      ids: ['osc1', 'filter1'],
      id: 'tone',
      node: 'tone1',
    }).doc;
    const full = apply(part, {
      op: 'addNode',
      node: { id: 'tone2', type: 'kit.part', part: 'tone' },
    }).doc;
    expect(Object.keys(full.nodes)).toHaveLength(5);
    const before = serializeDocument(full);
    const bundle = extractBundle(full, 'tone');
    const larger = {
      ...bundle,
      nodes: { ...bundle.nodes, extra: { ...bundle.nodes.osc1!, id: 'extra' } },
    };
    for (const intent of [
      { op: 'makePart', ids: ['osc1'] },
      { op: 'detachPart', node: 'tone1' },
      { op: 'unpackPart', node: 'tone1' },
      { op: 'importPart', bundle },
      { op: 'replacePart', part: 'tone', bundle: larger },
    ] satisfies Intent[]) {
      expect(failure(() => apply(full, intent)).code).toBe('too-large');
      expect(serializeDocument(full)).toBe(before);
    }
    expect(
      Object.keys(apply(full, { op: 'replacePart', part: 'tone', bundle }).doc.nodes),
    ).toHaveLength(5);
    expect(Object.keys(apply(part, { op: 'unpackPart', node: 'tone1' }).doc.nodes)).toHaveLength(3);
  });

  it('keeps glide choices through copying and saving, prunes them when the unit changes, and refuses fixed inputs', () => {
    const knob = { type: 'ui.knob', id: 'k1', stepped: ['value'] };
    const doc = apply(base(), { op: 'addNode', node: knob }).doc;
    const copy = apply(doc, { op: 'addNode', node: { ...doc.nodes.k1!, id: 'k2' } }).doc;
    const read = parseDocument(serializeDocument(copy), catalog);
    expect(read.ok && read.doc.nodes.k2?.stepped).toEqual(['value']);
    for (const unit of ['note', 'st']) {
      const changed = apply(doc, { op: 'setConfig', node: 'k1', key: 'unit', value: unit });
      expect(changed.doc.nodes.k1!.stepped).toBeUndefined();
      expect(
        failure(() =>
          apply(changed.doc, { op: 'setGlide', node: 'k1', port: 'value', glide: false }),
        ).code,
      ).toBe('bad-glide');
    }
    const bad = parseDocument(
      { ...doc, nodes: { ...doc.nodes, k1: { ...doc.nodes.k1, stepped: ['value', 'missing'] } } },
      catalog,
    );
    expect(bad.ok && bad.report.some(i => i.code === 'dropped-glide')).toBe(true);
    expect(bad.ok && bad.doc.nodes.k1!.stepped).toEqual(['value']);
    const gate = apply(doc, {
      op: 'addNode',
      node: {
        id: 'g1',
        type: 'kit.codebox',
        ports: { inputs: [{ id: 'hit', type: 'gate' }], outputs: [] },
      },
    }).doc;
    expect(
      failure(() => apply(gate, { op: 'setGlide', node: 'g1', port: 'hit', glide: false })).code,
    ).toBe('bad-glide');
  });

  it('applies an internal glide choice to every use of a part', () => {
    const doc = apply(
      base(),
      { op: 'addNode', node: { type: 'kit.value', id: 'v1', stepped: ['value'] } },
      { op: 'connect', from: { node: 'v1', port: 'out' }, to: { node: 'out1', port: 'left' } },
      { op: 'makePart', ids: ['v1'], id: 'level', node: 'l1' },
      { op: 'addParam', part: 'level', node: 'v1', port: 'value', id: 'amount' },
      { op: 'addNode', node: { id: 'l2', type: 'kit.part', part: 'level' } },
    ).doc;
    const both = apply(doc, {
      op: 'connect',
      from: { node: 'l2', port: doc.parts.level!.outputs[0]!.id },
      to: { node: 'out1', port: 'right' },
    }).doc;
    expect(
      generate(both, catalog)
        .params.filter(p => p.port === 'value')
        .map(p => p.stepped),
    ).toEqual([true, true]);
    expect(
      failure(() => apply(both, { op: 'setGlide', node: 'l2', port: 'amount', glide: false })).code,
    ).toBe('bad-glide');
  });

  it('unknown node type', () => {
    const doc = base();
    const before = JSON.stringify(doc);
    const e = failure(() => apply(doc, { op: 'addNode', node: { type: 'den.nope' } }));
    expect(e.code).toBe('unknown-type');
    expect(JSON.stringify(doc)).toBe(before);
  });
  it('duplicate and invalid ids', () => {
    expect(
      failure(() => apply(base(), { op: 'addNode', node: { id: 'osc1', type: 'den.oscillator' } }))
        .code,
    ).toBe('duplicate-id');
    expect(
      failure(() => apply(base(), { op: 'addNode', node: { id: '1bad', type: 'den.oscillator' } }))
        .code,
    ).toBe('bad-id');
    expect(
      failure(() => apply(base(), { op: 'addNode', node: { id: 'a_b', type: 'den.oscillator' } }))
        .code,
    ).toBe('bad-id');
  });
  it('cables to missing nodes or ports name the valid choices', () => {
    const e1 = failure(() =>
      apply(base(), {
        op: 'connect',
        from: { node: 'ghost', port: 'out' },
        to: { node: 'filter1', port: 'input' },
      }),
    );
    expect(e1.code).toBe('unknown-node');
    expect(e1.hint).toContain('osc1');
    const e2 = failure(() =>
      apply(base(), {
        op: 'connect',
        from: { node: 'osc1', port: 'nope' },
        to: { node: 'filter1', port: 'input' },
      }),
    );
    expect(e2.code).toBe('unknown-port');
    expect(e2.hint).toContain('out');
    const e3 = failure(() =>
      apply(base(), {
        op: 'connect',
        from: { node: 'osc1', port: 'out' },
        to: { node: 'filter1', port: 'nope' },
      }),
    );
    expect(e3.hint).toContain('cutoff');
  });
  it('second driver needs replace', () => {
    let doc = apply(
      base(),
      { op: 'addNode', node: { id: 'osc2', type: 'den.oscillator' } },
      {
        op: 'connect',
        from: { node: 'osc1', port: 'out' },
        to: { node: 'filter1', port: 'input' },
      },
    ).doc;
    expect(
      failure(() =>
        apply(doc, {
          op: 'connect',
          from: { node: 'osc2', port: 'out' },
          to: { node: 'filter1', port: 'input' },
        }),
      ).code,
    ).toBe('input-taken');
    doc = apply(doc, {
      op: 'connect',
      from: { node: 'osc2', port: 'out' },
      to: { node: 'filter1', port: 'input' },
      replace: true,
    }).doc;
    expect(Object.values(doc.edges).filter(e => e.to.node === 'filter1')).toHaveLength(1);
    expect(Object.values(doc.edges)[0]!.from.node).toBe('osc2');
  });
  it('connect is idempotent', () => {
    const doc = apply(base(), {
      op: 'connect',
      from: { node: 'osc1', port: 'out' },
      to: { node: 'filter1', port: 'input' },
    }).doc;
    const again = apply(doc, {
      op: 'connect',
      from: { node: 'osc1', port: 'out' },
      to: { node: 'filter1', port: 'input' },
    });
    expect(again.ops).toEqual([]);
  });
  it('loops need History', () => {
    const doc = apply(
      base(),
      { op: 'addNode', node: { id: 'add1', type: 'kit.add' } },
      { op: 'addNode', node: { id: 'hist1', type: 'kit.history' } },
      { op: 'connect', from: { node: 'osc1', port: 'out' }, to: { node: 'add1', port: 'a' } },
      {
        op: 'connect',
        from: { node: 'add1', port: 'out' },
        to: { node: 'filter1', port: 'input' },
      },
    ).doc;
    const e = failure(() =>
      apply(doc, {
        op: 'connect',
        from: { node: 'filter1', port: 'out' },
        to: { node: 'add1', port: 'b' },
      }),
    );
    expect(e.code).toBe('cycle');
    expect(e.message).toContain('route it through a History node');
    expect(e.hint).toContain('History');
    expect(
      failure(() =>
        apply(doc, {
          op: 'connect',
          from: { node: 'add1', port: 'out' },
          to: { node: 'add1', port: 'b' },
        }),
      ).code,
    ).toBe('cycle');
    const ok = apply(
      doc,
      { op: 'connect', from: { node: 'filter1', port: 'out' }, to: { node: 'hist1', port: 'in' } },
      { op: 'connect', from: { node: 'hist1', port: 'out' }, to: { node: 'add1', port: 'b' } },
    );
    expect(Object.keys(ok.doc.edges)).toHaveLength(4);
  });
  it('NaN, Infinity and out-of-range values are refused; UI drags clamp', () => {
    const doc = base();
    for (const value of [NaN, Infinity, -Infinity])
      expect(
        failure(() => apply(doc, { op: 'setValue', node: 'filter1', port: 'cutoff', value })).code,
      ).toBe('bad-value');
    expect(
      failure(() => apply(doc, { op: 'setValue', node: 'filter1', port: 'cutoff', value: 50000 }))
        .code,
    ).toBe('out-of-range');
    expect(
      apply(doc, { op: 'setValue', node: 'filter1', port: 'cutoff', value: 50000, clamp: true }).doc
        .nodes.filter1!.values.cutoff,
    ).toBe(20000);
    expect(
      failure(() => apply(doc, { op: 'setValue', node: 'filter1', port: 'reset', value: 0.5 }))
        .code,
    ).toBe('bad-value');
    expect(
      failure(() =>
        apply(doc, { op: 'addNode', node: { type: 'den.filter', values: { cutoff: -5 } } }),
      ).code,
    ).toBe('bad-value');
  });
  it('bad config is refused with the valid keys', () => {
    expect(
      failure(() =>
        apply(base(), { op: 'setConfig', node: 'osc1', key: 'waveform', value: 'square' }),
      ).code,
    ).toBe('bad-config');
    const e = failure(() =>
      apply(base(), { op: 'setConfig', node: 'osc1', key: 'shape', value: 'saw' }),
    );
    expect(e.hint).toContain('waveform');
    expect(
      failure(() =>
        apply(base(), { op: 'addNode', node: { type: 'kit.voiceIn', config: { capacity: 99 } } }),
      ).code,
    ).toBe('bad-config');
  });
  it('rejects an invalid initial value for Sample & Hold and flags it in saved works', () => {
    const node = { id: 'sh1', type: 'den.sampleAndHold', config: { initial: 0.5 } };
    const { doc } = apply(base(), { op: 'addNode', node });
    for (const value of [-1 - Number.EPSILON, 1 + Number.EPSILON]) {
      const invalid = { ...node, config: { initial: value } };
      expect(failure(() => apply(base(), { op: 'addNode', node: invalid })).code).toBe(
        'bad-config',
      );
      const edit: Intent = { op: 'setConfig', node: node.id, key: 'initial', value };
      expect(failure(() => apply(doc, edit)).code).toBe('bad-config');
      expect(doc.nodes.sh1.config.initial).toBe(0.5);
      const read = parseDocument({ ...doc, nodes: { ...doc.nodes, sh1: invalid } }, catalog);
      if (!read.ok) throw new Error(read.error);
      expect(validate(read.doc, catalog).issues).toContainEqual({
        severity: 'error',
        code: 'bad-config',
        node: node.id,
        message: expect.stringContaining('initial'),
      });
    }
  });
  it('clears an optional setting, and undo restores its explicit value', () => {
    const doc = apply(base(), {
      op: 'addNode',
      node: { id: 'k1', type: 'ui.knob', config: { initial: 0.5 } },
    }).doc;
    const clear: Intent = { op: 'setConfig', node: 'k1', key: 'initial', value: null };
    const r = apply(doc, clear);
    expect(r.doc.nodes.k1!.config).not.toHaveProperty('initial');
    expect(apply(r.doc, clear).ops).toEqual([]);
    expect(applyResolvedOps(r.doc, invertAll(r.ops)).nodes.k1!.config.initial).toBe(0.5);
  });
  it('refuses to clear a setting with a default', () => {
    const doc = starter('bass', catalog);
    const error = failure(() =>
      apply(doc, { op: 'setConfig', node: 'voice1', key: 'capacity', value: null }),
    );
    expect(error.code).toBe('bad-config');
    expect(doc.nodes.voice1!.config.capacity).toBe(1);
  });
  it('a failing op rolls back the whole transaction', () => {
    const doc = base();
    const before = JSON.stringify(doc);
    const e = failure(() =>
      apply(
        doc,
        { op: 'addNode', node: { id: 'gain1', type: 'kit.gain' } },
        { op: 'connect', from: { node: 'osc1', port: 'out' }, to: { node: 'gain1', port: 'in' } },
        { op: 'setValue', node: 'gain1', port: 'gain', value: 99 },
      ),
    );
    expect(e.index).toBe(2);
    expect(JSON.stringify(doc)).toBe(before);
  });
  it('malformed intents are refused, not thrown as TypeErrors', () => {
    expect(failure(() => apply(base(), null as unknown as Intent)).code).toBe('bad-intent');
    expect(failure(() => apply(base(), { op: 'explode' } as unknown as Intent)).code).toBe(
      'bad-intent',
    );
    expect(failure(() => apply(base(), { op: 'connect' } as unknown as Intent)).code).toBe(
      'bad-intent',
    );
    expect(
      failure(() => apply(base(), { op: 'addNode', node: {} } as unknown as Intent)).code,
    ).toBe('bad-intent');
    expect(
      failure(() => apply(base(), { op: 'move', node: 'osc1', pos: { x: NaN, y: 0 } })).code,
    ).toBe('bad-value');
  });
  it('singletons', () => {
    expect(failure(() => apply(base(), { op: 'addNode', node: { type: 'kit.out' } })).code).toBe(
      'singleton',
    );
  });
  it('removing a node removes its cables; undo restores node, cables, values and panel', () => {
    let doc = apply(
      base(),
      {
        op: 'connect',
        from: { node: 'osc1', port: 'out' },
        to: { node: 'filter1', port: 'input' },
      },
      { op: 'connect', from: { node: 'filter1', port: 'out' }, to: { node: 'out1', port: 'left' } },
      { op: 'setValue', node: 'filter1', port: 'cutoff', value: 777 },
    ).doc;
    const before = doc;
    const r = apply(doc, { op: 'removeNode', id: 'filter1' });
    expect(Object.keys(r.doc.edges)).toHaveLength(0);
    doc = applyResolvedOps(r.doc, invertAll(r.ops));
    expect({ ...doc, revision: 0 }).toEqual({ ...before, revision: 0 });
  });
  it('config changes that remove ports drop the affected cables (and undo brings them back)', () => {
    let doc = apply(
      base(),
      { op: 'addNode', node: { id: 'mixer1', type: 'kit.mix', config: { channels: 4 } } },
      { op: 'connect', from: { node: 'osc1', port: 'out' }, to: { node: 'mixer1', port: 'in4' } },
    ).doc;
    const r = apply(doc, { op: 'setConfig', node: 'mixer1', key: 'channels', value: 2 });
    expect(Object.keys(r.doc.edges)).toHaveLength(0);
    doc = applyResolvedOps(r.doc, invertAll(r.ops));
    expect(Object.keys(doc.edges)).toHaveLength(1);
  });
  it('codebox port changes drop cables to vanished ports', () => {
    const doc = apply(
      base(),
      { op: 'addNode', node: { id: 'box1', type: 'kit.codebox', code: 'x' } },
      { op: 'connect', from: { node: 'osc1', port: 'out' }, to: { node: 'box1', port: 'in' } },
    ).doc;
    const r = apply(doc, {
      op: 'setCode',
      node: 'box1',
      code: 'y',
      ports: { inputs: [{ id: 'x', type: 'signal' }], outputs: [{ id: 'out', type: 'signal' }] },
    });
    expect(Object.keys(r.doc.edges)).toHaveLength(0);
    expect(
      failure(() =>
        apply(doc, {
          op: 'setCode',
          node: 'box1',
          code: 'y',
          ports: {
            inputs: [
              { id: 'a', type: 'signal' },
              { id: 'a', type: 'signal' },
            ],
            outputs: [],
          },
        }),
      ).code,
    ).toBe('bad-ports');
    expect(failure(() => apply(doc, { op: 'setCode', node: 'osc1', code: 'y' })).code).toBe(
      'not-codebox',
    );
  });
  describe('codebox ports: renamed, reordered, removed, added', () => {
    const sig = (...ids: string[]) => ids.map(id => ({ id, type: 'signal' as const }));
    /** osc1 → box1.in, knob1 (a plugin control) → box1.amt, box1.out → out1.left; amt is 0.3. */
    const patched = () =>
      apply(
        base(),
        {
          op: 'addNode',
          node: {
            id: 'box1',
            type: 'kit.codebox',
            code: 'x',
            ports: { inputs: sig('in', 'amt'), outputs: sig('out') },
          },
        },
        { op: 'addNode', node: { id: 'knob1', type: 'ui.knob' } },
        { op: 'setValue', node: 'box1', port: 'amt', value: 0.3 },
        { op: 'connect', from: { node: 'osc1', port: 'out' }, to: { node: 'box1', port: 'in' } },
        { op: 'connect', from: { node: 'knob1', port: 'out' }, to: { node: 'box1', port: 'amt' } },
        { op: 'connect', from: { node: 'box1', port: 'out' }, to: { node: 'out1', port: 'left' } },
      ).doc;
    const cables = (doc: PatchDocument) =>
      Object.values(doc.edges)
        .map(e => `${e.from.node}.${e.from.port}->${e.to.node}.${e.to.port}`)
        .sort();
    const all = ['box1.out->out1.left', 'knob1.out->box1.amt', 'osc1.out->box1.in'];
    /** Undo returns the work as it was (revision counts on). */
    const undone = (
      doc: PatchDocument,
      r: { doc: PatchDocument; ops: Parameters<typeof invertAll>[0] },
    ) =>
      expect({ ...applyResolvedOps(r.doc, invertAll(r.ops)), revision: 0 }).toEqual({
        ...doc,
        revision: 0,
      });

    it('a rename moves the cables, the control and the value to the new name, and undoes in one step', () => {
      const doc = patched();
      const r = apply(doc, {
        op: 'setCode',
        node: 'box1',
        code: 'y',
        ports: { inputs: sig('src', 'level'), outputs: sig('wet') },
        renames: { inputs: { in: 'src', amt: 'level' }, outputs: { out: 'wet' } },
      });
      expect(cables(r.doc)).toEqual([
        'box1.wet->out1.left',
        'knob1.out->box1.level',
        'osc1.out->box1.src',
      ]);
      expect(r.doc.nodes.box1!.values).toEqual({ src: 0, level: 0.3 });
      expect(validate(r.doc, catalog).issues.filter(i => i.severity === 'error')).toEqual([]);
      undone(doc, r);
    });
    it('names can be swapped', () => {
      const doc = patched();
      const r = apply(doc, {
        op: 'setCode',
        node: 'box1',
        code: 'x',
        ports: { inputs: sig('amt', 'in'), outputs: sig('out') },
        renames: { inputs: { in: 'amt', amt: 'in' } },
      });
      expect(cables(r.doc)).toEqual([
        'box1.out->out1.left',
        'knob1.out->box1.in',
        'osc1.out->box1.amt',
      ]);
      expect(r.doc.nodes.box1!.values.in).toBe(0.3);
      undone(doc, r);
      // Swapped in place, the declarations stay the same; the cables and values still move.
      const same = apply(doc, {
        op: 'setCode',
        node: 'box1',
        code: 'x',
        ports: { inputs: sig('in', 'amt'), outputs: sig('out') },
        renames: { inputs: { in: 'amt', amt: 'in' } },
      });
      expect(cables(same.doc)).toEqual(cables(r.doc));
      expect(same.doc.nodes.box1!.values.in).toBe(0.3);
      undone(doc, same);
    });
    it('reordering and adding keep every cable and value; a new input gets its default', () => {
      const doc = patched();
      const r = apply(doc, {
        op: 'setCode',
        node: 'box1',
        code: 'x',
        ports: { inputs: sig('amt', 'in', 'tone'), outputs: sig('out', 'side') },
      });
      expect(cables(r.doc)).toEqual(all);
      expect(r.doc.nodes.box1!.values).toEqual({ in: 0, amt: 0.3, tone: 0 });
      undone(doc, r);
    });
    it('removing a port drops its cables (and droppedCables names them); undo brings them back', () => {
      const doc = patched();
      const r = apply(doc, {
        op: 'setCode',
        node: 'box1',
        code: 'x',
        ports: { inputs: sig('in'), outputs: sig('out') },
      });
      expect(cables(r.doc)).toEqual(['box1.out->out1.left', 'osc1.out->box1.in']);
      expect(droppedCables(doc, r.doc, 'box1').map(e => e.from.node)).toEqual(['knob1']);
      undone(doc, r);
    });
    it('without renames, a new name is a port removed and another added', () => {
      const doc = patched();
      const r = apply(doc, {
        op: 'setCode',
        node: 'box1',
        code: 'x',
        ports: { inputs: sig('in', 'level'), outputs: sig('out') },
      });
      expect(cables(r.doc)).toEqual(['box1.out->out1.left', 'osc1.out->box1.in']);
      expect(r.doc.nodes.box1!.values.level).toBe(0);
    });
    it('a renamed input keeps its spread and the part parameter that shows it', () => {
      let doc = apply(
        base(),
        {
          op: 'addNode',
          node: {
            id: 'box1',
            type: 'kit.codebox',
            code: 'x',
            ports: { inputs: sig('in', 'amt'), outputs: sig('out') },
          },
        },
        { op: 'setValue', node: 'box1', port: 'amt', value: 0.3 },
        { op: 'setCount', node: 'box1', count: 2 },
        { op: 'setGlide', node: 'box1', port: 'amt', glide: false },
        { op: 'setSpread', node: 'box1', port: 'amt', spread: { kind: 'range', amount: 0.1 } },
      ).doc;
      const r = apply(doc, {
        op: 'setCode',
        node: 'box1',
        code: 'x',
        ports: { inputs: sig('in', 'level'), outputs: sig('out') },
        renames: { inputs: { amt: 'level' } },
      });
      expect(r.doc.nodes.box1!.stepped).toEqual(['level']);
      expect(r.doc.nodes.box1!.spread).toEqual({ level: { kind: 'range', amount: 0.1 } });
      undone(doc, r);

      doc = apply(
        doc,
        { op: 'setCount', node: 'box1', count: 1 },
        { op: 'makePart', ids: ['box1'], id: 'fx', node: 'fx1' },
        { op: 'addParam', part: 'fx', node: 'box1', port: 'amt' },
      ).doc;
      const before = doc.parts.fx!.params;
      expect(before).toHaveLength(1);
      const p = apply(doc, {
        op: 'setCode',
        node: 'box1',
        code: 'x',
        ports: { inputs: sig('in', 'level'), outputs: sig('out') },
        renames: { inputs: { amt: 'level' } },
      });
      expect(p.doc.parts.fx!.params).toEqual([{ ...before[0]!, port: 'level' }]);
      undone(doc, p);
    });
    it('renames that do not fit are refused whole', () => {
      const doc = patched();
      const ports = { inputs: sig('src', 'amt'), outputs: sig('out') };
      for (const renames of [
        { inputs: { nope: 'src' } },
        { inputs: { in: 'missing' } },
        { inputs: { in: 'amt' } },
        { inputs: { in: 'src', amt: 'src' } },
        { inputs: 'in' },
      ])
        expect(
          failure(() =>
            apply(doc, {
              op: 'setCode',
              node: 'box1',
              code: 'x',
              ports,
              renames: renames as never,
            }),
          ).code,
        ).toBe('bad-ports');
      expect(
        failure(() =>
          apply(doc, {
            op: 'setCode',
            node: 'box1',
            code: 'x',
            renames: { inputs: { in: 'src' } },
          }),
        ).code,
      ).toBe('bad-ports');
    });
  });
  it('only widgets can be placed on the panel', () => {
    expect(
      failure(() =>
        apply(base(), { op: 'setPanel', node: 'osc1', panel: { x: 0, y: 0, w: 10, h: 10 } }),
      ).code,
    ).toBe('not-widget');
    const doc = apply(base(), { op: 'addNode', node: { id: 'knob1', type: 'ui.knob' } }).doc;
    expect(
      apply(doc, { op: 'setPanel', node: 'knob1', panel: { x: 1, y: 2, w: 60, h: 80 } }).doc.nodes
        .knob1!.panel,
    ).toEqual({ x: 1, y: 2, w: 60, h: 80 });
    expect(
      failure(() =>
        apply(doc, { op: 'setPanel', node: 'knob1', panel: { x: 1, y: 2, w: 0, h: 80 } }),
      ).code,
    ).toBe('bad-panel');
  });
});

describe('property: random edits always invert exactly and never throw anything but OpError', () => {
  it('10k seeded steps', () => {
    let seed = 42;
    const rand = () => (seed = (Math.imul(seed, 1103515245) + 12345) >>> 0) / 2 ** 32;
    const pick = <T>(xs: readonly T[]) => xs[Math.floor(rand() * xs.length)]!;
    const types = catalog
      .list()
      .filter(d => !d.singleton)
      .map(d => d.type);
    let doc = starter('pad', catalog);
    let applied = 0;
    for (let step = 0; step < 10000; step++) {
      if (!Object.keys(doc.nodes).length) doc = starter('pad', catalog);
      const nodes = Object.values(doc.nodes);
      const node = pick(nodes);
      const other = pick(nodes);
      const outs = catalog.outputs(other),
        ins = catalog.inputs(node);
      const parts = Object.keys(doc.parts);
      const intent: Intent = pick([
        () => ({
          op: 'addNode',
          node: { type: pick(types), pos: { x: rand() * 1000, y: rand() * 1000 } },
        }),
        // Parts: made from a few modules, unpacked, detached, used again, edited inside.
        () => ({
          op: 'makePart',
          ids: [node.id, other.id, pick(nodes).id].slice(0, 1 + Math.floor(rand() * 3)),
        }),
        () => ({ op: 'unpackPart', node: node.id }),
        () => ({ op: 'detachPart', node: node.id }),
        () => ({
          op: 'addNode',
          node: {
            type: rand() < 0.5 ? 'kit.part' : pick(types),
            part: parts.length ? pick(parts) : 'nope',
            inside: parts.length && rand() < 0.7 ? pick(parts) : undefined,
            pos: { x: 0, y: 0 },
          },
        }),
        () => ({
          op: 'addParam',
          part: parts.length ? pick(parts) : 'nope',
          node: node.id,
          port: ins.length ? pick(ins).id : 'x',
        }),
        () => ({
          op: 'removeParam',
          part: parts.length ? pick(parts) : 'nope',
          id: ins.length ? pick(ins).id : 'x',
        }),
        () => ({ op: 'removeNode', id: node.id }),
        () => ({
          op: 'connect',
          from: { node: other.id, port: outs.length ? pick(outs).id : 'out' },
          to: { node: node.id, port: ins.length ? pick(ins).id : 'in' },
          replace: rand() < 0.5,
        }),
        () => ({ op: 'disconnect', id: pick(Object.keys(doc.edges).concat('e999')) }),
        () => ({
          op: 'setValue',
          node: node.id,
          port: ins.length ? pick(ins).id : 'x',
          value: rand() < 0.1 ? NaN : (rand() - 0.5) * 100,
          clamp: rand() < 0.5,
        }),
        () => ({ op: 'move', node: node.id, pos: { x: rand() * 100, y: rand() * 100 } }),
        () => ({
          op: 'setConfig',
          node: node.id,
          key: catalog.find(node.type)?.config[0]?.id ?? 'x',
          value: pick(['saw', 'sine', 2, 4, true, 'poly']),
        }),
      ] as Array<() => Intent>)();
      try {
        const r = applyIntents(doc, [intent], catalog);
        const back = applyResolvedOps(r.doc, invertAll(r.ops));
        expect({ ...back, revision: 0 }).toEqual({ ...doc, revision: 0 });
        expect(r.doc.revision).toBe(doc.revision + 1);
        doc = r.doc;
        applied++;
        validate(doc, catalog);
      } catch (error) {
        if (!(error instanceof OpError)) throw error;
      }
      if (Object.keys(doc.nodes).length > 120) doc = starter('pad', catalog);
    }
    expect(applied).toBeGreaterThan(3000);
  }, 30_000);
});
