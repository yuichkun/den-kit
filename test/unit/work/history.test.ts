// Undo steps and conflicts between people and the AI, on the work alone: a drag
// is one step, an AI request (its sub-agents included) is one step even when
// the person edits in between, undo restores exactly what was there, and an AI
// operation on something the person changed after the AI read the work fails
// and says what changed.
import { describe, expect, it } from 'vite-plus/test';
import { catalog } from '../../../src/sound/blocks/index.ts';
import { History, commit, type Author } from '../../../src/work/history.ts';
import type { Intent } from '../../../src/work/ops.ts';
import { emptyDocument, type PatchDocument } from '../../../src/work/schema.ts';
import { applyIntents } from '../../../src/work/ops.ts';
import { useModuleLimit } from '../../helpers/module-limit.ts';

const PERSON: Author = { kind: 'human' };
const lead: Author = { kind: 'ai-llm', take: 'rq1', trace: 'rq1' };
const member: Author = { kind: 'ai-llm', take: 'rq1', trace: 'rq1-m1' };

function work(setup: Intent[] = []) {
  const doc = applyIntents(
    emptyDocument('t', 't'),
    [
      { op: 'addNode', node: { id: 'osc1', type: 'den.oscillator' } },
      { op: 'addNode', node: { id: 'filter1', type: 'den.filter' } },
      { op: 'addNode', node: { id: 'out1', type: 'kit.out' } },
      ...setup,
    ],
    catalog,
  ).doc;
  const state = { doc, history: new History() };
  const edit = (
    intents: Intent[],
    author: Author,
    options: { group?: string; gesture?: string; seen?: number } = {},
  ) => {
    const r = commit(state.history, state.doc, intents, catalog, { author, ...options });
    if (r.ok) state.doc = r.doc;
    return r;
  };
  const undo = () => {
    const r = state.history.undo(state.doc, { catalog });
    if (r && 'doc' in r) state.doc = r.doc;
    return r;
  };
  const redo = () => {
    const r = state.history.redo(state.doc, { catalog });
    if (r) state.doc = r.doc;
    return r;
  };
  return { state, edit, undo, redo };
}
const value = (doc: PatchDocument, node: string, port: string) => doc.nodes[node]!.values[port];

