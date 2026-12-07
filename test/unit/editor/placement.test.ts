// Where an added or pasted module lands in the patch.
import { describe, expect, it } from 'vite-plus/test';
import { ADD_STEP, clearOffset, clearSpot, PASTE_STEP } from '../../../src/editor/placement.ts';
import { emptyDocument, type PatchDocument } from '../../../src/work/schema.ts';

function docWith(...nodes: { id: string; x: number; y: number; inside?: string }[]): PatchDocument {
  const doc = emptyDocument();
  for (const n of nodes)
    doc.nodes[n.id] = {
      id: n.id,
      type: 'den.oscillator',
      pos: { x: n.x, y: n.y },
      inside: n.inside,
    } as never;
  return doc;
}

describe('clearSpot', () => {
  it('keeps a free spot, and steps on while a module of the same part sits exactly there', () => {
    expect(clearSpot(docWith(), undefined, { x: 12, y: 24 })).toEqual({ x: 12, y: 24 });
    const doc = docWith(
      { id: 'a', x: 0, y: 0 },
      { id: 'b', x: 24, y: 24 },
      { id: 'c', x: 72, y: 72 },
    );
    expect(clearSpot(doc, undefined, { x: 0, y: 0 })).toEqual({ x: 48, y: 48 });
  });

  it('never comes back to a taken spot, however many modules were added there', () => {
    const doc = docWith();
    for (let i = 0; i < 7; i++) {
      const p = clearSpot(doc, undefined, { x: 852, y: 156 });
      doc.nodes[`osc${i}`] = { id: `osc${i}`, type: 'den.oscillator', pos: p } as never;
    }
    const places = Object.values(doc.nodes).map(n => `${n.pos.x},${n.pos.y}`);
    expect(new Set(places).size).toBe(7);
    expect(doc.nodes.osc6!.pos).toEqual({ x: 852 + 6 * ADD_STEP.x, y: 156 + 6 * ADD_STEP.y });
  });

  it('only looks at modules of the part it adds to', () => {
    const doc = docWith({ id: 'a', x: 0, y: 0, inside: 'part1' });
    expect(clearSpot(doc, undefined, { x: 0, y: 0 })).toEqual({ x: 0, y: 0 });
    expect(clearSpot(doc, 'part1', { x: 0, y: 0 })).toEqual(ADD_STEP);
  });
});

describe('clearOffset', () => {
  it('moves pasted modules together past every copy already there: the second paste lands at +80', () => {
    const doc = docWith({ id: 'f1', x: 732, y: 0 }, { id: 'o1', x: 500, y: 0 });
    const copied = [
      { x: 732, y: 0 },
      { x: 500, y: 0 },
    ];
    expect(clearOffset(doc, undefined, copied, PASTE_STEP, 1)).toEqual({ x: 40, y: 40 });
    doc.nodes.f2 = { id: 'f2', type: 'den.filter', pos: { x: 772, y: 40 } } as never;
    expect(clearOffset(doc, undefined, copied, PASTE_STEP, 1)).toEqual({ x: 80, y: 80 });
  });
});
