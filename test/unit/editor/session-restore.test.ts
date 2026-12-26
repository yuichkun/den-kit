// Opening the work the editor saved: the same document as when it was saved, its
// revision included; within a session the revision only goes up.
import { describe, expect, it } from 'vite-plus/test';
import { hostRecords } from '../../../src/editor/records.ts';
import { KitSession, RECORD_PREFIX, type StorageLike } from '../../../src/editor/session.ts';
import type { Storage } from '../../../src/host/index.ts';
import { pluginSpec } from '../../../src/screen/build.ts';
import { controlFor } from '../../../src/screen/controls.ts';
import { catalog } from '../../../src/sound/blocks/index.ts';
import { AssetStore } from '../../../src/work/asset-store.ts';
import { sha256 } from '../../../src/work/files.ts';
import { hashString } from '../../../src/work/hash.ts';
import { applyIntents, type Intent } from '../../../src/work/ops.ts';
import { emptyDocument } from '../../../src/work/schema.ts';
import { starter } from '../../../src/work/starters.ts';
import { WORK_FILE_FORMAT, WORK_FILE_VERSION, writeWorkFile } from '../../../src/work/work-file.ts';
import { writeZip } from '../../../src/work/zip.ts';

function memoryStorage(): StorageLike {
  const data = new Map<string, string>();
  return {
    getItem: key => data.get(key) ?? null,
    setItem: (key, value) => void data.set(key, value),
    removeItem: key => void data.delete(key),
  };
}
const session = (storage: StorageLike, assets?: AssetStore) =>
  new KitSession({
    storage,
    assets,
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

describe('importing a work file', () => {
  it('opens as another work, never with the id its file brings; undo goes back to the work before', async () => {
    const storage = memoryStorage();
    const from = session(storage);
    from.restore('bass');
    from.commit([{ op: 'setName', name: 'Elsewhere' }]);
    const here = session(memoryStorage());
    here.restore('bass');
    const id = here.doc.value.id;
    here.keepConversation('original');
    // The file says it is the work open here.
    const file = (await writeWorkFile({ ...from.doc.value, id }, async () => null)).bytes;
    const claims: string[] = [];
    here.lock.claim = async (work: string) => {
      claims.push(work);
      return true;
    };
    expect(await here.importWork(file)).toBe(true);
    expect(here.doc.value.name).toBe('Elsewhere');
    const opened = here.doc.value.id;
    expect([opened === id, opened === from.doc.value.id]).toEqual([false, false]);
    expect(here.conversation.value).toBeNull();
    here.keepConversation('imported');
    // This window holds the opened work now, and the work before again when the import is undone.
    expect(claims).toEqual([opened]);
    here.undo();
    expect([here.doc.value.id, here.doc.value.name]).toEqual([id, 'Bass']);
    expect(here.conversation.value).toBe('original');
    expect(claims).toEqual([opened, id]);
    here.redo();
    expect([here.doc.value.id, here.doc.value.name]).toEqual([opened, 'Elsewhere']);
    expect(here.conversation.value).toBe('imported');
    expect(claims).toEqual([opened, id, opened]);
  });
  it('of a work like the open one is still one step: undo goes back to the work before', async () => {
    const here = session(memoryStorage());
    here.restore('bass');
    here.replace(emptyDocument('Untitled'), 'New patch');
    const id = here.doc.value.id;
    // The empty work's own file: alike in all but the work, so the replacement has no operations.
    const file = (await writeWorkFile(here.doc.value, async () => null)).bytes;
    expect(await here.importWork(file)).toBe(true);
    expect(here.doc.value.id).not.toBe(id);
    here.undo();
    expect(here.doc.value.id).toBe(id);
    here.undo();
    expect(here.doc.value.name).toBe('Bass');
  });
  it('undone after another window opened the work before, says so and saves nothing', async () => {
    const storage = memoryStorage();
    const here = session(storage);
    here.restore('bass');
    const file = (await writeWorkFile({ ...here.doc.value, name: 'Elsewhere' }, async () => null))
      .bytes;
    here.saveNow();
    const saved = storage.getItem(`${RECORD_PREFIX}work`);
    expect(await here.importWork(file)).toBe(true);
    // Another window holds the work before now.
    here.lock.claim = async () => false;
    here.undo();
    await new Promise(r => setTimeout(r, 0));
    expect(here.refused.value).toBe('“Bass” is open in another den-kit window.');
    here.saveNow();
    expect(storage.getItem(`${RECORD_PREFIX}work`)).toBe(saved);
  });
  it('holds the import from the file read and keeps a work restored by undo', async () => {
    const here = session(memoryStorage());
    here.restore('bass');
    here.loadStarter('pad');
    const { bytes } = await writeWorkFile(emptyDocument('From file'), async () => null);
    const file = new File([new Uint8Array(bytes)], 'work.denkit');
    let finishRead!: (buffer: ArrayBuffer) => void;
    file.arrayBuffer = () => new Promise(resolve => (finishRead = resolve));
    const pending = here.importWork(file);
    expect(here.importing.value).toBe(true);
    expect(await here.importWork(bytes)).toBe(false);
    here.undo();
    finishRead(new Uint8Array(bytes).buffer);
    expect(await pending).toBe(false);
    expect(here.doc.value.name).toBe('Bass');
    expect(here.history.canUndo).toBe(false);
    expect(here.history.canRedo).toBe(true);
    expect(here.importing.value).toBe(false);
  });
  it('is refused with the reason when its files cannot be kept, and the work stays as it was', async () => {
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 1, 2]);
    const hash = await sha256(png);
    const asset = { id: 'assets/dot.png', name: 'dot.png', mime: 'image/png', bytes: 14, hash };
    const doc = applyIntents(starter('bass', catalog), [{ op: 'addAsset', asset }], catalog).doc;
    const file = (await writeWorkFile(doc, async () => png)).bytes;
    const full = new AssetStore({
      readContent: async () => null,
      writeContent: async () => {
        throw new Error('the disk is full');
      },
    });
    const here = session(memoryStorage(), full);
    here.restore('pad');
    const before = here.doc.value;
    expect(await here.importWork(file)).toBe(false);
    expect(here.doc.value).toBe(before);
    expect(here.importing.value).toBe(false);
    expect(here.history.canUndo).toBe(false);
    expect(here.toasts.value.map(t => t.text)).toContain(
      'Import refused: its files could not be kept (the disk is full).',
    );
  });
});

