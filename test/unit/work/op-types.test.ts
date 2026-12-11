// Values of the wrong type are refused as a whole with a reason, never turned into text
// such as "[object Object]" or "undefined" in the work; null and "" still clear what the
// operation says they clear; an edit that changes nothing records no undo step; and
// disconnectInput frees the one input it names.
import { describe, expect, it } from 'vite-plus/test';
import { catalog } from '../../../src/sound/blocks/index.ts';
import { History, commit } from '../../../src/work/history.ts';
import { applyIntents, type Intent } from '../../../src/work/ops.ts';
import { edgesInto, type PatchDocument } from '../../../src/work/schema.ts';
import { starter } from '../../../src/work/starters.ts';

const HASH = `sha256-${'d'.repeat(64)}`;

/** The bass starter with a knob and a text on the plugin, a picture, a comment and a part. */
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
      {
        op: 'addAsset',
        asset: { id: 'assets/dot.png', name: 'dot.png', mime: 'image/png', bytes: 10, hash: HASH },
      },
      { op: 'addNode', node: { id: 'note1', type: 'kit.comment', text: 'Turn this' } },
      { op: 'addNode', node: { id: 'osc9', type: 'den.oscillator' } },
      { op: 'addNode', node: { id: 'gain9', type: 'kit.gain' } },
      { op: 'connect', from: { node: 'osc9', port: 'out' }, to: { node: 'gain9', port: 'in' } },
      { op: 'makePart', ids: ['osc9', 'gain9'], name: 'Tone', id: 'tone', node: 'tone1' },
    ],
    catalog,
  ).doc;
}

const bad = (intent: unknown) => intent as Intent;
/** An operation with a value that does not fit, the code of its refusal and words of its reason. */
const REFUSED: Array<[string, Intent, string, string]> = [
  ['group with ids that are not a list', bad({ op: 'group', ids: {} }), 'bad-intent', 'ids'],
  ['group with a number for ids', bad({ op: 'group', ids: 1 }), 'bad-intent', 'ids'],
  [
    'updateElement with text for locked',
    { op: 'updateElement', id: 'title1', set: { locked: 'yes' } },
    'bad-value',
    'locked must be true or false',
  ],
  [
    'updateElement with a number for locked',
    { op: 'updateElement', id: 'title1', set: { locked: 1 } },
    'bad-value',
    'locked must be true or false',
  ],
  [
    'updateElement with text for hidden',
    { op: 'updateElement', id: 'title1', set: { hidden: 'true' } },
    'bad-value',
    'hidden must be true or false',
  ],
  ['setText without text', bad({ op: 'setText', node: 'note1' }), 'bad-intent', 'text'],
  ['setText with an object', bad({ op: 'setText', node: 'note1', text: {} }), 'bad-intent', 'text'],
  ['setText with null', bad({ op: 'setText', node: 'note1', text: null }), 'bad-intent', 'text'],
  [
    'setLabel with an object',
    bad({ op: 'setLabel', node: 'osc1', label: {} }),
    'bad-intent',
    'label',
  ],
  [
    'setLabel with a number',
    bad({ op: 'setLabel', node: 'osc1', label: 1 }),
    'bad-intent',
    'label',
  ],
  ['setLabel with true', bad({ op: 'setLabel', node: 'osc1', label: true }), 'bad-intent', 'label'],
  [
    'addNode with a label that is not text',
    bad({ op: 'addNode', node: { type: 'den.lfo', label: {} } }),
    'bad-intent',
    'label',
  ],
  [
    'setNetwork with a reason that is not text',
    bad({ op: 'setNetwork', network: [{ origin: 'https://a.example', reason: {} }] }),
    'bad-intent',
    'Say why',
  ],
  [
    'updatePart with a name that is not text',
    bad({ op: 'updatePart', part: 'tone', name: {} }),
    'bad-value',
    'name',
  ],
  [
    'updatePart with a number for a name',
    bad({ op: 'updatePart', part: 'tone', name: 1 }),
    'bad-value',
    'name',
  ],
  [
    'updatePart with a description that is not text',
    bad({ op: 'updatePart', part: 'tone', doc: {} }),
    'bad-value',
    'description',
  ],
  [
    'updateAsset renamed to null',
    bad({ op: 'updateAsset', id: 'assets/dot.png', set: { name: null } }),
    'bad-value',
    'name',
  ],
  [
    'updateAsset renamed to true',
    bad({ op: 'updateAsset', id: 'assets/dot.png', set: { name: true } }),
    'bad-value',
    'name',
  ],
  [
    'updateAsset without set',
    bad({ op: 'updateAsset', id: 'assets/dot.png', set: 5 }),
    'bad-intent',
    'set',
  ],
  [
    'disconnectInput without a port',
    bad({ op: 'disconnectInput', to: { node: 'filter1' } }),
    'bad-intent',
    'port',
  ],
  [
    'disconnectInput with a number for a port',
    bad({ op: 'disconnectInput', to: { node: 'filter1', port: 1 } }),
    'bad-intent',
    'port',
  ],
  [
    'disconnectInput of an input the module does not have',
    bad({ op: 'disconnectInput', to: { node: 'filter1', port: 'nope' } }),
    'unknown-port',
    'no input "nope"',
  ],
];