describe('undo steps', () => {
  it.each([3, 4])('undoes and redoes interleaved edits at a module limit of %i', limit => {
    useModuleLimit(limit);
    const w = work();
    const start = w.state.doc;
    const group = { group: 'rq1' };
    expect(w.edit([{ op: 'removeNode', id: 'osc1' }], lead, group).ok).toBe(true);
    expect(w.edit([{ op: 'addNode', node: { id: 'level', type: 'kit.value' } }], PERSON).ok).toBe(
      true,
    );
    expect(w.edit([{ op: 'setName', name: 'Edited' }], lead, group).ok).toBe(true);
    const end = w.state.doc;
    const steps = limit === 3 ? 3 : 2;
    expect(w.state.history.size).toBe(steps);
    for (let i = 0; i < steps; i++) {
      expect(w.undo()).toHaveProperty('doc');
      expect(Object.keys(w.state.doc.nodes).length).toBeLessThanOrEqual(limit);
    }
    expect({ ...w.state.doc, revision: start.revision }).toEqual(start);
    for (let i = 0; i < steps; i++) {
      expect(w.redo()).toHaveProperty('doc');
      expect(Object.keys(w.state.doc.nodes).length).toBeLessThanOrEqual(limit);
    }
    expect({ ...w.state.doc, revision: end.revision }).toEqual(end);
  });

  it('undo restores exactly what was there, and redo exactly what was done', () => {
    const w = work();
    const before = structuredClone(w.state.doc);
    w.edit(
      [
        { op: 'addNode', node: { id: 'gain1', type: 'kit.gain' } },
        {
          op: 'connect',
          from: { node: 'osc1', port: 'out' },
          to: { node: 'filter1', port: 'input' },
        },
        { op: 'setValue', node: 'filter1', port: 'cutoff', value: 400 },
      ],
      PERSON,
    );
    const after = structuredClone(w.state.doc);
    w.undo();
    expect({ ...w.state.doc, revision: 0 }).toEqual({ ...before, revision: 0 });
    w.redo();
    expect({ ...w.state.doc, revision: 0 }).toEqual({ ...after, revision: 0 });
  });

  it('a drag is one step', () => {
    const w = work();
    for (const v of [100, 200, 300, 400])
      w.edit([{ op: 'setValue', node: 'filter1', port: 'cutoff', value: v }], PERSON, {
        gesture: 'drag-1',
      });
    expect(w.state.history.size).toBe(1);
    const start = value(w.state.doc, 'filter1', 'cutoff');
    w.undo();
    expect(value(w.state.doc, 'filter1', 'cutoff')).not.toBe(start);
    expect(w.state.history.size).toBe(0);
  });

  it('a drag stays one step when an AI request lands an edit in the middle of it', () => {
    const w = work();
    const start = value(w.state.doc, 'filter1', 'cutoff');
    w.edit([{ op: 'setValue', node: 'filter1', port: 'cutoff', value: 300 }], PERSON, {
      gesture: 'drag-1',
    });
    w.edit([{ op: 'setValue', node: 'filter1', port: 'resonance', value: 3 }], lead, {
      group: 'rq1',
    });
    w.edit([{ op: 'setValue', node: 'filter1', port: 'cutoff', value: 600 }], PERSON, {
      gesture: 'drag-1',
    });
    expect(w.state.history.entries().map(t => t.group ?? t.gesture)).toEqual(['rq1', 'drag-1']);
    // One undo takes the whole drag back; the request's edit stays a step of its own.
    w.undo();
    expect(value(w.state.doc, 'filter1', 'cutoff')).toBe(start);
    expect(value(w.state.doc, 'filter1', 'resonance')).toBe(3);
    // Another edit by the person in between ends the drag's step.
    w.edit([{ op: 'setValue', node: 'filter1', port: 'cutoff', value: 300 }], PERSON, {
      gesture: 'drag-2',
    });
    w.edit([{ op: 'setValue', node: 'osc1', port: 'frequency', value: 110 }], PERSON);
    w.edit([{ op: 'setValue', node: 'filter1', port: 'cutoff', value: 600 }], PERSON, {
      gesture: 'drag-2',
    });
    expect(w.state.history.size).toBe(4);
  });

  it('publishing uses the input but does not split a drag of its value', () => {
    const w = work();
    const binding = { node: 'filter1', port: 'cutoff' };
    const knob: Intent = { op: 'addNode', node: { id: 'dial', type: 'ui.knob', binding } };
    const seen = w.state.doc.revision;
    const cable: Intent = { op: 'connect', from: { node: 'osc1', port: 'out' }, to: binding };
    expect(w.edit([cable], PERSON).ok).toBe(true);
    expect(w.edit([{ op: 'disconnectInput', to: binding }], PERSON).ok).toBe(true);
    expect(w.edit([knob], lead, { seen })).toMatchObject({
      ok: false,
      error: { code: 'conflict' },
    });

    const read = w.state.doc.revision;
    const drag = (value: number) =>
      w.edit([{ op: 'setValue', ...binding, value }], PERSON, { gesture: 'cutoff' });
    expect(drag(300).ok).toBe(true);
    expect(w.edit([knob], lead, { group: 'rq1', seen: read }).ok).toBe(true);
    expect(drag(600).ok).toBe(true);
    expect(
      w.state.history
        .entries()
        .slice(-2)
        .map(t => t.group ?? t.gesture),
    ).toEqual(['rq1', 'cutoff']);
  });

  it('leaves the stack intact if replay would orphan a binding missing from the log', () => {
    const w = work();
    expect(w.edit([{ op: 'addNode', node: { id: 'drive', type: 'den.drive' } }], lead).ok).toBe(
      true,
    );
    const binding = { node: 'drive', port: 'gain' };
    const { doc } = applyIntents(
      w.state.doc,
      [{ op: 'addNode', node: { id: 'dial', type: 'ui.knob', binding } }],
      catalog,
    );
    const { history } = w.state;
    expect(history.undo(doc, { catalog })).toHaveProperty('error');
    expect(history.size).toBe(1);
    expect(history.canRedo).toBe(false);
    expect(doc.nodes.drive).toBeDefined();
  });

  it('a drag does not become one step across an AI edit of the same thing; undoing everything gives back the start', () => {
    const w = work();
    const start = value(w.state.doc, 'filter1', 'cutoff');
    w.edit([{ op: 'setValue', node: 'filter1', port: 'cutoff', value: 300 }], PERSON, {
      gesture: 'drag-1',
    });
    w.edit([{ op: 'setValue', node: 'filter1', port: 'cutoff', value: 450 }], lead, {
      group: 'rq1',
    });
    w.edit([{ op: 'setValue', node: 'filter1', port: 'cutoff', value: 600 }], PERSON, {
      gesture: 'drag-1',
    });
    expect(w.state.history.entries().map(t => t.group ?? t.gesture)).toEqual([
      'drag-1',
      'rq1',
      'drag-1',
    ]);
    while (w.state.history.size) w.undo();
    expect(value(w.state.doc, 'filter1', 'cutoff')).toBe(start);
  });

  it('an AI request is one step, its sub-agents included, even when the person edits in between', () => {
    const w = work();
    const before = structuredClone(w.state.doc);
    w.edit([{ op: 'setValue', node: 'filter1', port: 'cutoff', value: 900 }], lead, {
      group: 'rq1',
    });
    w.edit([{ op: 'setValue', node: 'osc1', port: 'frequency', value: 110 }], PERSON);
    w.edit([{ op: 'addNode', node: { id: 'gain1', type: 'kit.gain' } }], member, { group: 'rq1' });
    w.edit([{ op: 'setValue', node: 'filter1', port: 'resonance', value: 4 }], lead, {
      group: 'rq1',
    });
    // Two steps: the person's edit, and the whole request on top.
    expect(w.state.history.size).toBe(2);
    expect(w.state.history.peek()!.group).toBe('rq1');
    w.undo();
    expect(value(w.state.doc, 'filter1', 'cutoff')).toBe(value(before, 'filter1', 'cutoff'));
    expect(value(w.state.doc, 'filter1', 'resonance')).toBe(value(before, 'filter1', 'resonance'));
    expect(w.state.doc.nodes.gain1).toBeUndefined();
    // The person's own edit is still there: it is a step of its own.
    expect(value(w.state.doc, 'osc1', 'frequency')).toBe(110);
    w.undo();
    expect(value(w.state.doc, 'osc1', 'frequency')).toBe(value(before, 'osc1', 'frequency'));
  });

  it('undoing a request keeps what the person changed after the request touched it', () => {
    const w = work();
    w.edit([{ op: 'setValue', node: 'filter1', port: 'cutoff', value: 900 }], lead, {
      group: 'rq1',
    });
    w.edit([{ op: 'setValue', node: 'filter1', port: 'cutoff', value: 1234 }], PERSON);
    w.edit([{ op: 'setValue', node: 'filter1', port: 'resonance', value: 4 }], lead, {
      group: 'rq1',
    });
    const r = w.undo();
    expect(r && 'kept' in r ? r.kept.map(k => k.key) : null).toEqual(['node:filter1/value:cutoff']);
    expect(value(w.state.doc, 'filter1', 'cutoff')).toBe(1234);
  });

  it.each([
    { op: 'setValue', node: 'core1', port: 'resonance', value: 5 },
    { op: 'addNode', node: { id: 'extra', type: 'kit.part', part: 'core' } },
    { op: 'removeNode', id: 'core1' },
  ] satisfies Intent[])('keeps a new part and its wiring in order across a manual $op', edit => {
    const w = work();
    const request = { group: 'rq1' };
    w.edit(
      [
        {
          op: 'connect',
          from: { node: 'filter1', port: 'out' },
          to: { node: 'out1', port: 'left' },
        },
      ],
      PERSON,
    );
    const before = w.state.doc;
    expect(
      w.edit([{ op: 'makePart', ids: ['osc1', 'filter1'], name: 'Core' }], lead, request).ok,
    ).toBe(true);
    const made = w.state.doc;
    expect(w.edit([edit], PERSON).ok).toBe(true);
    const adjusted = w.state.doc;
    // Removing the last use removes the definition too.
    const next: Intent =
      edit.op === 'removeNode'
        ? { op: 'setName', name: 'Edited' }
        : { op: 'addNode', node: { id: 'core2', type: 'kit.part', part: 'core' } };
    expect(w.edit([next], lead, request).ok).toBe(true);
    const after = w.state.doc;
    for (const expected of [adjusted, made, before]) {
      expect(w.undo()).toHaveProperty('doc');
      expect({ ...w.state.doc, revision: expected.revision }).toEqual(expected);
    }
    for (const expected of [made, adjusted, after]) {
      expect(w.redo()).toHaveProperty('doc');
      expect({ ...w.state.doc, revision: expected.revision }).toEqual(expected);
    }
  });

  function envelopePart() {
    const w = work();
    w.edit(
      [
        { op: 'addNode', node: { id: 'env1', type: 'den.envelope' } },
        {
          op: 'connect',
          from: { node: 'env1', port: 'level' },
          to: { node: 'out1', port: 'left' },
        },
        { op: 'makePart', ids: ['env1'], name: 'Env' },
      ],
      PERSON,
    );
    return w;
  }

  it('undo and redo keep part defaults in step when a request and a drag turn different knobs', () => {
    const w = envelopePart();
    const drag = { gesture: 'release' };
    const request = { group: 'rq1' };
    w.edit([{ op: 'setValue', node: 'env1', port: 'release', value: 11 }], PERSON, drag);
    w.edit([{ op: 'setValue', node: 'env1', port: 'attack', value: 28 }], lead, request);
    w.edit([{ op: 'setValue', node: 'env1', port: 'release', value: 12 }], PERSON, drag);
    w.edit([{ op: 'addNode', node: { type: 'ui.meter' } }], lead, request);

    function knobs(doc: PatchDocument) {
      const { attack, release } = doc.nodes.env1!.values;
      const use = doc.nodes.env2!;
      return {
        attack,
        release,
        attackDefault: catalog.input(use, 'attack')?.default,
        releaseDefault: catalog.input(use, 'release')?.default,
      };
    }
    const edited = { attack: 28, release: 12, attackDefault: 28, releaseDefault: 12 };
    const restored = { ...edited, attack: 0.01, attackDefault: 0.01 };
    expect(knobs(w.state.doc)).toEqual(edited);
    const undo = w.state.history.undo(w.state.doc, { catalog });
    if (!undo || 'error' in undo) throw new Error(undo?.error ?? 'nothing to undo');
    expect({ kept: undo.kept.map(k => k.key), ...knobs(undo.doc) }).toEqual({
      kept: [],
      ...restored,
    });
    expect(knobs(w.state.doc)).toEqual(edited);
    const redo = w.state.history.redo(undo.doc, { catalog })!;
    expect(knobs(redo.doc)).toEqual(edited);
    expect(knobs(undo.doc)).toEqual(restored);
  });

  it('undo and redo of a request keep a use the person removed out of the patch', () => {
    const w = envelopePart();
    w.edit([{ op: 'addNode', node: { id: 'env3', type: 'kit.part', part: 'env' } }], PERSON);
    const request = { group: 'rq1' };
    w.edit([{ op: 'setValue', node: 'env1', port: 'attack', value: 28 }], lead, request);
    expect(catalog.input(w.state.doc.nodes.env3!, 'attack')?.default).toBe(28);
    w.edit([{ op: 'removeNode', id: 'env3' }], PERSON);
    w.edit([{ op: 'addNode', node: { type: 'ui.meter' } }], lead, request);
    const undo = w.state.history.undo(w.state.doc, { catalog });
    if (!undo || 'error' in undo) throw new Error(undo?.error ?? 'nothing to undo');
    expect(undo.kept).toEqual([]);
    expect(undo.doc.nodes.env3).toBeUndefined();
    expect(catalog.input(undo.doc.nodes.env2!, 'attack')?.default).toBe(0.01);
    const redo = w.state.history.redo(undo.doc, { catalog })!;
    expect(redo.doc.nodes.env3).toBeUndefined();
    expect(catalog.input(redo.doc.nodes.env2!, 'attack')?.default).toBe(28);
  });

  it('an edit that was undone no longer stands: undoing the request after it restores everything', () => {
    const w = work();
    const start = value(w.state.doc, 'filter1', 'cutoff');
    w.edit([{ op: 'setValue', node: 'filter1', port: 'cutoff', value: 1500 }], lead, {
      group: 'rq1',
    });
    w.edit([{ op: 'setValue', node: 'filter1', port: 'cutoff', value: 444 }], PERSON);
    w.undo(); // the person's edit
    expect(value(w.state.doc, 'filter1', 'cutoff')).toBe(1500);
    const r = w.undo(); // the request
    expect(r && 'kept' in r ? r.kept : null).toEqual([]);
    expect(value(w.state.doc, 'filter1', 'cutoff')).toBe(start);
  });

  it('undoing a request undoes every edit in it: an earlier step undoes afterwards as well', () => {
    const w = work();
    w.edit([{ op: 'setLabel', node: 'osc1', label: 'Mine' }], PERSON);
    w.edit([{ op: 'setLabel', node: 'osc1', label: 'AI one' }], lead, { group: 'rq1' });
    w.edit([{ op: 'setLabel', node: 'osc1', label: 'AI two' }], lead, { group: 'rq1' });
    w.undo();
    expect(w.state.doc.nodes.osc1!.label).toBe('Mine');
    // Both of the request's edits were taken back: nothing of it stands over the person's edit.
    w.undo();
    expect(w.state.doc.nodes.osc1!.label).toBeUndefined();
    // Redone, the request's edits stand again.
    w.redo();
    w.redo();
    expect(w.state.doc.nodes.osc1!.label).toBe('AI two');
  });

  it('undo, redo and undo again restore what was there: a redone edit taken back again no longer stands', () => {
    const w = work();
    w.edit([{ op: 'setLabel', node: 'osc1', label: 'AI' }], lead, { group: 'rq1' });
    w.edit([{ op: 'setLabel', node: 'osc1', label: 'Mine' }], PERSON);
    w.undo();
    w.undo();
    w.redo();
    w.redo();
    expect(w.state.doc.nodes.osc1!.label).toBe('Mine');
    w.undo();
    w.undo();
    expect(w.state.doc.nodes.osc1!.label).toBeUndefined();
  });

  it('the AI is told when the person took its edit back', () => {
    const w = work();
    const read = w.state.doc.revision;
    w.edit([{ op: 'setValue', node: 'filter1', port: 'cutoff', value: 1500 }], lead, {
      group: 'rq1',
      seen: read,
    });
    w.undo(); // the person undoes the AI's edit
    const again = w.edit([{ op: 'setValue', node: 'filter1', port: 'cutoff', value: 1600 }], lead, {
      group: 'rq1',
      seen: read,
    });
    expect(again.ok).toBe(false);
  });

  it('a request that is over does not take later steps of another request', () => {
    const w = work();
    w.edit([{ op: 'setValue', node: 'filter1', port: 'cutoff', value: 900 }], lead, {
      group: 'rq1',
    });
    w.edit(
      [{ op: 'setValue', node: 'filter1', port: 'resonance', value: 3 }],
      { kind: 'ai-llm', take: 'rq2' },
      {
        group: 'rq2',
      },
    );
    expect(w.state.history.size).toBe(2);
  });
});

