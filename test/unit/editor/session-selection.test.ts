import { expect, it } from 'vite-plus/test';
import { testSession } from '../../helpers/test-session.ts';

for (const direction of ['undo', 'redo'] as const) {
  it(`${direction} keeps only the selected modules, plugin elements and cables still in the work`, () => {
    const session = testSession();
    session.loadStarter('bass');
    const rect = { x: 10, y: 10, w: 60, h: 40 };
    const keptCable = Object.keys(session.doc.value.edges)[0]!;
    const kept = session.commit([
      { op: 'addElement', element: { id: 'label1', kind: 'text', text: 'Bass', rect } },
    ]);
    expect(kept.ok).toBe(true);
    const added = session.commit([
      { op: 'addNode', node: { id: 'gain2', type: 'kit.gain' } },
      {
        op: 'connect',
        id: 'cable',
        from: { node: 'osc1', port: 'out' },
        to: { node: 'gain2', port: 'in' },
      },
      { op: 'addElement', element: { id: 'label2', kind: 'text', text: 'Gain', rect } },
    ]);
    expect(added.ok).toBe(true);
    if (direction === 'redo') {
      const removed = session.commit([
        { op: 'removeNode', id: 'gain2' },
        { op: 'removeElement', id: 'label2' },
      ]);
      expect(removed.ok).toBe(true);
      expect(session.undo()).toBeTruthy();
    }
    session.select(['label1', 'gain2', 'osc1', 'label2']);
    session.selectEdges(['cable', keptCable]);
    expect(session[direction]()).toBeTruthy();
    expect(session.selection.value).toEqual(['label1', 'osc1']);
    expect(session.edgeSelection.value).toEqual([keptCable]);
  });
}

it('drops modules and cables that redo moves inside a part, keeping the visible selection', () => {
  const session = testSession();
  session.loadStarter('bass');
  const cable = Object.values(session.doc.value.edges).find(e => e.from.node === 'osc1')!;
  expect(session.commit([{ op: 'makePart', ids: ['osc1', 'filter1'], name: 'Tone' }]).ok).toBe(
    true,
  );
  expect(session.enterPart('tone1')).toBe(true);
  session.select(['filter1']);
  session.selectEdges([cable.id]);
  expect(session.undo()).toBeTruthy();
  expect(session.selection.value).toEqual(['filter1']);
  expect(session.edgeSelection.value).toEqual([cable.id]);
  session.select(['filter1', 'gain1']);
  expect(session.redo()).toBeTruthy();
  expect(session.selection.value).toEqual(['gain1']);
  expect(session.edgeSelection.value).toEqual([]);
});
