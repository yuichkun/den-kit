// The session sends a knob's new value to the engine, saying whether it takes the value at once (a gate, a pitch
// in steps) or glides to it, also when only a knob's unit changed and the code stayed the same.
import { describe, expect, it } from 'vite-plus/test';
import { KitSession } from '../../../src/editor/session.ts';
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
