// Paste puts what can go where it is pasted and leaves the rest behind: a part's
// inputs and outputs stay inside parts, controls in the main patch, and a part
// out of itself; the toast says what stayed behind and why.
import { describe, expect, it } from 'vite-plus/test';
import { copySelection, paste } from '../../../src/editor/clipboard.ts';
import { KitSession } from '../../../src/editor/session.ts';
import { catalog } from '../../../src/sound/blocks/index.ts';
import { assetsOf } from '../../../src/work/ui.ts';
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
  it('pastes what was copied inside a part into the main patch, without the part’s inputs and outputs', async () => {
    const session = withPart();
    expect(session.enterPart('tone1')).toBe(true);
    const members = inside(session, 'tone');
    expect(members.filter(id => /^tone(In|Out)/.test(id)).length).toBe(3);
    session.select(members);
    expect(copySelection(session)).toBe(true);
    session.leavePart();
    const before = inside(session, undefined);
    const cables = Object.keys(session.doc.value.edges).length;

    expect(await paste(session)).toBe(true);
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

  it('says why when nothing copied can go where it is pasted, and changes nothing', async () => {
    const session = withPart();
    session.enterPart('tone1');
    session.select(inside(session, 'tone').filter(id => /^tone(In|Out)/.test(id)));
    copySelection(session);
    session.leavePart();
    const doc = session.doc.value;

    expect(await paste(session)).toBe(false);
    expect(session.doc.value).toBe(doc);
    expect(toasts(session)).toContain(
      'Nothing to paste here: a part’s inputs and outputs work only inside a part.',
    );
  });

  it('pastes the main patch into a part without the part itself, a control, or what the patch has one of', async () => {
    const session = withPart();
    const knob = session.commit([{ op: 'addNode', node: { id: 'knob1', type: 'ui.knob' } }]);
    if (!knob.ok) throw knob.error;
    session.select(inside(session, undefined));
    copySelection(session);
    expect(session.enterPart('tone1')).toBe(true);
    const before = inside(session, 'tone');

    expect(await paste(session)).toBe(true);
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

  it('pastes a copy in the place it was copied from without a word, as before', async () => {
    const session = withPart();
    session.select(['tone1', 'vca1', 'out1']);
    copySelection(session);
    expect(await paste(session)).toBe(true);
    expect(session.selection.value.length).toBe(2);
    expect(toasts(session)).toEqual([]);
  });
});

const kick = 'assets/kick.wav';
const wav = (name: string, sample: number) =>
  new File(['RIFF\0\0\0\0WAVE', Uint8Array.of(sample)], name, { type: 'audio/wav' });

async function copySamplerAndVca() {
  const session = makeSession();
  const sound = await session.addAssetFile(wav('kick.wav', 1));
  if (!sound) throw new Error('Could not add the sound');
  const result = session.commit([
    { op: 'addNode', node: { id: 'smp1', type: 'den.samplePlayer', config: { sound: kick } } },
  ]);
  if (!result.ok) throw result.error;
  session.select(['smp1', 'vca1']);
  expect(copySelection(session)).toBe(true);
  return { session, sound };
}

describe('pasting a Sampler with its file', () => {
  it('adds the selected sound and both modules to another starter as one undo step', async () => {
    const { session, sound } = await copySamplerAndVca();
    await session.addAssetFile(wav('snare.wav', 2));
    session.select(['smp1', 'vca1']);
    copySelection(session);
    session.loadStarter('pad');
    const before = session.doc.value;
    const steps = session.history.size;
    expect(await paste(session)).toBe(true);
    expect(session.history.size).toBe(steps + 1);
    expect(session.selection.value).toEqual(['smp1', 'vca2']);
    expect(session.doc.value.nodes.smp1?.config.sound).toBe(kick);
    expect(session.doc.value.nodes.vca2?.type).toBe(before.nodes.vca1?.type);
    expect(assetsOf(session.doc.value.files)).toEqual({ [kick]: sound });
    session.undo();
    expect(session.doc.value).toEqual({ ...before, revision: session.doc.value.revision });
  });

  it('reuses the same path and contents without changing the destination metadata', async () => {
    const { session, sound } = await copySamplerAndVca();
    session.loadStarter('pad');
    const existing = { ...sound, source: { license: 'CC0' } };
    expect(session.commit([{ op: 'addAsset', asset: existing }]).ok).toBe(true);
    expect(await paste(session)).toBe(true);
    expect(assetsOf(session.doc.value.files)).toEqual({ [kick]: existing });
    expect(session.doc.value.nodes.smp1?.config.sound).toBe(kick);
  });

  it('keeps a different sound at the same path and points both copied Samplers at one new file', async () => {
    const { session, sound } = await copySamplerAndVca();
    expect(
      session.commit([
        { op: 'addNode', node: { id: 'smp2', type: 'den.samplePlayer', config: { sound: kick } } },
      ]).ok,
    ).toBe(true);
    session.select(['smp1', 'smp2', 'vca1']);
    copySelection(session);
    session.loadStarter('pad');
    const existing = await session.addAssetFile(wav('kick.wav', 2));
    expect(await paste(session)).toBe(true);
    const next = 'assets/kick-2.wav';
    expect(assetsOf(session.doc.value.files)).toEqual({
      [kick]: existing,
      [next]: { ...sound, id: next, name: 'kick-2.wav' },
    });
    expect(session.doc.value.nodes.smp1?.config.sound).toBe(next);
    expect(session.doc.value.nodes.smp2?.config.sound).toBe(next);
  });

  it('clears the unavailable file, names the empty setting and pastes the other module', async () => {
    await copySamplerAndVca();
    const dest = makeSession(); // Its store does not have the copied bytes.
    dest.loadStarter('pad');
    const existing = await dest.addAssetFile(wav('kick.wav', 2));
    expect(await paste(dest)).toBe(true);
    expect(dest.doc.value.nodes.smp1?.config.sound).toBe('');
    expect(dest.selection.value).toEqual(['smp1', 'vca2']);
    expect(assetsOf(dest.doc.value.files)).toEqual({ [kick]: existing });
    expect(toasts(dest).join(' ')).toContain('smp1’s sound ("assets/kick.wav")');
  });

  it('keeps the file and the original Sampler intact when copying within the same work', async () => {
    const { session, sound } = await copySamplerAndVca();
    expect(await paste(session)).toBe(true);
    expect(assetsOf(session.doc.value.files)).toEqual({ [kick]: sound });
    expect(session.doc.value.nodes.smp1?.config.sound).toBe(kick);
    expect(session.doc.value.nodes.smp2?.config.sound).toBe(kick);
    expect(toasts(session)).toEqual([]);
  });

  it('uses current file names after a storage read and abandons a paste if the work changes', async () => {
    const { session, sound } = await copySamplerAndVca();
    session.loadStarter('pad');
    const pending = paste(session);
    const existing = { ...sound, hash: 'sha256-' + '0'.repeat(64) };
    expect(session.commit([{ op: 'addAsset', asset: existing }]).ok).toBe(true);
    expect(await pending).toBe(true);
    expect(assetsOf(session.doc.value.files)[kick]).toEqual(existing);
    expect(session.doc.value.nodes.smp1?.config.sound).toBe('assets/kick-2.wav');

    const pendingAgain = paste(session);
    session.loadStarter('bass');
    const bass = session.doc.value;
    expect(await pendingAgain).toBe(false);
    expect(session.doc.value).toBe(bass);
  });
});