describe.each(['work file', 'patch text'] as const)('importing %s', source => {
  function open(here: KitSession, document: unknown) {
    if (source === 'patch text') return here.importText(JSON.stringify(document));
    const record = JSON.stringify({
      format: WORK_FILE_FORMAT,
      version: WORK_FILE_VERSION,
      document,
    });
    return here.importWork(
      writeZip([{ path: 'work.json', data: new TextEncoder().encode(record) }]),
    );
  }

  it.each(['nodes', 'edges', 'ui', 'files'])(
    'keeps the open work when %s is missing or malformed',
    async key => {
      const storage = memoryStorage();
      const here = session(storage);
      here.restore('bass');
      here.saveNow();
      const before = here.doc.value;
      for (const value of [undefined, 'x', null, []]) {
        expect(await open(here, { ...emptyDocument(), [key]: value })).toBe(false);
        expect(here.toasts.value.at(-1)).toMatchObject({
          kind: 'error',
          text: 'Import refused: The work file is damaged (its patch could not be read).',
        });
        expect(here.doc.value).toBe(before);
        expect(here.history.canUndo).toBe(false);
      }
      here.saveNow();
      const again = session(storage);
      expect(again.restore()).toBe(true);
      expect(again.doc.value).toEqual(before);
    },
  );

  it('opens an intentionally empty work', async () => {
    const here = session(memoryStorage());
    here.restore('bass');
    expect(await open(here, emptyDocument('Blank canvas'))).toBe(true);
    expect(here.doc.value).toMatchObject({ name: 'Blank canvas', nodes: {} });
    expect(Object.keys(here.doc.value.nodes)).toHaveLength(0);
  });

  it('keeps readable modules and reports a dropped module and cable', async () => {
    const here = session(memoryStorage());
    const doc = starter('bass', catalog);
    expect(
      await open(here, {
        ...doc,
        nodes: { ...doc.nodes, incomplete: {} },
        edges: { ...doc.edges, incomplete: {} },
      }),
    ).toBe(true);
    expect(here.doc.value.nodes).toEqual(doc.nodes);
    expect(here.doc.value.edges).toEqual(doc.edges);
    expect(here.toasts.value.map(t => t.text)).toEqual([
      'Dropped node "incomplete": missing type.',
      'Dropped a malformed cable.',
    ]);
  });
});

