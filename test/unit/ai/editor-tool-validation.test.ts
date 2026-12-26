// Cover the three checks on a model edit together: Pi argument parsing, the
// bridge's early rejection, and the actual editor's transactional validation.
import { it, expect } from 'vite-plus/test';
import type { JsonObject } from '@earendil-works/pi-ai';
import { editRefusal } from '../../../bridge/pi/music-tools.ts';
import { availableBlocks } from '../../../src/ai/llm-workspace.ts';
import { editor } from './tool-editor.ts';
import { analyse } from '../../../src/sound/analysis.ts';
import { catalog } from '../../../src/sound/blocks/index.ts';
import { emptyLibrary, saveToLibrary } from '../../../src/work/library.ts';
import { assetsOf } from '../../../src/work/ui.ts';

it.each(availableBlocks(catalog))(
  'can describe and add $type through the public tools',
  async block => {
    const { call, edit } = editor();
    const { type } = block;
    expect((await call('kit_list_blocks', {})).text).toContain(type + ' — ');
    expect((await call('kit_describe_block', { type })).success).toBe(true);
    if (type === 'kit.voiceMix') await edit({ op: 'addNode', node: { type: 'kit.voiceIn' } });
    if (block.kind === 'part' || block.palette === 'inside')
      await edit(
        { op: 'addNode', node: { type: 'kit.gain', id: 'amp' } },
        { op: 'makePart', ids: ['amp'], id: 'tone', node: 'tone1' },
      );
    const node: JsonObject = { type, id: 'example' };
    if (block.kind === 'part') node.part = 'tone';
    if (block.palette === 'inside') node.inside = 'tone';
    const doc = await edit({ op: 'addNode', node });
    expect(doc.nodes.example?.type).toBe(type);
  },
);

it('rejects a failed codebox compile, then requires a new listen after the repair', async () => {
  const { edit, call, read } = editor({
    compile: async (_, doc) =>
      doc.nodes.box?.code?.includes('tanhh')
        ? { ok: false, message: 'box:2: unknown tanhh', issues: [] }
        : { ok: true, ms: 1 },
    render: async () => {
      const s = new Float32Array(4800);
      return { report: analyse([s, s], 48000), renderMs: 1 };
    },
  });
  const original = await edit(
    { op: 'addNode', node: { id: 'osc', type: 'den.oscillator' } },
    { op: 'addNode', node: { id: 'box', type: 'kit.codebox' } },
    { op: 'addNode', node: { id: 'out', type: 'kit.out' } },
    { op: 'connect', from: { node: 'osc', port: 'out' }, to: { node: 'box', port: 'in' } },
    { op: 'connect', from: { node: 'box', port: 'out' }, to: { node: 'out', port: 'left' } },
  );
  expect((await call('kit_listen', {})).success).toBe(true);
  const code =
    "import { defineSubgraph, type Node } from '@unworklet/core';\nexport default defineSubgraph(() => ({ tick(i: { in: Node<'f32'> }) { return { out: i.in.tanh() }; } }));";
  const write = (source: string) =>
    call('kit_write_codebox', {
      node: 'box',
      code: source,
      inputs: [{ id: 'in', type: 'signal' }],
      outputs: [{ id: 'out', type: 'signal' }],
    });
  expect((await write(code.replace('tanh', 'tanhh'))).text).toContain('box:2: unknown tanhh');
  expect(read()).toBe(original);
  expect((await write(code)).success).toBe(true);
  expect(read().nodes.box.code).toBe(code);
  const finish = () => call('kit_finish', { summary: 'Repaired the codebox.' });
  expect((await finish()).text).toContain('kit_listen');
  expect((await call('kit_listen', {})).success).toBe(true);
  expect((await finish()).success).toBe(true);
});