describe('undoing every step gives back the work before the request', () => {
  const ai = (w: ReturnType<typeof work>, intents: Intent[]) =>
    expect(w.edit(intents, lead, { group: 'rq1' }).ok).toBe(true);
  const mine = (w: ReturnType<typeof work>, intents: Intent[]) =>
    expect(w.edit(intents, PERSON).ok).toBe(true);
  const snap = (doc: PatchDocument) => ({ ...structuredClone(doc), revision: 0 });
  // The AI edits, the person edits, the AI edits again: two steps, the request on top.
  // Undo one step at a time against what the work was, then redo everything and undo again.
  function check(first: Intent[], person: Intent[], second: Intent[], setup: Intent[] = []) {
    const w = work(setup);
    const before = snap(w.state.doc);
    ai(w, first);
    const afterFirst = snap(w.state.doc);
    mine(w, person);
    ai(w, second);
    const after = snap(w.state.doc);
    expect(w.state.history.size).toBe(2);
    expect(w.state.history.peek()!.group).toBe('rq1');
    // The request is taken back; the person's edit stays as they left it.
    expect(w.undo()).toHaveProperty('doc');
    const requestUndone = snap(w.state.doc);
    // The person's edit is taken back, and with it what it changed of the request.
    expect(w.undo()).toHaveProperty('doc');
    expect(snap(w.state.doc)).toEqual(before);
    expect(w.state.history.canUndo).toBe(false);
    w.redo();
    expect(snap(w.state.doc)).toEqual(requestUndone);
    w.redo();
    expect(snap(w.state.doc)).toEqual(after);
    w.undo();
    expect(snap(w.state.doc)).toEqual(requestUndone);
    w.undo();
    expect(snap(w.state.doc)).toEqual(before);
    return { before, afterFirst, requestUndone };
  }

  it('the same value', () => {
    const { requestUndone } = check(
      [{ op: 'setValue', node: 'filter1', port: 'cutoff', value: 1500 }],
      [{ op: 'setValue', node: 'filter1', port: 'cutoff', value: 444 }],
      [{ op: 'setValue', node: 'osc1', port: 'frequency', value: 110 }],
    );
    expect(value(requestUndone as PatchDocument, 'filter1', 'cutoff')).toBe(444);
  });

  it('another value', () => {
    const { before, requestUndone } = check(
      [{ op: 'setValue', node: 'filter1', port: 'cutoff', value: 1500 }],
      [{ op: 'setValue', node: 'osc1', port: 'frequency', value: 110 }],
      [{ op: 'setValue', node: 'filter1', port: 'resonance', value: 4 }],
    );
    expect(value(requestUndone as PatchDocument, 'filter1', 'cutoff')).toBe(
      value(before as PatchDocument, 'filter1', 'cutoff'),
    );
    expect(value(requestUndone as PatchDocument, 'osc1', 'frequency')).toBe(110);
  });

  it('a cable the person connects to a module the AI added', () => {
    const { requestUndone } = check(
      [
        { op: 'addNode', node: { id: 'gain1', type: 'kit.gain' } },
        { op: 'connect', from: { node: 'osc1', port: 'out' }, to: { node: 'gain1', port: 'in' } },
      ],
      [{ op: 'connect', from: { node: 'gain1', port: 'out' }, to: { node: 'out1', port: 'left' } }],
      [{ op: 'setValue', node: 'filter1', port: 'cutoff', value: 900 }],
    );
    expect(requestUndone.nodes.gain1).toBeDefined();
    expect(Object.values(requestUndone.edges).some(e => e.from.node === 'gain1')).toBe(true);
  });

  it.each(['another pad', 'a cable', 'a pad after an AI cable'])(
    'an XY pad and %s can use the same knobs independently',
    usage => {
      const bindings = { x: 'knob1', y: 'knob2' };
      const cable: Intent = {
        op: 'connect',
        from: { node: 'knob1', port: 'out' },
        to: { node: 'filter1', port: 'cutoff' },
      };
      const { requestUndone } = check(
        [
          { op: 'addNode', node: { id: 'aiPad', type: 'ui.xy' } },
          { op: 'setXYBindings', node: 'aiPad', bindings },
          ...(usage === 'a pad after an AI cable' ? [cable] : []),
        ],
        [usage === 'a cable' ? cable : { op: 'setXYBindings', node: 'myPad', bindings }],
        [{ op: 'setValue', node: 'gain1', port: 'gain', value: 0.2 }],
        [
          { op: 'addNode', node: { id: 'gain1', type: 'kit.gain' } },
          { op: 'addNode', node: { id: 'knob1', type: 'ui.knob' } },
          { op: 'addNode', node: { id: 'knob2', type: 'ui.knob' } },
          { op: 'addNode', node: { id: 'myPad', type: 'ui.xy' } },
        ],
      );
      expect(requestUndone.nodes.aiPad).toBeUndefined();
      if (usage !== 'a cable') expect(requestUndone.nodes.myPad?.xyBindings).toEqual(bindings);
      expect(Object.keys(requestUndone.edges)).toHaveLength(usage === 'a cable' ? 1 : 0);
    },
  );

  it.each(['a cable', 'linked knobs'])('keeps the person’s choice of %s for an XY pad', use => {
    const wired = use === 'a cable';
    const to = { node: 'filter1', port: 'resonance' };
    const cable: Intent = { op: 'connect', from: { node: 'pad1', port: 'x' }, to };
    const bindings = { x: 'knob1', y: 'knob2' };
    const link: Intent = { op: 'setXYBindings', node: 'pad1', bindings };
    const { requestUndone } = check(
      [wired ? { ...link, bindings: null } : { op: 'disconnectInput', to }],
      [wired ? cable : link],
      [{ op: 'setLabel', node: 'osc1', label: 'Saw' }],
      [
        { op: 'addNode', node: { id: 'knob1', type: 'ui.knob' } },
        { op: 'addNode', node: { id: 'knob2', type: 'ui.knob' } },
        { op: 'addNode', node: { id: 'pad1', type: 'ui.xy' } },
        wired ? link : cable,
      ],
    );
    expect(requestUndone.nodes.osc1?.label).toBeUndefined();
    expect(requestUndone.nodes.pad1?.xyBindings).toEqual(wired ? undefined : bindings);
    expect(Object.keys(requestUndone.edges)).toHaveLength(wired ? 1 : 0);
  });

  it.each(['hide', 'arrange and hide', 'unpublish'])(
    'restores the original layer after %s',
    action => {
      const panel = { x: 10, y: 10, w: 84, h: 96 };
      const binding = { node: 'filter1', port: 'resonance' };
      const remove: Intent = { op: 'removeNode', id: 'b' };
      const first: Intent[] = [];
      if (action === 'arrange and hide') first.push({ op: 'arrange', ids: ['a'], to: 'front' });
      first.push(action === 'unpublish' ? remove : { op: 'setPanel', node: 'b', panel: null });
      const { requestUndone } = check(
        first,
        [
          action === 'unpublish'
            ? { op: 'connect', from: { node: 'osc1', port: 'out' }, to: binding }
            : remove,
        ],
        [{ op: 'setLabel', node: 'osc1', label: 'Saw' }],
        ['a', 'b', 'c'].map(id => ({
          op: 'addNode',
          node: {
            id,
            type: 'ui.knob',
            panel,
            binding: id === 'b' && action === 'unpublish' ? binding : undefined,
          },
        })),
      );
      expect(requestUndone.ui.order).toEqual(['a', 'c']);
    },
  );

  const knob = (id: string): Intent => ({
    op: 'addNode',
    node: { id, type: 'ui.knob', panel: { x: 10, y: 10, w: 84, h: 96 } },
  });
  const shape = (id: string, hidden = false): Intent => ({
    op: 'addElement',
    element: { id, kind: 'shape', shape: 'rect', hidden, rect: { x: 10, y: 10, w: 84, h: 96 } },
  });

  it.each([
    { knobFirst: true, manual: true },
    { knobFirst: false, manual: true },
    { knobFirst: true, manual: false },
    { knobFirst: false, manual: false },
  ])(
    'keeps one layer when its ID is reused (knob first: $knobFirst, manual replacement: $manual)',
    ({ knobFirst, manual }) => {
      const move: Intent = { op: 'setRect', id: 'a', rect: { x: 20, y: 10, w: 84, h: 96 } };
      const first: Intent[] = [
        move,
        knobFirst ? { op: 'removeNode', id: 'a' } : { op: 'removeElement', id: 'a' },
      ];
      const replacement = knobFirst ? shape('a') : knob('a');
      if (!manual) first.push(replacement);
      const { requestUndone } = check(
        first,
        [manual ? replacement : move],
        [{ op: 'setLabel', node: 'osc1', label: 'Saw' }],
        [knobFirst ? knob('a') : shape('a', true), knob('b')],
      );
      expect(!!requestUndone.nodes.a).toBe(!knobFirst);
      expect(!!requestUndone.ui.elements.a).toBe(knobFirst);
      expect(requestUndone.ui.order).toEqual(['b', 'a']);
    },
  );

  it('restores unlisted decorations in their original drawing order', () => {
    const w = work([knob('a'), shape('b', true), shape('c')]);
    w.state.doc.ui.order = ['a'];
    mine(w, [{ op: 'removeElement', id: 'b' }]);
    expect(w.undo()).toHaveProperty('doc');
    mine(w, [{ op: 'updateElement', id: 'b', set: { hidden: null } }]);
    expect(w.state.doc.ui.order).toEqual(['a', 'b', 'c']);
  });

  it('records the layer when a rectangle first places a control', () => {
    const w = work([shape('a'), { op: 'addNode', node: { id: 'b', type: 'ui.knob' } }]);
    mine(w, [{ op: 'setRect', id: 'b', rect: { x: 10, y: 10, w: 84, h: 96 } }]);
    expect(w.state.doc.ui.order).toEqual(['a', 'b']);
    checkOrders(w, ['a', 'ab']);
  });

  it.each(['ac', 'ab', 'bc', 'ca', 'abc', 'a', 'b', 'c'])(
    'keeps the renamed knob above the layers restored after removing %s',
    removed => {
      const { requestUndone } = check(
        [knob('d')],
        [{ op: 'setLabel', node: 'd', label: 'Volume' }],
        [...removed].map((id, i) =>
          i === 0 ? { op: 'setPanel', node: id, panel: null } : { op: 'removeNode', id },
        ),
        ['a', 'b', 'c'].map(knob),
      );
      expect(requestUndone.ui.order).toEqual(['a', 'b', 'c', 'd']);
    },
  );

  it('restores an earlier layer under the control the person added', () => {
    const { requestUndone } = check(
      [{ op: 'removeNode', id: 'a' }],
      [knob('c')],
      [knob('d')],
      [knob('a'), knob('b')],
    );
    expect(requestUndone.ui.order).toEqual(['a', 'b', 'c']);
  });

  function checkOrders(w: ReturnType<typeof work>, layers: string[]) {
    const orders = layers.map(ids => [...ids]);
    for (let cycle = 0; cycle < 2; cycle++) {
      for (const order of orders.slice(0, -1).reverse()) {
        expect(w.undo()).toHaveProperty('doc');
        expect(w.state.doc.ui.order).toEqual(order);
      }
      for (const order of orders.slice(1)) {
        expect(w.redo()).toHaveProperty('doc');
        expect(w.state.doc.ui.order).toEqual(order);
      }
    }
  }

  it('keeps a restored layer in place across separate manual additions', () => {
    const w = work([knob('a'), knob('b')]);
    ai(w, [{ op: 'removeNode', id: 'a' }]);
    mine(w, [knob('c')]);
    mine(w, [knob('d')]);
    ai(w, [{ op: 'setLabel', node: 'osc1', label: 'Saw' }]);
    checkOrders(w, ['ab', 'abc', 'abcd', 'bcd']);
  });

  it.each(['a', 'b', 'c'])('remembers where %s was before two different deletions', id => {
    const w = work(['a', 'b', 'c'].map(knob));
    const other = id === 'b' ? 'a' : 'b';
    ai(w, [{ op: 'removeNode', id }]);
    mine(w, [knob('d')]);
    mine(w, [{ op: 'removeNode', id: other }]);
    ai(w, [{ op: 'setLabel', node: 'osc1', label: 'Saw' }]);
    const kept = 'abcd'.replace(other, '');
    checkOrders(w, ['abc', 'abcd', kept, kept.replace(id, '')]);
  });

  it('keeps a manual arrangement when undoing a separate rename', () => {
    const w = work(['a', 'b', 'c'].map(knob));
    ai(w, [knob('d')]);
    mine(w, [{ op: 'arrange', ids: ['a'], to: 'front' }]);
    mine(w, [{ op: 'setLabel', node: 'd', label: 'Volume' }]);
    ai(w, [{ op: 'setLabel', node: 'osc1', label: 'Saw' }]);
    checkOrders(w, ['abc', 'bca', 'bcda', 'bcda']);
  });

  it.each(['rename', 'move', 'remove hidden'])(
    'does not replay an undone arrangement when undoing an earlier manual %s',
    action => {
      const w = work(['a', 'b', 'c'].map(knob));
      ai(w, [{ op: 'arrange', ids: ['c'], to: 'back' }]);
      if (action === 'remove hidden') {
        ai(w, [{ op: 'setPanel', node: 'b', panel: null }]);
        mine(w, [{ op: 'removeNode', id: 'b' }]);
      } else if (action === 'move') {
        mine(w, [{ op: 'setRect', id: 'a', rect: { x: 30, y: 10, w: 84, h: 96 } }]);
      } else {
        mine(w, [{ op: 'setLabel', node: 'a', label: 'Manual' }]);
      }
      mine(w, [knob('d')]);
      if (action === 'remove hidden') {
        ai(w, [{ op: 'setLabel', node: 'osc1', label: 'Saw' }]);
        checkOrders(w, ['abc', 'ac', 'cad', 'cad']);
      } else {
        ai(w, [{ op: 'removeNode', id: 'b' }]);
        checkOrders(w, ['abc', 'abc', 'cabd', 'cad']);
      }
    },
  );

  it('keeps a patch-only pad published when the person links its axes', () => {
    const panel = { x: 10, y: 10, w: 84, h: 96 };
    const bindings = { x: 'knob1', y: 'knob2' };
    const { requestUndone } = check(
      [
        { op: 'setPatchOnly', node: 'pad1', patchOnly: false },
        { op: 'setPanel', node: 'pad1', panel },
      ],
      [{ op: 'setXYBindings', node: 'pad1', bindings }],
      [{ op: 'setLabel', node: 'osc1', label: 'Saw' }],
      [
        { op: 'addNode', node: { id: 'knob1', type: 'ui.knob', panel } },
        { op: 'addNode', node: { id: 'knob2', type: 'ui.knob', panel } },
        { op: 'addNode', node: { id: 'pad1', type: 'ui.xy', patchOnly: true } },
      ],
    );
    expect(requestUndone.nodes.pad1?.xyBindings).toEqual(bindings);
    expect(requestUndone.nodes.pad1?.patchOnly).toBeUndefined();
  });

  it('keeps a patch-only knob published when the person moves it on the plugin', () => {
    const panel = { x: 10, y: 10, w: 84, h: 96 };
    const rect = { ...panel, x: 200 };
    const { requestUndone } = check(
      [
        { op: 'setPatchOnly', node: 'knob1', patchOnly: false },
        { op: 'setPanel', node: 'knob1', panel },
      ],
      [{ op: 'setRect', id: 'knob1', rect }],
      [{ op: 'setValue', node: 'gain1', port: 'gain', value: 0.2 }],
      [
        { op: 'addNode', node: { id: 'gain1', type: 'kit.gain' } },
        { op: 'addNode', node: { id: 'knob1', type: 'ui.knob', patchOnly: true } },
      ],
    );
    expect(requestUndone.nodes.knob1?.panel).toEqual(rect);
    expect(requestUndone.nodes.knob1?.patchOnly).toBeUndefined();
  });

  it('keeps a request grouped when the person publishes an unchanged part parameter', () => {
    const binding = { node: 'tone1', port: 'resonance' };
    const { requestUndone } = check(
      [{ op: 'addParam', part: 'tone', node: 'lvl1', port: 'gain', id: 'level' }],
      [{ op: 'addNode', node: { id: 'knob1', type: 'ui.knob', binding } }],
      [{ op: 'setLabel', node: 'tone1', label: 'Filter' }],
      [
        { op: 'makePart', ids: ['osc1', 'filter1'], name: 'Tone' },
        { op: 'addNode', node: { id: 'lvl1', type: 'kit.gain', inside: 'tone' } },
      ],
    );
    expect(requestUndone.nodes.knob1?.binding).toEqual(binding);
    expect(catalog.input(requestUndone.nodes.tone1!, 'level')).toBeUndefined();
  });

  it('keeps a new part use after the change to its input type', () => {
    const w = work([
      { op: 'makePart', ids: ['filter1'], name: 'Tone' },
      { op: 'addNode', node: { id: 'amIn', type: 'kit.partIn', inside: 'tone', label: 'amount' } },
    ]);
    const before = snap(w.state.doc);
    ai(w, [{ op: 'setConfig', node: 'amIn', key: 'type', value: 'gate' }]);
    const edited = snap(w.state.doc);
    mine(w, [{ op: 'addNode', node: { id: 'tone2', type: 'kit.part', part: 'tone' } }]);
    const added = snap(w.state.doc);
    ai(w, [{ op: 'setLabel', node: 'osc1', label: 'Saw' }]);
    for (const expected of [added, edited, before]) {
      expect(w.undo()).toHaveProperty('doc');
      expect(snap(w.state.doc)).toEqual(expected);
    }
  });

  it.each([false, true])(
    'undoes both ends of a temporary connection (rename source: %s)',
    rename => {
      const w = work([{ op: 'addNode', node: { id: 'box1', type: 'kit.codebox' } }]);
      const before = snap(w.state.doc);
      const to = { node: 'box1', port: 'in' };
      ai(w, [
        { op: 'addNode', node: { id: 'source', type: rename ? 'ui.knob' : 'den.lfo' } },
        { op: 'connect', from: { node: 'source', port: 'out' }, to },
      ]);
      ai(w, [{ op: 'disconnectInput', to }]);
      ai(w, [
        {
          op: 'setCode',
          node: 'box1',
          code: 'x',
          ports: { inputs: [{ id: 'level', type: 'signal' }], outputs: [] },
        },
      ]);
      const binding = { node: 'box1', port: 'level' };
      mine(w, [{ op: 'addNode', node: { id: 'knob1', type: 'ui.knob', binding } }]);
      if (rename) mine(w, [{ op: 'setLabel', node: 'source', label: 'Manual' }]);
      ai(w, [{ op: 'setLabel', node: 'osc1', label: 'Saw' }]);
      const end = snap(w.state.doc);
      expect(w.undo()).toHaveProperty('doc');
      const renamed = snap(w.state.doc);
      if (rename) {
        expect(renamed.nodes.source?.label).toBe('Manual');
        expect(w.undo()).toHaveProperty('doc');
      }
      const kept = snap(w.state.doc);
      expect(kept.nodes.source).toBeUndefined();
      expect(kept.edges).toEqual({});
      expect(kept.nodes.knob1?.binding).toEqual(binding);
      expect(w.undo()).toHaveProperty('doc');
      expect(snap(w.state.doc)).toEqual(before);
      for (const expected of rename ? [kept, renamed, end] : [kept, end]) {
        w.redo();
        expect(snap(w.state.doc)).toEqual(expected);
      }
    },
  );

  it('a value the person sets on a module the AI added', () => {
    check(
      [{ op: 'addNode', node: { id: 'gain1', type: 'kit.gain' } }],
      [{ op: 'setValue', node: 'gain1', port: 'gain', value: 0.5 }],
      [{ op: 'setValue', node: 'gain1', port: 'gain', value: 0.2 }],
    );
  });

  it('a module the AI added and the person deleted', () => {
    const { requestUndone } = check(
      [{ op: 'addNode', node: { id: 'gain1', type: 'kit.gain' } }],
      [{ op: 'removeNode', id: 'gain1' }],
      [{ op: 'setValue', node: 'filter1', port: 'cutoff', value: 900 }],
    );
    expect(requestUndone.nodes.gain1).toBeUndefined();
  });

  it('several edits of the person, each a step of its own', () => {
    const w = work();
    const before = snap(w.state.doc);
    ai(w, [{ op: 'setValue', node: 'filter1', port: 'cutoff', value: 1500 }]);
    mine(w, [{ op: 'setValue', node: 'filter1', port: 'cutoff', value: 444 }]);
    mine(w, [{ op: 'setValue', node: 'filter1', port: 'cutoff', value: 555 }]);
    ai(w, [{ op: 'setValue', node: 'osc1', port: 'frequency', value: 110 }]);
    w.undo();
    expect(value(w.state.doc, 'filter1', 'cutoff')).toBe(555);
    w.undo();
    expect(value(w.state.doc, 'filter1', 'cutoff')).toBe(444);
    w.undo();
    expect(snap(w.state.doc)).toEqual(before);
  });

  it("several edits of the request to one thing, carried into the person's step, undo and redo together", () => {
    const w = work();
    mine(w, [{ op: 'setLabel', node: 'osc1', label: 'one' }]);
    const start = snap(w.state.doc);
    ai(w, [{ op: 'setLabel', node: 'osc1', label: 'two' }]);
    ai(w, [{ op: 'setLabel', node: 'osc1', label: 'three' }]);
    mine(w, [{ op: 'setLabel', node: 'osc1', label: 'four' }]);
    ai(w, [{ op: 'setValue', node: 'filter1', port: 'cutoff', value: 900 }]);
    const after = snap(w.state.doc);
    w.undo();
    expect(w.state.doc.nodes.osc1!.label).toBe('four');
    w.undo();
    expect(snap(w.state.doc)).toEqual(start);
    w.undo();
    expect(w.state.doc.nodes.osc1!.label).toBeUndefined();
    w.redo();
    expect(snap(w.state.doc)).toEqual(start);
    w.redo();
    w.redo();
    expect(snap(w.state.doc)).toEqual(after);
  });

  it('the AI is not told its taken-back edit stands once everything is undone', () => {
    const w = work();
    ai(w, [{ op: 'setValue', node: 'filter1', port: 'cutoff', value: 1500 }]);
    mine(w, [{ op: 'setValue', node: 'filter1', port: 'cutoff', value: 444 }]);
    ai(w, [{ op: 'setValue', node: 'osc1', port: 'frequency', value: 110 }]);
    w.undo();
    w.undo();
    // A new edit of the person, undone, gives back the start: nothing of the request stands.
    mine(w, [{ op: 'setValue', node: 'filter1', port: 'cutoff', value: 700 }]);
    const r = w.undo();
    expect(r && 'kept' in r ? r.kept : null).toEqual([]);
  });
});

