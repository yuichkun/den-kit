// What the patch view hands Vue Flow keeps its objects where their content did not change.
import { describe, expect, it } from 'vite-plus/test';
import { sameContent, steady, steadyList } from '../../../src/editor/steady.ts';

describe('sameContent', () => {
  it('compares values, arrays and plain objects by content', () => {
    expect(sameContent(1, 1)).toBe(true);
    expect(sameContent(Number.NaN, Number.NaN)).toBe(true);
    expect(sameContent('a', 'b')).toBe(false);
    expect(sameContent(['in', 'cutoff'], ['in', 'cutoff'])).toBe(true);
    expect(sameContent(['in'], ['in', 'cutoff'])).toBe(false);
    expect(sameContent({ a: [1, { b: 2 }] }, { a: [1, { b: 2 }] })).toBe(true);
    expect(sameContent({ a: 1 }, { a: 1, b: undefined })).toBe(false);
    expect(sameContent({ a: 1 }, [1])).toBe(false);
    expect(sameContent(null, {})).toBe(false);
  });

  it('compares other objects only by identity', () => {
    expect(sameContent(new Map(), new Map())).toBe(false);
    const m = new Map();
    expect(sameContent(m, m)).toBe(true);
  });
});

describe('steady', () => {
  it('keeps the object from before when nothing in it changed', () => {
    const before = { id: 'osc1', position: { x: 0, y: 12 }, data: { connected: ['frequency'] } };
    const after = { id: 'osc1', position: { x: 0, y: 12 }, data: { connected: ['frequency'] } };
    expect(steady(before, after)).toBe(before);
    expect(steady(undefined, after)).toBe(after);
  });

  it('keeps the fields that did not change when another one did', () => {
    const node = { id: 'osc1', values: { detune: 0 } };
    const before = { id: 'osc1', selected: false, position: { x: 0, y: 0 }, data: { node } };
    const after = {
      id: 'osc1',
      selected: true,
      position: { x: 0, y: 0 },
      data: { node: { id: 'osc1', values: { detune: 0 } } },
    };
    const kept = steady(before, after);
    expect(kept).not.toBe(before);
    expect(kept.selected).toBe(true);
    expect(kept.position).toBe(before.position);
    expect(kept.data).toBe(before.data);
  });

  it('goes no deeper than it is asked to', () => {
    const before = { data: { node: { values: { a: 1 }, config: { b: 2 } } } };
    const after = { data: { node: { values: { a: 3 }, config: { b: 2 } } } };
    const kept = steady(before, after);
    // The changed module is the new object itself, not a copy that mixes old and new.
    expect(kept.data.node).toBe(after.data.node);
  });
});

describe('steadyList', () => {
  const item = (id: string, value: number) => ({ id, data: { value, tags: [id] } });

  it('gives the same list back while no item changes', () => {
    const keep = steadyList();
    const first = keep([item('a', 1), item('b', 2)]);
    expect(keep([item('a', 1), item('b', 2)])).toBe(first);
  });

  it('keeps every unchanged item and takes the changed one', () => {
    const keep = steadyList();
    const first = keep([item('a', 1), item('b', 2), item('c', 3)]);
    const next = keep([item('a', 1), item('b', 5), item('c', 3)]);
    expect(next).not.toBe(first);
    expect(next[0]).toBe(first[0]);
    expect(next[1]!.data.value).toBe(5);
    expect(next[1]!.data.tags).toBe(first[1]!.data.tags);
    expect(next[2]).toBe(first[2]);
  });

  it('gives a new list when items come, go or change order', () => {
    const keep = steadyList();
    const first = keep([item('a', 1), item('b', 2)]);
    const fewer = keep([item('a', 1)]);
    expect(fewer).not.toBe(first);
    expect(fewer[0]).toBe(first[0]);
    const swapped = keep([item('b', 2), item('a', 1)]);
    expect(swapped).not.toBe(fewer);
    expect(swapped[1]).toBe(first[0]);
  });
});