describe('values of the wrong type are refused', () => {
  for (const [name, intent, code, words] of REFUSED)
    it(`${name}: refused with a reason, the work and its history as they were`, () => {
      const doc = base();
      const before = JSON.stringify(doc);
      const history = new History();
      // Alone, and between edits that fit: the whole batch is refused.
      for (const intents of [
        [intent],
        [
          { op: 'move', node: 'osc1', pos: { x: 1, y: 2 } } as Intent,
          intent,
          { op: 'setName', name: 'Never' } as Intent,
        ],
      ]) {
        const r = commit(history, doc, intents, catalog);
        expect(r.ok).toBe(false);
        if (r.ok) continue;
        expect(r.error.code).toBe(code);
        expect(r.error.message).toContain(words);
      }
      expect(JSON.stringify(doc)).toBe(before);
      expect(history.canUndo).toBe(false);
    });
});

describe('what still fits', () => {
  const step = (doc: PatchDocument, intent: Intent, history = new History()) => {
    const r = commit(history, doc, [intent], catalog);
    if (!r.ok) throw r.error;
    return r;
  };

  it('setText with the text the comment has records no step', () => {
    const history = new History();
    const r = step(base(), { op: 'setText', node: 'note1', text: 'Turn this' }, history);
    expect(r.tx).toBeNull();
    expect(history.canUndo).toBe(false);
  });

  it('locks and hides an element, then unlocks and shows it', () => {
    let doc = base();
    for (const value of [true, false]) {
      const set = { locked: value, hidden: value };
      doc = step(doc, { op: 'updateElement', id: 'title1', set }).doc;
      expect(doc.ui.elements.title1).toMatchObject(set);
    }
  });

  it('null and "" clear a label, a part description and a comment', () => {
    let doc = step(base(), { op: 'setLabel', node: 'osc1', label: 'Wobble' }).doc;
    expect(doc.nodes.osc1!.label).toBe('Wobble');
    expect(step(doc, { op: 'setLabel', node: 'osc1', label: null }).doc.nodes.osc1!.label).toBe(
      undefined,
    );
    expect(step(doc, { op: 'setLabel', node: 'osc1', label: '' }).doc.nodes.osc1!.label).toBe(
      undefined,
    );
    doc = step(doc, { op: 'updatePart', part: 'tone', doc: 'A plain tone' }).doc;
    expect(doc.parts.tone!.doc).toBe('A plain tone');
    expect(step(doc, { op: 'updatePart', part: 'tone', doc: null }).doc.parts.tone!.doc).toBe(
      undefined,
    );
    expect(step(doc, { op: 'setText', node: 'note1', text: '' }).doc.nodes.note1!.text).toBe('');
  });

  it('setLabel trims surrounding whitespace before applying the length limit', () => {
    const doc = starter('bass', catalog);
    const label = 'Bass Lead'.padStart(85);
    const r = step(doc, { op: 'setLabel', node: 'osc1', label: `${label}  ` });
    expect(r.doc.nodes.osc1!.label).toBe('Bass Lead');
  });

  it('setLabel with only whitespace removes a label and leaves an unlabeled module alone', () => {
    const doc = starter('bass', catalog);
    const blank = { op: 'setLabel', node: 'osc1', label: '   ' } as const;
    expect(step(doc, blank).tx).toBeNull();
    const named = step(doc, { op: 'setLabel', node: 'osc1', label: 'Bass' }).doc;
    expect(step(named, blank).doc.nodes.osc1).not.toHaveProperty('label');
  });

  it('disconnectInput frees only the input it names', () => {
    const doc = base();
    const into = (d: PatchDocument) => ({
      cutoff: edgesInto(d, 'filter1', 'cutoff').length,
      input: edgesInto(d, 'filter1', 'input').length,
    });
    expect(into(doc)).toEqual({ cutoff: 1, input: 1 });
    const r = step(doc, { op: 'disconnectInput', to: { node: 'filter1', port: 'cutoff' } });
    expect(into(r.doc)).toEqual({ cutoff: 0, input: 1 });
  });
});
