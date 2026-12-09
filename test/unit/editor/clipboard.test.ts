// Paste puts what can go where it is pasted and leaves the rest behind: a part's
// inputs and outputs stay inside parts, controls in the main patch, and a part
// out of itself; the toast says what stayed behind and why.
import { describe, expect, it } from 'vite-plus/test';
import { copySelection, paste } from '../../../src/editor/clipboard.ts';
import { KitSession } from '../../../src/editor/session.ts';
import { catalog } from '../../../src/sound/blocks/index.ts';
import { starter } from '../../../src/work/starters.ts';

function makeSession() {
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
    engine: { setParam() {}, setAssets() {}, unload() {}, running: false } as never,
  });
  session.replace(starter('bass', catalog), 'Bass', false);
  return session;
}
/** The bass's oscillator and filter as part Tone (its use is tone1). */
function withPart() {
  const session = makeSession();
  const r = session.commit([{ op: 'makePart', ids: ['osc1', 'filter1'], name: 'Tone' }]);
  if (!r.ok) throw r.error;
  return session;
}
const inside = (session: KitSession, part: string | undefined) =>
  Object.values(session.doc.value.nodes)
    .filter(n => n.inside === part)
    .map(n => n.id)
    .sort();
const toasts = (session: KitSession) => session.toasts.value.map(t => t.text);

describe('paste', () => {
  it('pastes what was copied inside a part into the main patch, without the part’s inputs and outputs', () => {
    const session = withPart();
    expect(session.enterPart('tone1')).toBe(true);
    const members = inside(session, 'tone');
    expect(members.filter(id => /^tone(In|Out)/.test(id)).length).toBe(3);
    session.select(members);
    expect(copySelection(session)).toBe(true);
    session.leavePart();
    const before = inside(session, undefined);
    const cables = Object.keys(session.doc.value.edges).length;

    expect(paste(session)).toBe(true);
    const added = inside(session, undefined).filter(id => !before.includes(id));
    const typeOf = (id: string) => session.doc.value.nodes[id]!.type;
    expect(added.map(typeOf).sort()).toEqual([typeOf('osc1'), typeOf('filter1')].sort());
    expect(session.selection.value.sort()).toEqual(added);
    // The cable between them comes along; the ones to the part's inputs and outputs do not.
    const pasted = Object.values(session.doc.value.edges).filter(
      e => added.includes(e.from.node) || added.includes(e.to.node),
    );
    expect(pasted.length).toBe(Object.keys(session.doc.value.edges).length - cables);
    expect(pasted.every(e => added.includes(e.from.node) && added.includes(e.to.node))).toBe(true);
    expect(pasted.length).toBeGreaterThan(0);
    expect(toasts(session)).toContain(
      'Pasted all but 3 modules: a part’s inputs and outputs work only inside a part.',
    );
  });

  it('says why when nothing copied can go where it is pasted, and changes nothing', () => {
    const session = withPart();
    session.enterPart('tone1');
    session.select(inside(session, 'tone').filter(id => /^tone(In|Out)/.test(id)));
    copySelection(session);
    session.leavePart();
    const doc = session.doc.value;

    expect(paste(session)).toBe(false);
    expect(session.doc.value).toBe(doc);
    expect(toasts(session)).toContain(
      'Nothing to paste here: a part’s inputs and outputs work only inside a part.',
    );
  });

  it('pastes the main patch into a part without the part itself, a control, or what the patch has one of', () => {
    const session = withPart();
    const knob = session.commit([{ op: 'addNode', node: { id: 'knob1', type: 'ui.knob' } }]);
    if (!knob.ok) throw knob.error;
    session.select(inside(session, undefined));
    copySelection(session);
    expect(session.enterPart('tone1')).toBe(true);
    const before = inside(session, 'tone');

    expect(paste(session)).toBe(true);
    const added = inside(session, 'tone').filter(id => !before.includes(id));
    const types = added.map(id => session.doc.value.nodes[id]!.type);
    expect(types).not.toContain('kit.part');
    expect(types).not.toContain('ui.knob');
    expect(types.some(t => catalog.find(t)?.singleton)).toBe(false);
    expect(types).toContain(session.doc.value.nodes.vca1!.type);
    expect(toasts(session)).toContain(
      'Pasted all but 2 modules: controls stay in the main patch; Tone cannot go inside itself.',
    );
  });

  it('pastes a copy in the place it was copied from without a word, as before', () => {
    const session = withPart();
    session.select(['tone1', 'vca1', 'out1']);
    copySelection(session);
    expect(paste(session)).toBe(true);
    expect(session.selection.value.length).toBe(2);
    expect(toasts(session)).toEqual([]);
  });
});
