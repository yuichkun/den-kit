// A text or a lamp that shows a control keeps working as a decoration when the control is
// deleted: it can still be moved, resized and edited, and it shows the control again when
// the deletion is undone. A bind the edit itself sets must still name a control.
import { describe, expect, it } from 'vite-plus/test';
import { catalog } from '../../../src/sound/blocks/index.ts';
import { History, commit } from '../../../src/work/history.ts';
import type { Intent } from '../../../src/work/ops.ts';
import { starter } from '../../../src/work/starters.ts';

const rect = { x: 10, y: 110, w: 80, h: 20 };

function work(element: Record<string, unknown>) {
  const history = new History();
  let doc = starter('bass', catalog);
  const step = (intents: Intent[]) => {
    const r = commit(history, doc, intents, catalog);
    if (r.ok) doc = r.doc;
    return r;
  };
  step([
    {
      op: 'addNode',
      node: { id: 'knob1', type: 'ui.knob', panel: { x: 10, y: 10, w: 80, h: 90 } },
    },
  ]);
  step([{ op: 'addElement', element: { id: 'val1', rect, ...element } as never }]);
  step([{ op: 'removeNode', id: 'knob1' }]);
  return { history, step, doc: () => doc };
}

describe('a text or lamp bound to a deleted control', () => {
  for (const [kind, element, set] of [
    ['text', { kind: 'text', text: '{value}', bind: 'knob1' }, { text: 'Cutoff' }],
    ['lamp', { kind: 'led', bind: 'knob1' }, { color: '#ff0000' }],
  ] as const)
    it(`${kind}: can be moved and edited, and shows the control again after undo`, () => {
      const w = work(element);
      const moved = { ...rect, x: 30 };
      expect(w.step([{ op: 'setRect', id: 'val1', rect: moved }]).ok).toBe(true);
      expect(w.step([{ op: 'updateElement', id: 'val1', set }]).ok).toBe(true);
      expect(w.doc().ui.elements.val1).toMatchObject({ rect: moved, bind: 'knob1', ...set });
      // Undo the edit, the move and the deletion: the knob is back under the same bind.
      let doc = w.doc();
      for (let i = 0; i < 3; i++) {
        const r = w.history.undo(doc);
        if (!r || 'error' in r) throw new Error('undo failed');
        doc = r.doc;
      }
      expect(doc.nodes.knob1).toBeDefined();
      expect(doc.ui.elements.val1).toMatchObject({ rect, bind: 'knob1' });
    });

  it('a bind the edit sets must still name a control', () => {
    const w = work({ kind: 'text', text: '{value}', bind: 'knob1' });
    const r = w.step([{ op: 'updateElement', id: 'val1', set: { bind: 'knob1' } }]);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error.message).toBe('No control "knob1" to bind to.');
  });
});