it('checks a code part again after a hidden control or a project asset changes', async () => {
  const checked: number[] = [];
  const { call, edit, read } = editor({
    look: async doc => {
      checked.push(doc.revision);
      return { issues: [], png: null, width: 100, height: 100, ms: 1 };
    },
    importFile: async url => ({
      url,
      asset: {
        id: 'assets/cover.png',
        name: 'cover.png',
        mime: 'image/png',
        bytes: 1200,
        hash: 'sha256-' + 'a'.repeat(64),
      },
    }),
  });
  const finish = async () => {
    const result = await call('kit_finish', { summary: 'Checked the screen.' });
    expect(result.success, result.text).toBe(true);
  };
  const setup = await edit(
    { op: 'addNode', node: { id: 'dial', type: 'ui.knob' } },
    {
      op: 'addElement',
      element: { kind: 'code', part: 'meter', rect: { x: 0, y: 0, w: 100, h: 100 } },
    },
  );
  expect(setup.nodes.dial.panel).toBeUndefined();
  await finish();
  const renamed = await edit({ op: 'setLabel', node: 'dial', label: 'Gain' });
  await finish();
  const imported = await call('kit_import_asset', { url: 'https://example.com/cover.png' });
  expect(imported.success, imported.text).toBe(true);
  const withAsset = read();
  await finish();
  // Moving the node only on the patch changes neither the control definition nor the files.
  await edit({ op: 'move', node: 'dial', pos: { x: 20, y: 80 } });
  await finish();
  expect(checked).toEqual([setup.revision, renamed.revision, withAsset.revision]);
});

it('can place a saved part, detach a copy, style its face and stack the original', async () => {
  const source = await editor().edit(
    { op: 'addNode', node: { id: 'amp', type: 'kit.gain' } },
    { op: 'makePart', ids: ['amp'], name: 'Tone', id: 'tone' },
  );
  const saved = saveToLibrary(emptyLibrary(), source, 'tone').entry;
  const { call, edit } = editor({ myParts: () => ({ parts: { tone: { ...saved, id: 'tone' } } }) });
  expect((await call('kit_list_blocks', {})).text).toContain('tone — Tone');
  const range = { min: 0, max: 1, unit: 'gain' };
  const doc = await edit(
    { op: 'placeMyPart', id: 'tone', node: 'tone1' },
    { op: 'placeMyPart', id: 'tone', node: 'tone2' },
    { op: 'detachPart', node: 'tone2', name: 'Solo' },
    { op: 'setCount', node: 'tone1', count: 2 },
    { op: 'updatePart', part: 'solo', labels: { gain: 'Level' }, ranges: { gain: range } },
    { op: 'putFace', node: 'tone2', at: { x: 20, y: 40 } },
    {
      op: 'addElement',
      element: { kind: 'text', id: 'title', text: 'TONE', rect: { x: 0, y: 0, w: 80, h: 20 } },
    },
    { op: 'makeScreenPart', ids: ['title'], name: 'Logo' },
  );
  expect(doc.nodes.tone1).toMatchObject({ part: 'tone', count: 2 });
  expect(doc.nodes.tone2.part).toBe('solo');
  expect(doc.parts.solo.params[0]).toMatchObject({ label: 'Level', range });
  expect(doc.ui.groups.tone2Face).toBeDefined();
  expect(doc.parts.logo.face).toBeDefined();
});

it('keeps typed settings, step gates, asset references and notes on creation and later edits', async () => {
  const { edit } = editor();
  const sound = 'assets/loop.wav';
  await edit(
    {
      op: 'addAsset',
      asset: {
        id: sound,
        name: 'loop.wav',
        mime: 'audio/wav',
        bytes: 16,
        hash: 'sha256-' + 'a'.repeat(64),
      },
    },
    {
      op: 'addNode',
      node: { id: 'voice', type: 'kit.voiceIn', config: { mode: 'mono', capacity: 4 } },
    },
    {
      op: 'addNode',
      node: { id: 'play', type: 'den.samplePlayer', config: { sound, loop: true } },
    },
    {
      op: 'addNode',
      node: {
        id: 'seq',
        type: 'kit.stepSequencer',
        config: { rows: 2, steps: 8 },
        values: { a1: true },
      },
    },
    {
      op: 'addNode',
      node: {
        id: 'dial',
        type: 'ui.knob',
        config: { min: 20, max: 4000, unit: 'Hz', scale: 'log' },
      },
    },
    { op: 'addNode', node: { id: 'delay', type: 'den.delayFx', config: { maxDelaySeconds: 2 } } },
    { op: 'addNode', node: { id: 'note', type: 'kit.comment', text: 'Loop' } },
  );
  const { nodes } = await edit(
    { op: 'setConfig', node: 'voice', key: 'mode', value: 'poly' },
    { op: 'setConfig', node: 'voice', key: 'capacity', value: 8 },
    { op: 'setConfig', node: 'play', key: 'loop', value: false },
    { op: 'setValue', node: 'seq', port: 'b2', value: true },
    { op: 'setConfig', node: 'dial', key: 'max', value: 8000 },
    { op: 'setConfig', node: 'delay', key: 'maxDelaySeconds', value: 5 },
    { op: 'setText', node: 'note', text: 'One shot' },
  );
  expect(nodes.voice?.config).toMatchObject({ mode: 'poly', capacity: 8 });
  expect(nodes.play?.config).toMatchObject({ sound, loop: false });
  expect(nodes.seq?.values).toMatchObject({ a1: true, b2: true });
  expect(nodes.dial?.config).toMatchObject({ min: 20, max: 8000, unit: 'Hz', scale: 'log' });
  expect(nodes.delay?.config.maxDelaySeconds).toBe(5);
  expect(nodes.note?.text).toBe('One shot');
});

