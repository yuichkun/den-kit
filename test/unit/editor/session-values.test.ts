// How the session sends values to the engine and groups control gestures for undo and redo.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vite-plus/test';
import { KitSession } from '../../../src/editor/session.ts';
import { controlWriter } from '../../../src/editor/play.ts';
import { starter } from '../../../src/work/starters.ts';
import { catalog } from '../../../src/sound/blocks/index.ts';

function makeSession() {
  const set: Array<[string, number, boolean]> = [];
  const session = new KitSession({
    storage: null,
    createWorker: () =>
      ({
        postMessage() {},
        terminate() {},
        onmessage: null,
        onerror: null,
        onmessageerror: null,
      }) as never,
    engine: {
      setParam: (name: string, value: number, stepped = false) => set.push([name, value, stepped]),
      setAssets() {},
      unload() {},
      running: false,
    } as never,
  });
  session.replace(starter('bass', catalog), 'Bass', false);
  return { session, set };
}

describe('values sent to the engine', () => {
  it('a knob glides until its unit is a note, and then takes each value at once', () => {
    const { session, set } = makeSession();
    const add = session.commit([
      { op: 'addNode', node: { id: 'k1', type: 'ui.knob', config: { min: 36, max: 84 } } },
      { op: 'addNode', node: { id: 'm1', type: 'kit.mtof' } },
      { op: 'connect', from: { node: 'k1', port: 'out' }, to: { node: 'm1', port: 'note' } },
      { op: 'connect', from: { node: 'm1', port: 'out' }, to: { node: 'out1', port: 'right' } },
    ]);
    if (!add.ok) throw add.error;
    const turn = (value: number) => {
      set.length = 0;
      const r = session.commit([{ op: 'setValue', node: 'k1', port: 'value', value }]);
      if (!r.ok) throw r.error;
      return set.find(([name]) => name === 'k1_value');
    };
    expect(turn(48)).toEqual(['k1_value', 48, false]);
    const hash = session.generated.value.hash;
    set.length = 0;
    const unit = session.commit([{ op: 'setConfig', node: 'k1', key: 'unit', value: 'note' }]);
    if (!unit.ok) throw unit.error;
    // The same code, so nothing is compiled again: the values are sent again, now stepped.
    expect(session.generated.value.hash).toBe(hash);
    expect(set.find(([name]) => name === 'k1_value')).toEqual(['k1_value', 48, true]);
    expect(turn(60)).toEqual(['k1_value', 60, true]);
  });
});

describe('playing controls', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  function controls() {
    const { session, set } = makeSession();
    const result = session.commit([
      { op: 'addNode', node: { type: 'ui.button', id: 'hold' } },
      { op: 'addNode', node: { type: 'ui.knob', id: 'level' } },
      { op: 'connect', from: { node: 'hold', port: 'out' }, to: { node: 'gain1', port: 'gain' } },
    ]);
    if (!result.ok) throw result.error;
    return { session, set, write: controlWriter(session) };
  }

  it.each([1500, 1501, 10000])('keeps a %i ms press off through undo and redo', ms => {
    const { session, set, write } = controls();
    const start = session.history.size;
    write('hold', { value: true }, false);
    vi.advanceTimersByTime(ms);
    write('hold', { value: false }, false);
    write('hold', { value: false }, true);
    expect(session.history.size).toBe(start + 1);
    expect(session.undo()).not.toBeNull();
    expect(session.doc.value.nodes.hold!.values.value).toBe(false);
    expect(session.redo()).not.toBeNull();
    expect(session.doc.value.nodes.hold!.values.value).toBe(false);
    expect(set.filter(([key]) => key === 'hold_value').map(([, v]) => v)).toEqual([1, 0]);
  });

  it('keeps two widget presses separate even when the clock has not advanced', () => {
    const { session, write } = controls();
    const start = session.history.size;
    for (let i = 0; i < 2; i++) {
      write('hold', { value: true }, false);
      write('hold', { value: false }, true);
    }
    expect(session.history.size).toBe(start + 2);
  });

  it('keeps a published Button and knob in one gesture across a pause and an AI edit', () => {
    const { session } = makeSession();
    const result = session.commit([
      { op: 'addNode', node: { type: 'den.envelope', id: 'env' } },
      {
        op: 'addNode',
        node: { type: 'ui.button', id: 'hold', binding: { node: 'env', port: 'gate' } },
      },
      { op: 'addNode', node: { type: 'ui.knob', id: 'level' } },
    ]);
    if (!result.ok) throw result.error;
    const write = controlWriter(session);
    const before = session.doc.value.nodes.level!.values.value;
    write('hold', { value: 1 }, false, 'press', 'part1');
    expect(session.doc.value.nodes.env!.values.gate).toBe(true);
    session.commit([{ op: 'setName', name: 'Edited' }], {
      group: 'request',
      author: { kind: 'ai-llm', take: 'request' },
    });
    vi.advanceTimersByTime(2000);
    write('level', { value: 0.4 }, false, 'press', 'part1');
    write('hold', { value: 0 }, false, 'press', 'part1');
    expect(session.undo()?.author.kind).toBe('part');
    expect(session.doc.value.nodes.env!.values.gate).toBe(false);
    expect(session.doc.value.nodes.level!.values.value).toBe(before);
    expect(session.doc.value.name).toBe('Edited');
    expect(session.undo()?.group).toBe('request');
  });

  it('undoes a long press independently of a knob moved while holding it', () => {
    const { session, write } = controls();
    write('hold', { value: true }, false);
    write('level', { value: 0.2 }, false);
    vi.advanceTimersByTime(1501);
    write('level', { value: 0.8 }, true);
    write('hold', { value: false }, true);
    session.undo();
    expect(session.doc.value.nodes.hold!.values.value).toBe(false);
    expect(session.doc.value.nodes.level!.values.value).toBe(0.8);
    session.undo();
    expect(session.doc.value.nodes.level!.values.value).toBe(0.2);
  });

  it('keeps a Button off when someone else moves the same knob during a part’s press', () => {
    const { session, write } = controls();
    write('hold', { value: true }, false, 'press', 'part1');
    write('level', { value: 0.4 }, false, 'press', 'part1');
    write('level', { value: 0.8 }, true);
    write('hold', { value: false }, false, 'press', 'part1');
    expect(session.undo()?.author.kind).toBe('human');
    expect(session.doc.value.nodes.hold!.values.value).toBe(false);
    expect(session.doc.value.nodes.level!.values.value).toBe(0.4);
    expect(session.undo()?.author.kind).toBe('part');
    expect(session.doc.value.nodes.hold!.values.value).toBe(false);
    session.redo();
    expect(session.doc.value.nodes.hold!.values.value).toBe(false);
    session.redo();
    expect(session.doc.value.nodes.level!.values.value).toBe(0.8);
  });
});