describe('opening a work after undoing a request that crossed a manual edit', () => {
  const drive: Intent = { op: 'addNode', node: { id: 'drive1', type: 'den.drive' } };
  const box: Intent = { op: 'addNode', node: { id: 'box1', type: 'kit.codebox' } };
  const codeboxInput = (id: string): Extract<Intent, { op: 'setCode' }> => ({
    op: 'setCode',
    node: 'box1',
    code: `import { defineSubgraph, type Node } from '@unworklet/core';
export default defineSubgraph(() => ({
  tick(i: { in: Node<'f32'>; ${id}: Node<'f32'> }) { return { out: i.in.mul(i.${id}) }; },
}));`,
    ports: {
      inputs: [
        { id: 'in', type: 'signal' },
        { id, type: 'signal' },
      ],
      outputs: [{ id: 'out', type: 'signal' }],
    },
  });
  const input = codeboxInput('level');
  const mix = codeboxInput('mix');
  const renameMix: Intent = { ...input, renames: { inputs: { mix: 'level' } } };
  const oldInput = { node: 'box1', port: 'mix' };
  const axes = { x: 'knob1', y: 'knob2' };
  const panel = { x: 12, y: 16, w: 128, h: 128 };
  type Step = Intent | ((s: KitSession) => Intent[]);
  const knob =
    (node: string, port: string, publish = true) =>
    (s: KitSession) =>
      controlFor(s.doc.value, catalog, { node, port, publish }).intents;
  const published =
    (id: string, type: string, port: string): Step =>
    () => [
      { op: 'addNode', node: { id, type } },
      {
        op: 'addNode',
        node: { id: 'knob1', type: 'ui.knob', panel, binding: { node: id, port } },
      },
    ];
  const filter = published('filter2', 'den.filter', 'resonance');
  const place = (node: string): Intent => ({ op: 'move', node, pos: { x: 0, y: 342 } });
  type Scenario = { setup?: Step; request: Step[]; edit: Step; finish?: Intent };
  const replaceAmount = {
    setup: () => [
      box,
      codeboxInput('amount'),
      {
        op: 'connect',
        from: { node: 'filter1', port: 'out' },
        to: { node: 'box1', port: 'amount' },
      },
    ],
    request: [
      { ...mix, renames: { inputs: { amount: 'mix' } } },
      { op: 'disconnectInput', to: oldInput },
      input,
    ],
    edit: knob('box1', 'level'),
  } satisfies Scenario;
  const scenarios: Record<string, Scenario> = {
    'publish the input of a new module': { request: [drive], edit: knob('drive1', 'gain') },
    'publish a new module’s input after the request placed it': {
      request: [drive, place('drive1')],
      edit: knob('drive1', 'gain'),
    },
    'publish a disconnected input': {
      request: [{ op: 'disconnectInput', to: { node: 'cut1', port: 'octaves' } }],
      edit: knob('cut1', 'octaves'),
    },
    'rename a wired knob whose cable reuses the id of a disconnected cable': {
      setup: () => [
        { op: 'addNode', node: { id: 'lfo1', type: 'den.lfo' } },
        {
          op: 'connect',
          from: { node: 'lfo1', port: 'out' },
          to: { node: 'filter1', port: 'resonance' },
        },
      ],
      request: [
        { op: 'disconnectInput', to: { node: 'filter1', port: 'resonance' } },
        knob('gain1', 'gain', false),
      ],
      edit: { op: 'setLabel', node: 'knob1', label: 'Volume' },
      finish: { op: 'setLabel', node: 'osc1', label: 'Saw' },
    },
    'publish a new codebox input': { setup: box, request: [input], edit: knob('box1', 'level') },
    'publish an input renamed by a second codebox edit': {
      setup: box,
      request: [mix, renameMix],
      edit: knob('box1', 'level'),
    },
    'publish a codebox input that replaces a disconnected input': {
      setup: () => [
        box,
        mix,
        { op: 'connect', from: { node: 'filter1', port: 'out' }, to: oldInput },
      ],
      request: [{ op: 'disconnectInput', to: oldInput }, input],
      edit: knob('box1', 'level'),
    },
    'publish a codebox input after renaming, disconnecting and replacing its predecessor':
      replaceAmount,
    'republish a renamed codebox input after removing its old knob': {
      setup: () => [
        box,
        mix,
        { op: 'setValue', node: 'box1', port: 'mix', value: 0.35 },
        { op: 'setCount', node: 'box1', count: 2 },
        { op: 'setSpread', node: 'box1', port: 'mix', spread: { kind: 'range', amount: 0.1 } },
        { op: 'addNode', node: { id: 'oldKnob', type: 'ui.knob', panel, binding: oldInput } },
      ],
      request: [
        { op: 'setGlide', node: 'box1', port: 'in', glide: false },
        { op: 'setGlide', node: 'box1', port: 'mix', glide: false },
        { op: 'removeNode', id: 'oldKnob' },
        renameMix,
      ],
      edit: knob('box1', 'level'),
    },
    'publish an input added by a setting': {
      setup: { op: 'addNode', node: { id: 'mixer1', type: 'kit.mix' } },
      request: [{ op: 'setConfig', node: 'mixer1', key: 'channels', value: 5 }],
      edit: knob('mixer1', 'level5'),
    },
    'wire a new codebox input': {
      setup: box,
      request: [input],
      edit: knob('box1', 'level', false),
    },
    'assign two new wired knobs to a pad': {
      setup: { op: 'addNode', node: { id: 'pad1', type: 'ui.xy', panel } },
      request: [knob('filter1', 'resonance', false), knob('gain1', 'gain', false)],
      edit: { op: 'setXYBindings', node: 'pad1', bindings: axes },
    },
    'add a pad for two new published knobs': {
      request: [drive, knob('drive1', 'gain'), knob('gain1', 'gain')],
      edit: { op: 'addNode', node: { id: 'pad1', type: 'ui.xy', panel, xyBindings: axes } },
    },
    'republish an input after removing a knob linked to a pad': {
      setup: () => [
        {
          op: 'addNode',
          node: { id: 'axisX', type: 'ui.knob', panel, binding: { node: 'gain1', port: 'gain' } },
        },
        { op: 'addNode', node: { id: 'axisY', type: 'ui.knob', panel } },
        {
          op: 'addNode',
          node: { id: 'pad1', type: 'ui.xy', panel, xyBindings: { x: 'axisX', y: 'axisY' } },
        },
      ],
      request: [{ op: 'removeNode', id: 'axisX' }],
      edit: knob('gain1', 'gain'),
    },
    'rename a delay knob published with its module': {
      request: [published('echo1', 'den.delayFx', 'mix')],
      edit: { op: 'setLabel', node: 'knob1', label: 'Manual mix' },
    },
    'rename a filter knob published with its module': {
      request: [filter],
      edit: { op: 'setLabel', node: 'knob1', label: 'Peak' },
    },
    'move a filter knob published with its module': {
      request: [filter, place('filter2')],
      edit: { op: 'setRect', id: 'knob1', rect: { ...panel, x: 200 } },
    },
  };
  it.each([false, true])(
    'keeps the manual knob on top after redo (separate rename: %s)',
    rename => {
      const s = session(memoryStorage());
      s.restore('bass');
      const ai = { author: { kind: 'ai-llm', take: 'rq' }, group: 'rq' } as const;
      const add = (node: string, port: string) =>
        controlFor(s.doc.value, catalog, { node, port, panel, publish: true }).intents;
      expect(s.commit(add('filter1', 'resonance'), ai).ok).toBe(true);
      expect(s.commit(add('gain1', 'gain')).ok).toBe(true);
      if (rename)
        expect(s.commit([{ op: 'setLabel', node: 'knob1', label: 'Peak' }]).ok).toBe(true);
      const edited = s.doc.value;
      expect(s.commit([{ op: 'setValue', node: 'gain1', port: 'gain', value: 0.2 }], ai).ok).toBe(
        true,
      );
      const end = s.doc.value;
      expect(end.ui.order).toEqual(['knob1', 'knob2']);
      expect(s.undo()?.group).toBe('rq');
      if (rename) {
        expect(s.doc.value).toEqual({ ...edited, revision: s.doc.value.revision });
        s.undo();
      }
      expect(s.doc.value.ui.order).toEqual(['knob2']);
      const manual = s.doc.value;
      s.undo();
      expect(s.doc.value.ui.order).toEqual([]);
      s.redo();
      expect(s.doc.value).toEqual({ ...manual, revision: s.doc.value.revision });
      if (rename) {
        s.redo();
        expect(s.doc.value).toEqual({ ...edited, revision: s.doc.value.revision });
        const count = s.history.peek()!.ops.length;
        s.undo();
        expect(s.doc.value).toEqual({ ...manual, revision: s.doc.value.revision });
        s.redo();
        expect(s.history.peek()!.ops).toHaveLength(count);
        expect(s.doc.value).toEqual({ ...edited, revision: s.doc.value.revision });
      }
      s.redo();
      expect(s.doc.value).toEqual({ ...end, revision: s.doc.value.revision });
    },
  );

  it('keeps only the moved control and its target from the same batch', () => {
    const s = session(memoryStorage());
    s.restore();
    const start = s.doc.value;
    const ai = { author: { kind: 'ai-llm', take: 'rq' }, group: 'rq' } as const;
    const control = (id: string, node: string): Intent => ({
      op: 'addNode',
      node: { id, type: 'ui.knob', panel, binding: { node, port: 'gain' } },
    });
    expect(s.commit([control('discard', 'gain1'), drive, control('keep', 'drive1')], ai).ok).toBe(
      true,
    );
    expect(s.commit([{ op: 'setRect', id: 'keep', rect: { ...panel, x: 200 } }]).ok).toBe(true);
    expect(s.commit([{ op: 'setLabel', node: 'osc1', label: 'Saw' }], ai).ok).toBe(true);
    const end = s.doc.value;
    s.undo();
    expect(s.doc.value.ui.order).toEqual(['keep']);
    expect(s.doc.value.nodes.discard).toBeUndefined();
    expect(s.doc.value.nodes.drive1).toBeDefined();
    s.undo();
    expect(s.doc.value).toEqual({ ...start, revision: s.doc.value.revision });
    s.redo();
    expect(s.doc.value.ui.order).toEqual(['keep']);
    s.redo();
    expect(s.doc.value).toEqual({ ...end, revision: s.doc.value.revision });
  });

  function expectReopens(s: KitSession, storage: StorageLike) {
    const { items } = pluginSpec(s.doc.value, catalog, s.generated.value);
    s.saveNow();
    const reopened = session(storage);
    expect(reopened.restore()).toBe(true);
    expect(reopened.doc.value).toEqual(s.doc.value);
    expect(reopened.commit([{ op: 'addNode', node: { type: 'kit.gain' } }]).ok).toBe(true);
    return items;
  }

  it.each([
    { remove: false, hidden: false },
    { remove: false, hidden: true },
    { remove: true, hidden: false },
    { remove: true, hidden: true },
  ])(
    'keeps the background behind a manual knob (remove=$remove, hidden=$hidden)',
    ({ remove, hidden }) => {
      const storage = memoryStorage();
      const s = session(storage);
      s.restore('bass');
      const ai = { author: { kind: 'ai-llm', take: 'rq' }, group: 'rq' } as const;
      const { width: w, height: h } = s.doc.value.panel;
      const add: Intent = {
        op: 'addElement',
        element: {
          id: 'back',
          kind: 'shape',
          shape: 'rect',
          hidden,
          rect: { x: 0, y: 0, w, h },
          style: { fill: [{ kind: 'color', color: '#222' }] },
        },
      };
      if (remove) expect(s.commit([add]).ok).toBe(true);
      const start = s.doc.value;
      expect(s.commit([remove ? { op: 'removeElement', id: 'back' } : add], ai).ok).toBe(true);
      const edit = knob('gain1', 'gain')(s);
      const manual = applyIntents(start, edit, catalog).doc;
      expect(s.commit(edit).ok).toBe(true);
      expect(s.commit([{ op: 'setLabel', node: 'osc1', label: 'Saw' }], ai).ok).toBe(true);
      const end = s.doc.value;

      function check(expected: typeof start) {
        const items = expectReopens(s, storage);
        expect(items.map(item => item.id)).toEqual(
          expected.ui.order.filter(id => !hidden || id !== 'back'),
        );
        expect(s.doc.value).toEqual({ ...expected, revision: s.doc.value.revision });
      }
      s.undo();
      check(manual);
      s.undo();
      check(start);
      s.redo();
      check(manual);
      s.redo();
      check(end);
    },
  );

  it.each(['new id', 'reuse id', 'reuse id twice'])(
    'undoes separate cables after publishing a replacement input (%s)',
    async mode => {
      const storage = memoryStorage();
      const s = session(storage);
      s.restore('bass');
      const snapshot = () => ({ ...s.doc.value, revision: 0 });
      const ai = { author: { kind: 'ai-llm', take: 'rq' }, group: 'rq' } as const;
      expect(s.commit(replaceAmount.setup()).ok).toBe(true);
      const start = snapshot();
      expect(start.edges.e14?.to).toEqual({ node: 'box1', port: 'amount' });
      for (const step of replaceAmount.request) expect(s.commit([step], ai).ok).toBe(true);
      expect(s.commit(replaceAmount.edit(s)).ok).toBe(true);
      const afterPublish = snapshot();
      const from = { node: 'osc1', port: 'out' };
      const to = { node: 'filter1', port: 'resonance' };
      const cable: Intent = { op: 'connect', from, to };
      if (mode === 'new id') cable.id = 'independent';
      expect(s.commit([cable]).ok).toBe(true);
      expect(s.doc.value.edges[cable.id ?? 'e14']).toMatchObject({ from, to });
      const edits = [snapshot()];
      if (mode === 'reuse id twice') {
        expect(s.commit([{ op: 'disconnectInput', to }]).ok).toBe(true);
        edits.push(snapshot());
        const next = { node: 'box1', port: 'in' };
        expect(s.commit([{ op: 'connect', from, to: next }]).ok).toBe(true);
        expect(s.doc.value.edges.e14?.to).toEqual(next);
        edits.push(snapshot());
      }
      expect(s.commit([{ op: 'setValue', node: 'gain1', port: 'gain', value: 0.2 }], ai).ok).toBe(
        true,
      );
      const end = snapshot();

      for (const expected of edits.toReversed()) {
        s.undo();
        expect(snapshot()).toEqual(expected);
      }
      s.undo();
      expect(snapshot()).toEqual(afterPublish);
      expectReopens(s, storage);
      const imported = session(memoryStorage());
      imported.restore('bass');
      const { bytes } = await writeWorkFile(s.doc.value, async () => null);
      expect(await imported.importWork(bytes)).toBe(true);
      const { id, revision } = imported.doc.value;
      expect(imported.doc.value).toEqual({ ...afterPublish, id, revision });
      s.undo();
      expect(snapshot()).toEqual(start);
      for (const expected of [afterPublish, ...edits, end]) {
        s.redo();
        expect(snapshot()).toEqual(expected);
      }
    },
  );

  it.each([
    { node: 'tone1', control: 'manual', publish: true, move: false },
    { node: 'tone2', control: 'manual', publish: true, move: false },
    ...['same batch', 'same request'].flatMap(control =>
      [true, false].flatMap(publish =>
        [true, false].map(move => ({ node: 'tone1', control, publish, move })),
      ),
    ),
  ])(
    'undoes edits to a new part parameter on $node in order ($control, publish=$publish, move=$move)',
    ({ node, control, publish, move }) => {
      const storage = memoryStorage();
      const s = session(storage);
      s.restore('bass');
      const snapshot = () => ({ ...s.doc.value, revision: 0 });
      const ai = { author: { kind: 'ai-llm', take: 'rq' }, group: 'rq' } as const;
      expect(
        s.commit([
          { op: 'makePart', ids: ['osc1', 'filter1'], name: 'Tone' },
          { op: 'addNode', node: { id: 'lvl1', type: 'kit.gain', inside: 'tone' } },
        ]).ok,
      ).toBe(true);
      const start = snapshot();
      const parameter: Intent = {
        op: 'addParam',
        part: 'tone',
        node: 'lvl1',
        port: 'gain',
        id: 'level',
      };
      const add: Intent[] = [];
      if (control === 'same batch') add.push(parameter);
      else expect(s.commit([parameter], ai).ok).toBe(true);
      if (node === 'tone2')
        add.push({ op: 'addNode', node: { id: node, type: 'kit.part', part: 'tone' } });
      const doc = add.length ? applyIntents(s.doc.value, add, catalog).doc : s.doc.value;
      const { id, intents } = controlFor(doc, catalog, { node, port: 'level', publish });
      add.push(...intents);
      let edit = add;
      if (control !== 'manual') {
        expect(s.commit(add, ai).ok).toBe(true);
        edit = move
          ? [{ op: 'setRect', id, rect: { ...panel, x: 200 } }]
          : [{ op: 'setLabel', node: id, label: 'Volume' }];
      }
      const beforeManual = snapshot();
      expect(s.commit(edit).ok).toBe(true);
      const afterManual = snapshot();
      expect(s.commit([{ op: 'setValue', node: 'gain1', port: 'gain', value: 0.2 }], ai).ok).toBe(
        true,
      );
      const end = snapshot();

      s.undo();
      expect(snapshot()).toEqual(afterManual);
      expectReopens(s, storage);
      s.undo();
      expect(snapshot()).toEqual(beforeManual);
      s.undo();
      expect(snapshot()).toEqual(start);
      for (const expected of [beforeManual, afterManual, end]) {
        s.redo();
        expect(snapshot()).toEqual(expected);
      }
    },
  );

  for (const [name, { setup, request, edit, finish }] of Object.entries(scenarios))
    it(name, () => {
      const storage = memoryStorage();
      const s = session(storage);
      s.restore('bass');
      const snapshot = () => ({ ...s.doc.value, revision: 0 });
      function commit(step: Step, ai = false) {
        const result = s.commit(
          typeof step === 'function' ? step(s) : [step],
          ai ? { author: { kind: 'ai-llm', take: 'request' }, group: 'request' } : {},
        );
        if (!result.ok) throw result.error;
      }
      if (setup) commit(setup);
      const start = snapshot();
      for (const step of request) commit(step, true);
      commit(edit);
      const manual = snapshot();
      commit(finish ?? { op: 'setValue', node: 'gain1', port: 'gain', value: 0.2 }, true);
      const end = snapshot();

      expect(s.undo()?.group).toBe('request');
      expect(snapshot()).toEqual(manual);
      expect(s.toasts.value.at(-1)?.text).toContain('Undone, except');
      expectReopens(s, storage);

      s.undo();
      expect(snapshot()).toEqual(start);
      s.redo();
      expect(snapshot()).toEqual(manual);
      s.redo();
      expect(snapshot()).toEqual(end);
    });
});