it('places a custom screen and edits its code, bindings, artwork and styling without changing the sound', async () => {
  const { edit } = editor();
  const rect = { x: 0, y: 0, w: 100, h: 100 };
  const asset = 'assets/den-kit/wood.jpg';
  const before = await edit(
    { op: 'addNode', node: { id: 'dial', type: 'ui.knob', panel: rect } },
    { op: 'addAsset', asset: { id: asset } },
    { op: 'addElement', element: { id: 'photo', kind: 'image', asset, fit: 'cover', rect } },
    {
      op: 'addElement',
      element: { id: 'logo', kind: 'svg', svg: '<svg viewBox="0 0 10 10"></svg>', rect },
    },
    {
      op: 'addElement',
      element: { id: 'lights', kind: 'canvas', code: 'export default function draw(g) {}', rect },
    },
    { op: 'addElement', element: { id: 'reels', kind: 'code', part: 'reels', rect } },
    { op: 'addElement', element: { id: 'caption', kind: 'text', text: 'Delay', rect } },
  );
  const network = [{ origin: 'https://example.com', reason: 'Weather' }];
  const css = '.reel { color: blue; }';
  const style = {
    fill: [{ kind: 'color', color: '#ff0000' }],
    stroke: { color: '#ffffff', width: 1, style: 'solid' },
    shadows: [{ preset: 'glow', color: '#ff0000', blur: 10 }],
  };
  const textStyle = { shadows: [{ preset: 'engrave', color: '#101010', y: 1 }] };
  const doc = await edit(
    { op: 'wearLook', work: 'lofi' },
    { op: 'setNetwork', network },
    { op: 'setLook', look: { css, background: [{ kind: 'image', asset, fit: 'cover' }] } },
    { op: 'setStyle', node: 'dial', style: { skin: { name: 'ring' } } },
    {
      op: 'updateElement',
      id: 'caption',
      set: { text: 'Time {value}', bind: 'dial', style, textStyle },
    },
    { op: 'updateElement', id: 'reels', set: { props: { speed: 1.5 } } },
    { op: 'updateElement', id: 'lights', set: { props: { count: 3 } } },
  );
  expect(doc.edges).toEqual(before.edges);
  expect(doc.nodes.dial?.values).toEqual(before.nodes.dial?.values);
  expect(doc.nodes.dial?.style?.skin?.name).toBe('ring');
  expect(assetsOf(doc.files)[asset]).toBeDefined();
  expect(doc.ui).toMatchObject({
    network,
    look: { css },
    elements: {
      caption: { text: 'Time {value}', bind: 'dial', style, textStyle },
      reels: { kind: 'code', part: 'reels', props: { speed: 1.5 } },
      lights: { kind: 'canvas', props: { count: 3 } },
      photo: { kind: 'image', asset },
      logo: { kind: 'svg' },
    },
  });
});

it('publishes a knob without a cable in the same batch that adds and sets its module', async () => {
  const target = { node: 'filter1', port: 'resonance' };
  const doc = await editor().edit(
    { op: 'addNode', node: { id: 'filter1', type: 'den.filter' } },
    { op: 'setValue', ...target, value: 2 },
    { op: 'addControl', for: target, label: 'Resonance', publish: true },
  );
  expect(doc.nodes.filter1.values.resonance).toBe(2);
  expect(doc.nodes.knob1).toMatchObject({ type: 'ui.knob', binding: target });
  expect(Object.values(doc.edges)).toEqual([]);
});

it('wires the knob to the input with one cable when publish is false', async () => {
  const target = { node: 'filter1', port: 'resonance' };
  const doc = await editor().edit(
    { op: 'addNode', node: { id: 'filter1', type: 'den.filter' } },
    { op: 'addControl', for: target, publish: false },
  );
  expect(doc.nodes.knob1.binding).toBeUndefined();
  expect(Object.values(doc.edges)).toMatchObject([
    { from: { node: 'knob1', port: 'out' }, to: target },
  ]);
});