describe('the AI never overwrites a change it has not seen', () => {
  it('an operation on something the person changed after the AI read the work fails and says what changed', () => {
    const w = work();
    const read = w.state.doc.revision;
    w.edit([{ op: 'setValue', node: 'filter1', port: 'cutoff', value: 1234 }], PERSON);
    const before = structuredClone(w.state.doc);
    const r = w.edit([{ op: 'setValue', node: 'filter1', port: 'cutoff', value: 500 }], lead, {
      group: 'rq1',
      seen: read,
    });
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.error.code).toBe('conflict');
    expect(r.error.message).toMatch(/module filter1 \(cutoff\)/);
    expect(r.error.message).toMatch(/after you read/);
    expect(w.state.doc).toEqual(before);
  });

  it('a removed module counts as changed for anything on it', () => {
    const w = work();
    const read = w.state.doc.revision;
    w.edit([{ op: 'removeNode', id: 'osc1' }], PERSON);
    w.edit([{ op: 'addNode', node: { id: 'osc1', type: 'den.oscillator' } }], PERSON);
    const r = w.edit([{ op: 'setValue', node: 'osc1', port: 'frequency', value: 50 }], lead, {
      seen: read,
    });
    expect(r.ok).toBe(false);
  });

  it('what the person did not touch, the AI may change; and after reading again, anything', () => {
    const w = work();
    const read = w.state.doc.revision;
    w.edit([{ op: 'setValue', node: 'filter1', port: 'cutoff', value: 1234 }], PERSON);
    expect(
      w.edit([{ op: 'setValue', node: 'filter1', port: 'resonance', value: 2 }], lead, {
        seen: read,
      }).ok,
    ).toBe(true);
    expect(
      w.edit([{ op: 'setValue', node: 'filter1', port: 'cutoff', value: 500 }], lead, {
        seen: w.state.doc.revision,
      }).ok,
    ).toBe(true);
  });

  it("an agent's own earlier changes are not news to it", () => {
    const w = work();
    const read = w.state.doc.revision;
    w.edit([{ op: 'setValue', node: 'filter1', port: 'cutoff', value: 700 }], lead, { seen: read });
    expect(
      w.edit([{ op: 'setValue', node: 'filter1', port: 'cutoff', value: 800 }], lead, {
        seen: read,
      }).ok,
    ).toBe(true);
  });
});
