// Paste puts what can go where it is pasted and leaves the rest behind: a part's
// inputs and outputs stay inside parts, controls in the main patch, and a part
// out of itself; the toast says what stayed behind and why.
import { describe, expect, it } from 'vite-plus/test';
import { copySelection, duplicate, paste } from '../../../src/editor/clipboard.ts';
import { KitSession } from '../../../src/editor/session.ts';
import { controlFor } from '../../../src/screen/controls.ts';
import { controlWithValues } from '../../../src/work/bindings.ts';
import { catalog } from '../../../src/sound/blocks/index.ts';
import { workAssetUses } from '../../../src/work/asset-uses.ts';
import { CODEBOX_TEMPLATE } from '../../../src/work/codebox-template.ts';
import { bundleHash, extractBundle } from '../../../src/work/library.ts';
import { parseDocument, serializeDocument } from '../../../src/work/persistence.ts';
import { assetsOf } from '../../../src/work/ui.ts';
import { starter } from '../../../src/work/starters.ts';
import { useModuleLimit } from '../../helpers/module-limit.ts';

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
  it.each(['duplicate', 'paste'])('can %s a selection after inputs are removed', async action => {
    const session = makeSession();
    const ports = (...inputs: string[]) => ({
      inputs: inputs.map(id => ({ id, type: 'signal' as const })),
      outputs: [{ id: 'out', type: 'signal' as const }],
    });
    const edit = session.commit([
      {
        op: 'addNode',
        node: { id: 'seq1', type: 'kit.stepSequencer', values: { a1: true, a9: true, c1: true } },
      },
      { op: 'setConfig', node: 'seq1', key: 'steps', value: 8 },
      { op: 'setConfig', node: 'seq1', key: 'rows', value: 2 },
      { op: 'addNode', node: { id: 'sum1', type: 'kit.mix', values: { level2: 0.4 } } },
      { op: 'setConfig', node: 'sum1', key: 'channels', value: 2 },
      {
        op: 'addNode',
        node: { id: 'box1', type: 'kit.codebox', ports: ports('in', 'extra'), values: { in: 0.2 } },
      },
      { op: 'setCode', node: 'box1', code: CODEBOX_TEMPLATE, ports: ports('in') },
    ]);
    if (!edit.ok) throw edit.error;
    const ids = ['seq1', 'sum1', 'box1', 'osc1'];
    if (action === 'duplicate') expect(await duplicate(session, ids)).toBe(true);
    else {
      expect(copySelection(session, ids)).toBe(true);
      expect(await paste(session)).toBe(true);
    }
    expect(toasts(session)).toEqual([]);
    expect(session.selection.value).toHaveLength(ids.length);
    const { seq1, seq2, sum2, box2, osc2 } = session.doc.value.nodes;
    expect(seq2).toMatchObject({ config: { rows: 2, steps: 8 }, values: { a1: true } });
    expect(seq2.values).not.toHaveProperty('a9');
    expect(seq2.values).not.toHaveProperty('c1');
    expect(sum2.values).toEqual({ level1: 1, level2: 0.4 });
    expect(box2.values).toEqual({ in: 0.2 });
    expect(osc2.type).toBe('den.oscillator');
    expect(seq1.values).toMatchObject({ a9: true, c1: true });
  });

  it('copies the displayed value independently when a published control is pasted alone', async () => {
    const session = withPart();
    const knob = controlFor(session.doc.value, catalog, {
      node: 'cut1',
      port: 'hz',
      publish: true,
    });
    expect(session.commit(knob.intents).ok).toBe(true);
    expect(copySelection(session, [knob.id])).toBe(true);
    expect(session.commit([{ op: 'setValue', node: 'cut1', port: 'hz', value: 500 }]).ok).toBe(
      true,
    );
    // UI edits stay at the top level even if Sound is showing a part.
    expect(session.enterPart('tone1')).toBe(true);
    session.seeing.value = { view: 'ui', edit: true, full: false };
    expect(await paste(session)).toBe(true);
    const [id] = session.selection.value;
    const copy = session.doc.value.nodes[id!]!;
    expect(copy.inside).toBeUndefined();
    expect(copy.binding).toBeUndefined();
    expect(copy.values.value).toBe(300);
    expect(copy.panel).toBeDefined();
    expect(session.commit([{ op: 'setValue', node: id!, port: 'value', value: 440 }]).ok).toBe(
      true,
    );
    expect(session.doc.value.nodes.cut1!.values.hz).toBe(500);
    expect(session.doc.value.nodes[knob.id]!.binding?.node).toBe('cut1');
  });

  it('remaps a published control and both XY axes even when their targets are copied last', async () => {
    const session = makeSession();
    const knob = controlFor(session.doc.value, catalog, {
      node: 'cut1',
      port: 'hz',
      publish: true,
    });
    const result = session.commit([
      ...knob.intents,
      { op: 'addNode', node: { id: 'slider1', type: 'ui.slider', values: { value: 0.6 } } },
      {
        op: 'addNode',
        node: { id: 'pad1', type: 'ui.xy', xyBindings: { x: knob.id, y: 'slider1' } },
      },
    ]);
    if (!result.ok) throw result.error;
    const before = session.doc.value;
    expect(await duplicate(session, ['pad1', knob.id, 'slider1', 'cut1'])).toBe(true);
    const nodes = session.doc.value.nodes;
    expect(nodes.pad2!.xyBindings).toEqual({ x: 'knob2', y: 'slider2' });
    expect(nodes.knob2!.binding).toEqual({ node: 'cut2', port: 'hz' });
    session.undo();
    expect(session.doc.value.nodes).toEqual(before.nodes);
    const values = controlWithValues(before, before.nodes.pad1!, catalog).values;
    expect(await duplicate(session, ['pad1', knob.id])).toBe(true);
    const partial = session.doc.value.nodes;
    expect(partial.pad2!.xyBindings).toBeUndefined();
    expect(partial.pad2!.values).toEqual(values);
    expect(partial.pad2!.pos).not.toEqual(partial.knob2!.pos);
  });

  it('preserves a mixed group’s layers through paste and reload, regardless of selection order', async () => {
    const session = makeSession();
    const rect = { x: 10, y: 10, w: 80, h: 90 };
    const r = session.commit([
      { op: 'addElement', element: { kind: 'shape', shape: 'rect', id: 'shape1', rect } },
      { op: 'addNode', node: { type: 'ui.knob', id: 'knob1', panel: rect } },
      {
        op: 'addElement',
        element: { kind: 'text', id: 'text1', text: 'Level', bind: 'knob1', rect },
      },
      { op: 'group', ids: ['shape1', 'knob1', 'text1'] },
    ]);
    if (!r.ok) throw r.error;
    session.select(['text1', 'knob1', 'shape1']);
    expect(copySelection(session)).toBe(true);
    expect(await paste(session)).toBe(true);
    const order = ['shape1', 'knob1', 'text1', 'shape2', 'knob2', 'text2'];
    expect(session.doc.value.ui.order).toEqual(order);
    const parsed = parseDocument(serializeDocument(session.doc.value), catalog);
    if (!parsed.ok) throw new Error(parsed.error);
    expect(parsed.doc.ui.order).toEqual(order);
    expect(Object.values(parsed.doc.ui.groups)).toContainEqual(['shape2', 'knob2', 'text2']);
    expect(parsed.doc.ui.elements.text2).toMatchObject({ bind: 'knob2' });
  });

  it('refuses the whole paste when a copied part does not fit the module limit', async () => {
    const session = withPart();
    session.select(['tone1', 'vca1']);
    expect(copySelection(session)).toBe(true);
    session.loadStarter('pad');
    const before = session.doc.value;
    const steps = session.history.size;
    const limit = Object.keys(before.nodes).length + 1;
    useModuleLimit(limit);
    expect(await paste(session)).toBe(false);
    expect(toasts(session)).toContain(`A work holds at most ${limit} modules.`);
    expect(session.doc.value).toBe(before);
    expect(session.history.size).toBe(steps);
  });

  it('duplicates a filter inside a nested part with the resonance set on the outer part', async () => {
    const session = withPart();
    expect(
      session.commit([
        { op: 'makePart', ids: ['filter1'], name: 'Inner' },
        { op: 'setValue', node: 'tone1', port: 'resonance', value: 3 },
      ]).ok,
    ).toBe(true);
    expect(session.enterPart('tone1')).toBe(true);
    expect(session.enterPart('inner1')).toBe(true);

    expect(await duplicate(session, ['filter1'])).toBe(true);
    expect(session.doc.value.nodes.filter2).toMatchObject({
      inside: 'inner',
      values: { resonance: 3 },
    });
  });

  it('pastes a filter with the resonance of the entered use at the time of copy', async () => {
    const session = withPart();
    expect(
      session.commit([
        { op: 'addNode', node: { id: 'tone2', type: 'kit.part', part: 'tone' } },
        { op: 'setValue', node: 'tone1', port: 'resonance', value: 2 },
        { op: 'setValue', node: 'tone2', port: 'resonance', value: 4 },
      ]).ok,
    ).toBe(true);
    expect(session.enterPart('tone2')).toBe(true);
    expect(copySelection(session, ['filter1'])).toBe(true);
    session.leavePart();
    expect(
      session.commit([{ op: 'setValue', node: 'tone2', port: 'resonance', value: 6 }]).ok,
    ).toBe(true);

    expect(await paste(session)).toBe(true);
    expect(session.doc.value.nodes.filter2!.inside).toBeUndefined();
    expect(session.doc.value.nodes.filter2!.values.resonance).toBe(4);
  });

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
    const parts = session.doc.value.parts;
    session.select(['tone1', 'vca1', 'out1']);
    copySelection(session);
    expect(await paste(session)).toBe(true);
    expect(session.selection.value.length).toBe(2);
    const uses = Object.values(session.doc.value.nodes).filter(n => n.part === 'tone');
    expect(uses).toHaveLength(2);
    expect(session.doc.value.parts).toEqual(parts);
    expect(toasts(session)).toEqual([]);
  });
});