it('refuses unknown fields even on a published control', () => {
  const target = { node: 'filter1', port: 'resonance' };
  const ops = [
    { op: 'addNode', node: { id: 'filter1', type: 'den.filter' } },
    { op: 'addControl', for: target, publish: true, fromInspector: true },
  ];
  expect(editRefusal({ ops })).toMatchObject({
    index: 2,
    count: 2,
    rule: 'addControl.extra_field',
  });
});

it('refuses malformed nodes without discarding real control, stacking or DSP fields', () => {
  const cases = [
    [{ type: 'den.delayFx', config: false }, 'config.expected_object'],
    [{ type: 'den.delayFx', values: true }, 'values.expected_object'],
    [
      { type: 'den.delayFx', values: { timeLeftSeconds: 'slow' } },
      'values.expected_number_or_boolean',
    ],
    [{ type: 'den.delayFx', maxDelaySeconds: 4 }, 'extra_field'],
    [{ type: 'kit.part', iface: {} }, 'extra_field'],
    [{ type: 'kit.comment', text: 42 }, 'text.expected_string'],
    [{ type: 'kit.codebox', code: [] }, 'code.expected_string'],
    [{ type: 'ui.knob', pos: { x: 4 } }, 'pos.expected_point'],
  ] as const;
  for (const [node, reason] of cases) {
    const ops = [
      { op: 'setName', name: 'No changes' },
      { op: 'addNode', node },
    ];
    expect(editRefusal({ ops })).toMatchObject({
      index: 2,
      count: 2,
      rule: 'addNode.node.' + reason,
    });
  }
  const nodes = [
    {
      type: 'ui.knob',
      pos: { x: 0, y: 0 },
      panel: { x: 0, y: 0, w: 60, h: 60 },
      style: { skin: { name: 'ring' } },
    },
    {
      type: 'kit.codebox',
      code: 'source',
      ports: { inputs: [], outputs: [{ id: 'out', type: 'signal' }] },
    },
    {
      type: 'kit.gain',
      stepped: ['gain'],
      count: 3,
      spread: { gain: { kind: 'range', amount: 0.25 } },
    },
  ];
  expect(editRefusal({ ops: nodes.map(node => ({ op: 'addNode', node })) })).toBeUndefined();
});

it('keeps stack internals and private editor operations out of model edits', async () => {
  const { ws, call, read } = editor();
  const original = read();
  for (const type of ['kit.stackSum', 'kit.stackGate', 'kit.copyConst', 'kit.splayN']) {
    expect((await call('kit_describe_block', { type })).success).toBe(false);
    const result = await call('kit_apply_ops', {
      ops: [
        { op: 'setName', name: 'Unwanted' },
        { op: 'addNode', node: { type } },
      ],
    });
    expect(result.success).toBe(false);
    expect(result.text).toContain('kit_list_blocks');
    expect(read()).toBe(original);
  }
  // Even a caller that bypassed Pi cannot replace a pod write with an editor intent.
  const ops = [{ op: 'setProjectFiles', files: { 'src/parts/reels.ts': 'export default 1;' } }];
  expect(editRefusal({ ops })?.rule).toBe('batch.op.unsupported');
  expect((await ws.call('kit_apply_ops', { ops })).success).toBe(false);
  expect(read()).toBe(original);
});

it('rejects invalid settings, network declarations, files and missing library entries atomically', async () => {
  const { call, read } = editor();
  const before = read();
  const invalid: JsonObject[] = [
    { op: 'addNode', node: { type: 'kit.voiceIn', config: { capacity: 17 } } },
    { op: 'addNode', node: { type: 'den.delayFx', config: { maxDelaySeconds: 99 } } },
    { op: 'addNode', node: { type: 'den.samplePlayer', config: { sound: 'assets/missing.wav' } } },
    { op: 'setNetwork', network: [{ origin: 'https://example.com/path', reason: 'Weather' }] },
    { op: 'setNetwork', network: [{ origin: 'https://example.com', reason: ' ' }] },
    { op: 'addAsset', asset: { id: 'assets/file.svg' } },
    { op: 'placeMyPart', id: 'missing' },
    {
      op: 'addElement',
      element: { kind: 'code', part: 'wrong/name', rect: { x: 0, y: 0, w: 20, h: 20 } },
    },
  ];
  for (const op of invalid) {
    const result = await call('kit_apply_ops', { ops: [{ op: 'setName', name: 'Unwanted' }, op] });
    expect(result.success, JSON.stringify(op)).toBe(false);
    expect(result.text).not.toContain('Tool failed');
    expect(read()).toBe(before);
  }
});