describe('opening the saved work', () => {
  it('recovers readable modules from an autosave with a malformed file tree', () => {
    const storage = memoryStorage();
    const doc = starter('pad', catalog);
    const text = JSON.stringify({ ...doc, files: 'x' });
    storage.setItem(
      `${RECORD_PREFIX}work`,
      JSON.stringify({ savedAt: 1, checksum: hashString(text), text }),
    );
    const here = session(storage);
    expect(here.restore('bass')).toBe(true);
    expect(here.doc.value.name).toBe(doc.name);
    expect(here.doc.value.nodes).toEqual(doc.nodes);
    expect(here.doc.value.files).toEqual({});
  });

  it('gives back the document as it was saved, its revision included', () => {
    const storage = memoryStorage();
    const first = session(storage);
    first.restore('bass');
    for (const value of [0.5, 1, 2])
      first.commit([{ op: 'setValue', node: 'filter1', port: 'resonance', value }]);
    first.saveNow();
    const saved = first.doc.value;
    expect(saved.revision).toBeGreaterThan(3);
    const again = session(storage);
    expect(again.restore('bass')).toBe(true);
    expect(again.doc.value).toEqual(saved);
    // Loading a starter over it is a later revision.
    again.replace({ ...starter('pad', catalog), id: 'other' }, 'Pad');
    expect(again.doc.value.revision).toBe(saved.revision + 1);
  });

  it('a saved work the host cannot give back at start is not saved over', async () => {
    const data = new Map<string, string>();
    let unreadable = false;
    const host: Storage = {
      read: async key => {
        if (unreadable) throw new Error('EBUSY');
        return data.get(key) ?? null;
      },
      write: async (key, value) => void data.set(key, value),
      remove: async key => void data.delete(key),
      keys: async prefix => [...data.keys()].filter(k => k.startsWith(prefix)),
      readContent: async () => null,
      writeContent: async () => undefined,
      listContents: async () => [],
      removeContent: async () => undefined,
    };
    const records = await hostRecords(host, RECORD_PREFIX);
    const first = session(records);
    first.restore('bass');
    first.commit([{ op: 'setName', name: 'My song' }]);
    first.saveNow();
    await records.flush();
    const saved = [...data.values()].join();

    unreadable = true;
    const later = await hostRecords(host, RECORD_PREFIX);
    const again = session(later);
    expect(again.restore('bass')).toBe(false);
    again.saveNow();
    await expect(later.flush()).rejects.toThrow(/Not saved/);
    expect([...data.values()].join()).toBe(saved);
    expect(saved).toContain('My song');
  });
});