describe('pasting a part use with its definition', () => {
  const hash = (session: KitSession, part: string) =>
    bundleHash(extractBundle(session.doc.value, part));

  it('restores the last use with its settings after deletion, in one undo step', async () => {
    const session = withPart();
    expect(
      session.commit([
        { op: 'setValue', node: 'tone1', port: 'resonance', value: 3 },
        { op: 'setCount', node: 'tone1', count: 4 },
        { op: 'setSpread', node: 'tone1', port: 'resonance', spread: { kind: 'range', amount: 1 } },
        { op: 'setLabel', node: 'tone1', label: 'Bright' },
      ]).ok,
    ).toBe(true);
    const original = session.doc.value.nodes.tone1!;
    const definition = hash(session, 'tone');
    session.select(['tone1']);
    expect(copySelection(session)).toBe(true);
    expect(session.commit([{ op: 'removeNode', id: 'tone1' }]).ok).toBe(true);
    expect(session.doc.value.parts).toEqual({});
    const before = session.doc.value;
    const steps = session.history.size;

    expect(await paste(session)).toBe(true);
    expect(session.selection.value).toHaveLength(1);
    const use = session.doc.value.nodes[session.selection.value[0]!]!;
    expect(hash(session, use.part!)).toBe(definition);
    expect(use).toMatchObject({
      label: 'Bright',
      count: 4,
      values: original.values,
      spread: original.spread,
    });
    expect(use.pos).not.toEqual(original.pos);
    expect(session.history.size).toBe(steps + 1);
    session.undo();
    expect(session.doc.value).toEqual({ ...before, revision: session.doc.value.revision });
  });

  it('pastes a nested part into another starter, sharing its definition between uses and keeping copied cables', async () => {
    const session = withPart();
    expect(
      session.commit([
        { op: 'makePart', ids: ['filter1'], name: 'Inner' },
        { op: 'addNode', node: { id: 'tone2', type: 'kit.part', part: 'tone' } },
      ]).ok,
    ).toBe(true);
    const definition = hash(session, 'tone');
    session.select(['tone1', 'tone2', 'vca1']);
    expect(copySelection(session)).toBe(true);
    session.loadStarter('pad');
    const before = session.doc.value;

    expect(await paste(session)).toBe(true);
    const doc = session.doc.value;
    const [first, second, vca] = session.selection.value;
    expect(session.selection.value).toHaveLength(3);
    expect(Object.keys(doc.parts)).toHaveLength(2);
    expect(hash(session, doc.nodes[first]!.part!)).toBe(definition);
    expect(doc.nodes[second]!.part).toBe(doc.nodes[first]!.part);
    expect(Object.values(doc.edges)).toContainEqual(
      expect.objectContaining({
        from: { node: first, port: 'out' },
        to: { node: vca, port: 'a' },
      }),
    );
    session.undo();
    expect(session.doc.value).toEqual({ ...before, revision: session.doc.value.revision });
  });

  it('keeps a definition edited since copying and reuses the pasted version on the next paste', async () => {
    const session = withPart();
    const original = hash(session, 'tone');
    session.select(['tone1']);
    expect(copySelection(session)).toBe(true);
    expect(
      session.commit([{ op: 'setConfig', node: 'osc1', key: 'waveform', value: 'sine' }]).ok,
    ).toBe(true);
    const edited = hash(session, 'tone');
    expect(edited).not.toBe(original);

    expect(await paste(session)).toBe(true);
    const imported = session.doc.value.nodes[session.selection.value[0]!]!.part!;
    expect(imported).not.toBe('tone');
    expect(hash(session, imported)).toBe(original);
    expect(hash(session, 'tone')).toBe(edited);
    expect(await paste(session)).toBe(true);
    expect(session.doc.value.nodes[session.selection.value[0]!]!.part).toBe(imported);
    expect(Object.keys(session.doc.value.parts)).toHaveLength(2);
  });

  it('keeps a detached use linked to its own definition when another has the same contents', async () => {
    const session = withPart();
    expect(
      session.commit([
        { op: 'addNode', node: { id: 'tone2', type: 'kit.part', part: 'tone' } },
        { op: 'detachPart', node: 'tone2', name: 'Tone' },
      ]).ok,
    ).toBe(true);
    const detached = session.doc.value.nodes.tone2!.part!;
    expect(detached).not.toBe('tone');
    expect(hash(session, detached)).toBe(hash(session, 'tone'));
    session.select(['tone2']);
    expect(copySelection(session)).toBe(true);
    expect(await paste(session)).toBe(true);
    expect(session.doc.value.nodes[session.selection.value[0]!]!.part).toBe(detached);
  });

  it.each(['parent first', 'child first'])(
    'shares a nested definition when pasting both uses (%s)',
    async order => {
      const session = withPart();
      expect(
        session.commit([
          { op: 'makePart', ids: ['filter1'], name: 'Inner' },
          { op: 'addNode', node: { id: 'inner2', type: 'kit.part', part: 'inner' } },
        ]).ok,
      ).toBe(true);
      session.select(order === 'parent first' ? ['tone1', 'inner2'] : ['inner2', 'tone1']);
      expect(copySelection(session)).toBe(true);
      session.loadStarter('pad');

      expect(await paste(session)).toBe(true);
      const doc = session.doc.value;
      expect(Object.keys(doc.parts)).toHaveLength(2);
      const uses = session.selection.value.map(id => doc.nodes[id]!.part!);
      expect(uses.map(id => doc.parts[id]!.name).sort()).toEqual(['Inner', 'Tone']);
      const nested = Object.values(doc.nodes).find(n => n.type === 'kit.part' && n.inside);
      expect(uses).toContain(nested?.part);
    },
  );

  it('leaves a part with a conflicting file behind and pastes the other module', async () => {
    const { session } = await copySamplerAndVca();
    expect(session.commit([{ op: 'makePart', ids: ['smp1'], name: 'Drum' }]).ok).toBe(true);
    session.select(['drum1', 'vca1']);
    expect(copySelection(session)).toBe(true);
    session.loadStarter('pad');
    const destination = await session.addAssetFile(wav('kick.wav', 2));
    expect(destination?.id).toBe(kick);

    expect(await paste(session)).toBe(true);
    expect(session.selection.value).toEqual(['vca2']);
    expect(session.doc.value.nodes.vca2?.type).toBe('kit.mul');
    expect(session.doc.value.parts).toEqual({});
    expect(assetsOf(session.doc.value.files)).toEqual({ [kick]: destination });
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
  it('duplicates a Sampler saved before Release was added without changing its immediate stop', async () => {
    const { session } = await copySamplerAndVca();
    const older = structuredClone(session.doc.value);
    expect(older.nodes.smp1!.config.releaseMs).toBe(5);
    delete older.nodes.smp1!.config.releaseMs;
    session.replace(older, 'Older work', false);

    expect(await duplicate(session, ['smp1'])).toBe(true);
    const copy = session.doc.value.nodes.smp2!;
    expect(catalog.config(copy)).toMatchObject({ sound: kick, releaseMs: 0 });
    expect(session.doc.value.nodes.smp1!.config).not.toHaveProperty('releaseMs');
  });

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

describe('pasting pictures', () => {
  const picture = (color: string) =>
    new File(
      [
        `<svg xmlns="http://www.w3.org/2000/svg"><rect width="8" height="8" fill="${color}"/></svg>`,
      ],
      'picture.svg',
      { type: 'image/svg+xml' },
    );
  const path = 'assets/picture.svg';
  async function copyPicture() {
    const session = makeSession();
    const red = await session.addAssetFile(picture('red'));
    if (!red) throw new Error('Could not add the picture');
    const rect = { x: 0, y: 0, w: 80, h: 80 };
    const result = session.commit([
      {
        op: 'addElement',
        element: { id: 'pic1', kind: 'image', asset: path, fit: 'contain', rect },
      },
      {
        op: 'addElement',
        element: {
          id: 'caption1',
          kind: 'text',
          text: path,
          style: { fill: [{ kind: 'image', asset: path, fit: 'cover' }] },
          rect,
        },
      },
      {
        op: 'addNode',
        node: {
          id: 'knob1',
          type: 'ui.knob',
          style: { skin: { name: 'image', params: { cap: path } } },
        },
      },
    ]);
    if (!result.ok) throw result.error;
    expect(copySelection(session, result.created)).toBe(true);
    return { session, red };
  }

  it('keeps both pictures at a name collision and remaps the copied image, fill and skin in one undo step', async () => {
    const { session, red } = await copyPicture();
    session.loadStarter('pad');
    const blue = await session.addAssetFile(picture('blue'));
    const before = session.doc.value;
    expect(await paste(session)).toBe(true);
    const next = 'assets/picture-2.svg';
    const doc = session.doc.value;
    expect(assetsOf(doc.files)).toEqual({
      [path]: blue,
      [next]: { ...red, id: next, name: 'picture-2.svg' },
    });
    expect(doc.ui.elements.pic1).toMatchObject({ asset: next });
    expect(doc.ui.elements.caption1).toMatchObject({
      text: path,
      style: { fill: [{ asset: next }] },
    });
    expect(doc.nodes.knob1?.style?.skin?.params?.cap).toBe(next);
    session.undo();
    expect(session.doc.value).toEqual({ ...before, revision: session.doc.value.revision });
  });

  it('leaves the skin picture behind when a control cannot go inside a part', async () => {
    const { session } = await copyPicture();
    expect(copySelection(session, ['knob1'])).toBe(true);
    const dest = withPart();
    expect(dest.enterPart('tone1')).toBe(true);
    const before = dest.doc.value;
    expect(await paste(dest)).toBe(false);
    expect(dest.doc.value).toBe(before);
    expect(toasts(dest)).toContain('Nothing to paste here: controls stay in the main patch.');
  });

  it('refuses an unavailable picture before pasting anything, even with a namesake at the destination', async () => {
    await copyPicture();
    const dest = makeSession();
    await dest.addAssetFile(picture('blue'));
    const before = dest.doc.value;
    expect(await paste(dest)).toBe(false);
    expect(dest.doc.value).toBe(before);
    expect(toasts(dest).join(' ')).toContain(path);
  });

  it.each([
    ['slider', 'track'],
    ['slider', 'thumb'],
    ['toggle', 'off'],
    ['toggle', 'on'],
    ['button', 'off'],
    ['button', 'on'],
  ])(
    'keeps the %s skin’s %s picture and lists the pasted control under its uses',
    async (kind, key) => {
      const session = makeSession();
      const source = await session.addAssetFile(picture('red'));
      const result = session.commit([
        {
          op: 'addNode',
          node: {
            type: `ui.${kind}`,
            id: 'custom1',
            style: { skin: { name: 'image', params: { [key]: path } } },
          },
        },
      ]);
      if (!result.ok) throw result.error;
      expect(copySelection(session, result.created)).toBe(true);
      session.loadStarter('pad');
      await session.addAssetFile(picture('blue'));
      expect(await paste(session)).toBe(true);
      const next = 'assets/picture-2.svg';
      const doc = session.doc.value;
      expect(assetsOf(doc.files)[next]?.hash).toBe(source?.hash);
      expect(doc.nodes.custom1?.style?.skin?.params?.[key]).toBe(next);
      expect(workAssetUses(doc).get(next)).toEqual(['custom1']);
    },
  );
});
