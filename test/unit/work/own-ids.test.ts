// Ids that every JavaScript object has (constructor, toString…) name nothing in a work:
// an operation that names one is refused like any other unknown id, says which, and
// leaves the work and its history as they were. A part named after one gets another id.
import { describe, expect, it } from 'vite-plus/test';
import { catalog } from '../../../src/sound/blocks/index.ts';
import { History, commit } from '../../../src/work/history.ts';
import { applyIntents, type Intent } from '../../../src/work/ops.ts';
import { partIdFor } from '../../../src/work/parts.ts';
import type { PatchDocument } from '../../../src/work/schema.ts';
import { starter } from '../../../src/work/starters.ts';

const HASH = `sha256-${'d'.repeat(64)}`;
const IDS = ['constructor', 'toString', 'valueOf', 'hasOwnProperty', '__proto__'];

/** The bass starter with two knobs, a text, a group and a picture on the plugin, and a part. */
function base(): PatchDocument {
  return applyIntents(
    starter('bass', catalog),
    [
      {
        op: 'addNode',
        node: { id: 'knob1', type: 'ui.knob', panel: { x: 10, y: 10, w: 80, h: 90 } },
      },
      {
        op: 'addElement',
        element: {
          id: 'title1',
          kind: 'text',
          text: 'Bass',
          rect: { x: 10, y: 120, w: 100, h: 20 },
        },
      },
      { op: 'group', ids: ['knob1', 'title1'], id: 'g1' },
      {
        op: 'addAsset',
        asset: { id: 'assets/dot.png', name: 'dot.png', mime: 'image/png', bytes: 10, hash: HASH },
      },
      { op: 'addNode', node: { id: 'osc9', type: 'den.oscillator' } },
      { op: 'addNode', node: { id: 'gain9', type: 'kit.gain' } },
      { op: 'connect', from: { node: 'osc9', port: 'out' }, to: { node: 'gain9', port: 'in' } },
      { op: 'makePart', ids: ['osc9', 'gain9'], name: 'Tone', id: 'tone', node: 'tone1' },
    ],
    catalog,
  ).doc;
}

const rect = { x: 0, y: 0, w: 10, h: 10 };
/** An operation that names `id`, the code of its refusal, and what the refusal says (default: the id). */
const CASES: Array<[string, (id: string) => Intent, string, string?]> = [
  ['removeNode', id => ({ op: 'removeNode', id }), 'unknown-node'],
  ['disconnect', id => ({ op: 'disconnect', id }), 'unknown-edge'],
  ['setValue', id => ({ op: 'setValue', node: id, port: 'freq', value: 1 }), 'unknown-node'],
  ['move', id => ({ op: 'move', node: id, pos: { x: 1, y: 2 } }), 'unknown-node'],
  ['setLabel', id => ({ op: 'setLabel', node: id, label: 'x' }), 'unknown-node'],
  ['setCount', id => ({ op: 'setCount', node: id, count: 2 }), 'unknown-node'],
  ['setRect', id => ({ op: 'setRect', id, rect }), 'unknown-id'],
  ['removeElement', id => ({ op: 'removeElement', id }), 'unknown-element'],
  ['updateElement', id => ({ op: 'updateElement', id, set: { text: 'x' } }), 'unknown-element'],
  ['ungroup', id => ({ op: 'ungroup', id }), 'unknown-id'],
  ['removeAsset', id => ({ op: 'removeAsset', id }), 'unknown-asset'],
  ['updateAsset', id => ({ op: 'updateAsset', id, set: { name: 'x' } }), 'unknown-asset'],
  [
    'replaceAsset',
    id => ({ op: 'replaceAsset', id, contents: { hash: HASH, bytes: 4 } }),
    'unknown-asset',
  ],
  [
    'a picture used for the background',
    id => ({ op: 'setLook', look: { background: [{ kind: 'image', asset: id, fit: 'cover' }] } }),
    'bad-asset',
    'must be the path of an asset',
  ],
  ['updatePart', id => ({ op: 'updatePart', part: id, name: 'x' }), 'unknown-part'],
  ['unpackPart', id => ({ op: 'unpackPart', node: id }), 'unknown-node'],
  ['detachPart', id => ({ op: 'detachPart', node: id }), 'unknown-node'],
  ['addParam', id => ({ op: 'addParam', part: 'tone', node: id, port: 'freq' }), 'unknown-node'],
  ['makePart', id => ({ op: 'makePart', ids: [id] }), 'unknown-node'],
  [
    'addNode inside a part',
    id => ({ op: 'addNode', node: { type: 'den.lfo', inside: id } }),
    'unknown-part',
  ],
  [
    'addNode of a part',
    id => ({ op: 'addNode', node: { type: 'kit.part', part: id } }),
    'unknown-part',
  ],
  [
    'addElement of a kind',
    // Not a kind the type allows: the refusal is what is checked.
    id => ({ op: 'addElement', element: { kind: id, rect } }) as unknown as Intent,
    'bad-value',
    'element kind must be one of',
  ],
  [
    'a text bound to a control',
    id => ({ op: 'addElement', element: { kind: 'text', bind: id, rect } }),
    'unknown-node',
  ],
];

describe('ids every object has name nothing in a work', () => {
  for (const [name, make, code, says] of CASES)
    it(`${name}: refused as unknown, the work and its history as they were`, () => {
      const doc = base();
      const before = JSON.stringify(doc);
      const history = new History();
      for (const id of IDS) {
        const r = commit(history, doc, [make(id)], catalog);
        expect(r.ok, id).toBe(false);
        if (r.ok) continue;
        // "__proto__" is not shaped like an id at all, so a check of the shape may refuse it first.
        if (id !== '__proto__') expect(r.error.code, id).toBe(code);
        expect(r.error.message, id).toContain(says ?? `"${id}`);
      }
      expect(JSON.stringify(doc)).toBe(before);
      expect(history.canUndo).toBe(false);
    });

  it('a part named after one gets another id', () => {
    expect(partIdFor({ parts: {} }, 'Constructor')).toBe('constructor2');
    expect(partIdFor({ parts: {} }, 'to string')).toBe('toString2');
    const r = commit(
      new History(),
      base(),
      [{ op: 'makePart', ids: ['osc1'], name: 'Constructor' }],
      catalog,
    );
    expect(r.ok).toBe(true);
    if (r.ok) expect(Object.keys(r.doc.parts)).toContain('constructor2');
  });
});
