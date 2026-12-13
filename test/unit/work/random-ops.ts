// Operations that do not fit the work, for random-ops-check.test.ts and the AI's
// tool in test/unit/ai/random-ops-ai.test.ts: a seeded generator, a work with
// something of every kind in it, for every operation type the ways each field of it
// can be wrong, and lists that are wrong only together. A case is a list of intents
// that the work must refuse as a whole. Free text (labels, comment text, part and
// file names, reasons) is left out: a value that is not text is turned into text.
import { catalog } from '../../../src/sound/blocks/index.ts';
import { extractBundle } from '../../../src/work/library.ts';
import { applyIntents, type Intent } from '../../../src/work/ops.ts';
import type { PatchDocument } from '../../../src/work/schema.ts';
import { starter } from '../../../src/work/starters.ts';

/** mulberry32: the same seed gives the same cases on every machine. */
export function rng(seed: number) {
  let a = seed >>> 0;
  const next = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return {
    next,
    int: (n: number) => Math.floor(next() * n),
    pick: <T>(list: readonly T[]): T => list[Math.floor(next() * list.length)]!,
  };
}
export type Rng = ReturnType<typeof rng>;

const HASH = `sha256-${'d'.repeat(64)}`;

/**
 * The bass starter with something of every kind: widgets on the plugin, a text, a
 * picture and an image of it, a group, a codebox, a comment, a part (with a
 * parameter) used twice, and a module running as copies that spread.
 */
export function fixture(): PatchDocument {
  const steps: Intent[][] = [
    [
      { op: 'addNode', node: { id: 'pad', type: 'ui.xy' } },
      { op: 'addNode', node: { id: 'trigger', type: 'ui.button' } },
      {
        op: 'addNode',
        node: { id: 'knob1', type: 'ui.knob', panel: { x: 10, y: 10, w: 80, h: 90 } },
      },
      {
        op: 'addNode',
        node: { id: 'knob2', type: 'ui.knob', panel: { x: 100, y: 10, w: 80, h: 90 } },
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
      {
        op: 'addAsset',
        asset: {
          id: 'assets/kick.wav',
          name: 'kick.wav',
          mime: 'audio/wav',
          bytes: 44,
          hash: `sha256-${'e'.repeat(64)}`,
        },
      },
      {
        op: 'addElement',
        element: {
          id: 'pic1',
          kind: 'image',
          asset: 'assets/dot.png',
          fit: 'cover',
          rect: { x: 200, y: 10, w: 40, h: 40 },
        },
      },
      { op: 'group', ids: ['knob2', 'title1'], id: 'group1' },
      { op: 'addNode', node: { id: 'box1', type: 'kit.codebox', pos: { x: 0, y: 600 } } },
      { op: 'addNode', node: { id: 'note1', type: 'kit.comment', text: 'Turn this' } },
      { op: 'addNode', node: { id: 'osc9', type: 'den.oscillator' } },
      { op: 'addNode', node: { id: 'gain9', type: 'kit.gain' } },
      { op: 'connect', from: { node: 'osc9', port: 'out' }, to: { node: 'gain9', port: 'in' } },
      { op: 'makePart', ids: ['osc9', 'gain9'], name: 'Tone', id: 'tone', node: 'tone1' },
    ],
    [
      { op: 'removeParam', part: 'tone', id: 'gain' },
      { op: 'addNode', node: { id: 'tone2', type: 'kit.part', part: 'tone' } },
      { op: 'addNode', node: { id: 'lfo1', type: 'den.lfo', count: 3 } },
      { op: 'setSpread', node: 'lfo1', port: 'rate', spread: { kind: 'range', amount: 0.5 } },
    ],
  ];
  return steps.reduce(
    (doc, intents) => applyIntents(doc, intents, catalog).doc,
    starter('bass', catalog),
  );
}

// ---- values that do not fit ---------------------------------------------------------------
const HUGE = 'x'.repeat(1_000_000);
const HUGE_ID = 'a'.repeat(100_000);
/** Not a string. */
const NOT_STRING: unknown[] = [
  1,
  0,
  -0,
  Number.NaN,
  Number.POSITIVE_INFINITY,
  true,
  false,
  {},
  [],
  ['osc1'],
  { id: 'osc1' },
];
/** Not a finite number. */
const NOT_FINITE: unknown[] = [
  Number.NaN,
  Number.POSITIVE_INFINITY,
  Number.NEGATIVE_INFINITY,
  '1',
  '',
  true,
  null,
  undefined,
  {},
  [],
  [1],
  { value: 1 },
];
/** Ids nothing in the fixture has, of any kind. Ids naming Object.prototype members (constructor, toString…) are left out: they pass the checks for whether a thing exists. */
const UNKNOWN_IDS: unknown[] = [
  'nope',
  'osc999',
  '',
  ' osc1',
  'osc1 ',
  'OSC1',
  'e999',
  'assets/none.png',
  HUGE_ID,
  null,
  undefined,
  ...NOT_STRING,
];
const BAD_RECTS: unknown[] = [
  { x: Number.NaN, y: 0, w: 10, h: 10 },
  { x: 0, y: Number.POSITIVE_INFINITY, w: 10, h: 10 },
  { x: 0, y: 0, w: 0, h: 10 },
  { x: 0, y: 0, w: 10, h: -1 },
  { x: 0, y: 0, w: Number.NaN, h: 10 },
  { x: 0, y: 0, w: 10 },
  { x: '0', y: 0, w: 10, h: 10 },
  [0, 0, 10, 10],
  'x:0',
  1,
  true,
  {},
];
const BAD_XY: unknown[] = [
  { x: Number.NaN, y: 0 },
  { x: 0, y: Number.NEGATIVE_INFINITY },
  { x: '1', y: 2 },
  { x: 1 },
  [1, 2],
  '1,2',
  1,
  true,
  null,
  undefined,
  {},
];

/** A field of an operation and the values that must be refused there. */
interface Field {
  path: string[];
  bad: unknown[];
}
interface OpSpec {
  /** An intent of this type that fits the fixture. */
  ok: (doc: PatchDocument) => Intent;
  fields: Field[];
}
const f = (path: string | string[], bad: unknown[]): Field => ({
  path: Array.isArray(path) ? path : path.split('.'),
  bad,
});
const ids = (extra: unknown[] = []) => [...UNKNOWN_IDS, ...extra];

export const SPECS: Record<Intent['op'], OpSpec> = {
  addNode: {
    ok: () => ({ op: 'addNode', node: { type: 'den.lfo' } }),
    fields: [
      f('node', [null, undefined, 1, 'den.lfo', [], true]),
      f('node.type', [...UNKNOWN_IDS, 'den.nope', 'kit.out' /* singleton */]),
      f('node.id', ['Osc', '1osc', 'a-b', 'a b', HUGE_ID, 'osc1', 'title1', 'group1', 'tone1']),
      f('node.config', [{ nope: 1 }, { waveform: 'square-ish' }]),
      f('node.values', [{ nope: 1 }, { rate: Number.NaN }, { rate: Number.POSITIVE_INFINITY }]),
      f('node.panel', BAD_RECTS),
      f('node.count', [0, -1, 1.5, 100_000, Number.NaN, '2', true]),
      f('node.spread', ['range', 1, [], { rate: { kind: 'wobbly' } }, { nope: { kind: 'range' } }]),
      f('node.inside', ['nope', 1, 'osc1']),
    ],
  },
  removeNode: { ok: () => ({ op: 'removeNode', id: 'filter1' }), fields: [f('id', ids())] },
  connect: {
    ok: () => ({
      op: 'connect',
      from: { node: 'osc1', port: 'out' },
      to: { node: 'gain1', port: 'in' },
      replace: true,
    }),
    fields: [
      f('from', [null, undefined, 1, 'osc1.out', [], {}]),
      f('to', [null, undefined, 1, 'gain1.in', [], {}]),
      f('from.node', ids()),
      f('from.port', ids(['frequency' /* an input */])),
      f('to.node', ids()),
      f('to.port', ids(['out' /* an output */])),
    ],
  },
  disconnect: { ok: () => ({ op: 'disconnect', id: 'e5' }), fields: [f('id', ids())] },
  disconnectInput: {
    ok: () => ({ op: 'disconnectInput', to: { node: 'filter1', port: 'input' } }),
    // A missing or unknown port is not checked: it disconnects every input, or none.
    fields: [f('to', [null, undefined, 1, 'filter1.input', []]), f('to.node', ids())],
  },
  setValue: {
    ok: () => ({ op: 'setValue', node: 'filter1', port: 'resonance', value: 3 }),
    fields: [
      f('node', ids()),
      f('port', ids(['out'])),
      f('value', [...NOT_FINITE, 99, -99, 1e308, -1e308]),
    ],
  },
  setConfig: {
    ok: () => ({ op: 'setConfig', node: 'osc1', key: 'waveform', value: 'sine' }),
    fields: [
      f('node', ids()),
      f('key', ids()),
      f('value', ['square-ish', '', HUGE, null, undefined, Number.NaN, {}, []]),
    ],
  },
  setCode: {
    ok: () => ({ op: 'setCode', node: 'box1', code: '// tuned\n' }),
    fields: [
      f('node', ids(['osc1' /* not a codebox */])),
      f('code', [...NOT_STRING, null, undefined, 'x'.repeat(64_001)]),
      f('ports', [
        null,
        1,
        'in',
        [],
        {},
        { inputs: [{ id: 'in', type: 'signal' }] },
        { inputs: [{ id: 'in', type: 'audio' }], outputs: [] },
        { inputs: [{ id: '1x', type: 'signal' }], outputs: [] },
        {
          inputs: [
            { id: 'a', type: 'signal' },
            { id: 'a', type: 'gate' },
          ],
          outputs: [],
        },
        {
          inputs: Array.from({ length: 17 }, (_, i) => ({ id: `in${i}`, type: 'signal' })),
          outputs: [],
        },
        {
          inputs: Array.from({ length: 100_000 }, (_, i) => ({ id: `in${i}`, type: 'signal' })),
          outputs: [],
        },
      ]),
    ],
  },
  move: {
    ok: () => ({ op: 'move', node: 'osc1', pos: { x: 5, y: 7 } }),
    fields: [f('node', ids()), f('pos', BAD_XY)],
  },
  setLabel: {
    ok: () => ({ op: 'setLabel', node: 'osc1', label: 'Saw' }),
    fields: [f('node', ids())],
  },
  setText: {
    ok: () => ({ op: 'setText', node: 'note1', text: 'Turn that' }),
    fields: [f('node', ids(['osc1' /* not a comment */]))],
  },
  setControlType: {
    ok: () => ({ op: 'setControlType', node: 'knob1', type: 'ui.slider' }),
    fields: [f('node', ids(['osc1', 'trigger'])), f('type', ids(['ui.toggle', 'ui.xy']))],
  },
  setXYBindings: {
    ok: () => ({ op: 'setXYBindings', node: 'pad', bindings: { x: 'knob1', y: 'knob2' } }),
    fields: [
      f('node', ids(['osc1'])),
      f('bindings.x', ids(['trigger', 'knob2'])),
      f('bindings.y', ids(['pad', 'knob1'])),
    ],
  },
  setPatchOnly: {
    ok: () => ({ op: 'setPatchOnly', node: 'trigger', patchOnly: true }),
    fields: [f('node', ids(['osc1', 'knob1'])), f('patchOnly', [null, {}, 'no', 1])],
  },
  setPanel: {
    ok: () => ({ op: 'setPanel', node: 'knob1', panel: { x: 30, y: 30, w: 80, h: 90 } }),
    fields: [f('node', ids()), f('panel', BAD_RECTS)],
  },
  setName: {
    ok: () => ({ op: 'setName', name: 'Deep bass' }),
    fields: [f('name', [...NOT_STRING, null, undefined])],
  },
  setTheme: {
    ok: () => ({ op: 'setTheme', theme: 'paper' }),
    fields: [f('theme', [...UNKNOWN_IDS, 'Paper', 'plaid'])],
  },
  addElement: {
    ok: () => ({
      op: 'addElement',
      element: { kind: 'shape', shape: 'rect', rect: { x: 0, y: 0, w: 40, h: 40 } },
    }),
    fields: [
      f('element', [null, undefined, 1, 'shape', [], true]),
      f('element.kind', [...UNKNOWN_IDS, 'Shape', 'widget']),
      f('element.rect', [...BAD_RECTS, null, undefined]),
      f('element.id', ['Shape', '1s', 'a-b', HUGE_ID, 'osc1', 'title1', 'group1']),
      f('element.shape', ['hexagon', 1, null, {}]),
      f(
        'element',
        [
          { kind: 'image', asset: 'assets/kick.wav' /* not a picture */ },
          { kind: 'image', asset: 'assets/none.png' },
          { kind: 'image', asset: 'assets/dot.png', fit: 'tile' },
          { kind: 'text', text: 'x', bind: 'nope' },
          { kind: 'text', text: 'x', bind: '@level' /* text cannot show the level */ },
          { kind: 'text', text: 'x', bind: 'knob1.a.b' },
          { kind: 'text', text: 'x', textStyle: { color: 'url(http://evil)' } },
          { kind: 'svg', svg: '<div></div>' },
          { kind: 'svg', svg: `<svg>${'x'.repeat(200_000)}</svg>` },
          { kind: 'led', bind: 'nope', color: '#ff0000' },
          { kind: 'led', bind: 'knob1', color: 'url(x)' },
          { kind: 'led', color: '#ff0000' },
          { kind: 'canvas', code: 'draw()' /* no default export */ },
          { kind: 'canvas', code: `export default 1;${'x'.repeat(64_000)}` },
          { kind: 'canvas', code: 'export default () => {}', props: { a: {} } },
          { kind: 'code', part: '../evil' },
          { kind: 'code', part: 'Meter' },
          { kind: 'code', part: 'meter', props: { a: [] } },
          { kind: 'shape', shape: 'rect', style: { opacity: 'x' } },
          { kind: 'shape', shape: 'rect', nope: 1 },
        ].map(e => ({ ...e, rect: { x: 0, y: 0, w: 40, h: 40 } })),
      ),
    ],
  },
  removeElement: { ok: () => ({ op: 'removeElement', id: 'title1' }), fields: [f('id', ids())] },
  updateElement: {
    ok: () => ({ op: 'updateElement', id: 'title1', set: { text: 'Deep' } }),
    fields: [
      f('id', ids()),
      f('set', [1, 'text', true]),
      f('set.nope', [1, 'x', null]),
      f('set.kind', ['shape', 1]),
      f('set.id', ['other1', 1]),
      f('set.rect', BAD_RECTS),
      f('set.text', [...NOT_STRING, 'x'.repeat(2001)]),
      f('set.bind', ['nope', '@level', 'knob1.a.b', 1, {}]),
      f('set.textStyle', [1, 'x', { color: 'url(x)' }, { nope: 1 }]),
      f('set.style', [1, 'x', { nope: 1 }, { opacity: 'x' }]),
      // locked and hidden that are not true or false are taken as false, not refused.
      f('set.name', [1, {}, 'x'.repeat(10_000)]),
    ],
  },
  setRect: {
    ok: () => ({ op: 'setRect', id: 'title1', rect: { x: 1, y: 2, w: 50, h: 20 } }),
    fields: [
      f('id', ids(['osc1' /* not on the plugin */])),
      f('rect', [...BAD_RECTS, null, undefined]),
    ],
  },
  setStyle: {
    ok: () => ({ op: 'setStyle', node: 'knob1', style: { skin: { name: 'ring' } } }),
    fields: [
      f('node', ids(['osc1'])),
      f('style', [1, 'ring', true, { nope: 1 }, { skin: { name: 'nope' } }]),
    ],
  },
  arrange: {
    ok: () => ({ op: 'arrange', ids: ['knob1'], to: 'front' }),
    fields: [
      f('ids', [[], ['nope'], 'knob1', null, undefined, 1, {}, [1], [null], ['osc1']]),
      f('to', [...UNKNOWN_IDS, 'top', 'Front']),
    ],
  },
  group: {
    ok: () => ({ op: 'group', ids: ['knob1', 'pic1'] }),
    fields: [
      // ids that are not a list (1, {}) are refused with a JavaScript error instead of a reason, so they are not among these.
      f('ids', [
        [],
        ['knob1'],
        ['knob1', 'knob1'],
        ['knob1', 'nope'],
        'knob1',
        [1, 2],
        ['osc1', 'knob1'],
      ]),
      f('id', ['G', '1g', 'a-b', HUGE_ID, 'osc1', 'title1', 'group1', 'tone1', 1, {}]),
    ],
  },
  ungroup: { ok: () => ({ op: 'ungroup', id: 'group1' }), fields: [f('id', ids(['knob2']))] },
  setLook: {
    ok: () => ({ op: 'setLook', look: { tokens: { accent: '#ff8800' } } }),
    fields: [
      // A merge ignores tokens or skins that are not an object; @import in css is dropped when the screen is drawn.
      f('look', [1, 'dark', true, { nope: 1 }]),
      f('look.tokens', ['x', { nope: '#fff' }, { accent: 'url(http://evil)' }, { accent: 1 }]),
      f('look.skins', ['x', { knob: 'nope' }, { nope: { name: 'ring' } }]),
      f('look.background', [
        1,
        'red',
        {},
        [1],
        [{ kind: 'nope' }],
        ...ids(['assets/kick.wav']).map(asset => [{ kind: 'image', asset, fit: 'cover' }]),
      ]),
      f('look.css', [1, {}, [], 'x'.repeat(32_001)]),
    ],
  },
  setPanelSize: {
    ok: () => ({ op: 'setPanelSize', width: 500, height: 300 }),
    fields: [f('width', NOT_FINITE), f('height', NOT_FINITE)],
  },
  addAsset: {
    ok: () => ({
      op: 'addAsset',
      asset: {
        id: 'assets/new.png',
        name: 'new.png',
        mime: 'image/png',
        bytes: 12,
        hash: `sha256-${'a'.repeat(64)}`,
      },
    }),
    fields: [
      f('asset', [null, undefined, 1, 'assets/new.png', [], true]),
      f('asset.id', [
        'new.png',
        'assets/../x.png',
        '/assets/x.png',
        'assets/dot.png',
        1,
        null,
        HUGE_ID,
      ]),
      // A negative or fractional size is rounded into range, not refused.
      f('asset.bytes', [...NOT_FINITE, 1e12]),
      f('asset.hash', ['nope', 1, null, `sha256-${'z'.repeat(64)}`]),
      f('asset.mime', [1, null, {}]),
    ],
  },
  updateAsset: {
    ok: () => ({ op: 'updateAsset', id: 'assets/dot.png', set: { source: { license: 'CC0' } } }),
    fields: [
      f('id', ids()),
      f('set.name', ['', '   ', 'dot.wav']),
      f('set.source', [1, 'x', [], { license: 1 }]),
    ],
  },
  replaceAsset: {
    ok: () => ({
      op: 'replaceAsset',
      id: 'assets/dot.png',
      contents: { hash: `sha256-${'f'.repeat(64)}`, bytes: 12 },
    }),
    fields: [
      f('id', ids()),
      f('contents', [null, undefined, 1, 'x', []]),
      f('contents.hash', ['nope', 1, null, undefined]),
      f('contents.bytes', [...NOT_FINITE, 1e12]),
    ],
  },
  removeAsset: {
    ok: () => ({ op: 'removeAsset', id: 'assets/kick.wav' }),
    fields: [f('id', ids(['assets/dot.png' /* in use */]))],
  },
  setNetwork: {
    ok: () => ({
      op: 'setNetwork',
      network: [{ origin: 'https://api.example.com', reason: 'Weather' }],
    }),
    fields: [
      f('network', [null, undefined, 1, 'https://a.example', {}]),
      f('network.0', [null, 1, 'https://a.example', {}, []]),
      f('network.0.origin', [
        'http://api.example.com',
        'https://api.example.com/path',
        'https://u:p@api.example.com',
        'ftp://x',
        '',
        1,
        null,
        {},
      ]),
      f('network.0.reason', ['', '  ', 'x'.repeat(201), null, undefined]),
    ],
  },
  setProjectFiles: {
    ok: () => ({ op: 'setProjectFiles', files: { 'src/parts/meter.ts': 'export default 1;\n' } }),
    fields: [
      f('files', [null, undefined, 1, 'x', [], ['src/a.ts']]),
      f(['files', 'src/parts/meter.ts'], [1, true, {}, [], 'x'.repeat(1024 * 1024 + 1)]),
      f(['files', 'node_modules/x.js'], ['x']),
      f(['files', '../x.ts'], ['x']),
      f(['files', 'assets/x.png'], ['x']),
    ],
  },
  makePart: {
    ok: () => ({ op: 'makePart', ids: ['filter1'], name: 'Lowpass' }),
    fields: [
      f('ids', [
        [],
        ['nope'],
        'filter1',
        null,
        undefined,
        1,
        {},
        [1],
        ['filter1', 'osc9'] /* across a part's edge */,
        ['out1'],
      ]),
      f('id', ['Bad', '1x', 'a-b', HUGE_ID, 'tone', 1, {}]),
      f('node', ['Bad', '1x', 'osc1', 'title1', 1, {}]),
    ],
  },
  unpackPart: {
    ok: () => ({ op: 'unpackPart', node: 'tone1' }),
    fields: [f('node', ids(['osc1']))],
  },
  detachPart: {
    ok: () => ({ op: 'detachPart', node: 'tone2', name: 'My tone' }),
    fields: [f('node', ids(['osc1']))],
  },
  updatePart: {
    ok: () => ({ op: 'updatePart', part: 'tone', name: 'Tone 2', doc: 'A sine.' }),
    fields: [
      f('part', ids()),
      f('labels', [1, 'x', { nope: 'x' }]),
      f('ranges', [
        1,
        'x',
        { nope: { min: 0, max: 1 } },
        { frequency: { min: 1, max: 0 } },
        { frequency: { min: Number.NaN, max: 1 } },
      ]),
      f('face', [1, 'x', [], { width: -1, height: 10, controls: [], elements: [] }]),
    ],
  },
  importPart: {
    ok: d => ({ op: 'importPart', bundle: extractBundle(d, 'tone') }),
    fields: [
      f('bundle', [null, undefined, 1, 'x', [], {}, { nope: true }, { part: 1 }]),
      f('node', ['Bad', '1x', 'osc1', 'title1', 1]),
      f('inside', ['nope', 1, 'osc1']),
      // A pos that is not {x, y} is ignored (the part is placed by itself).
    ],
  },
  replacePart: {
    ok: d => {
      const bundle = extractBundle(d, 'tone');
      bundle.part = { ...bundle.part, name: 'Replaced' };
      return { op: 'replacePart', part: 'tone', bundle };
    },
    fields: [f('part', ids()), f('bundle', [null, undefined, 1, 'x', [], {}, { part: 1 }])],
  },
  addParam: {
    ok: () => ({ op: 'addParam', part: 'tone', node: 'gain9', port: 'gain', id: 'level' }),
    fields: [
      f('part', ids()),
      f('node', ids(['osc1' /* not inside the part */])),
      f('port', ids(['out', 'in' /* audio */])),
      f('id', ['1x', 'a-b', 'frequency' /* taken */, HUGE_ID, 1, {}]),
      f('range', [1, 'x', { min: 1, max: 0 }, { min: Number.NaN, max: 1 }, { min: 0 }]),
    ],
  },
  removeParam: {
    ok: () => ({ op: 'removeParam', part: 'tone', id: 'frequency' }),
    fields: [f('part', ids()), f('id', ids())],
  },
  setCount: {
    ok: () => ({ op: 'setCount', node: 'osc1', count: 4 }),
    fields: [
      f('node', ids(['out1' /* cannot run as copies */, 'knob1'])),
      f('count', [...NOT_FINITE, 0, -1, 1.5, 129, 100_000, -0.5]),
    ],
  },
  setGlide: {
    ok: () => ({ op: 'setGlide', node: 'gain1', port: 'gain', glide: false }),
    fields: [f('node', ids()), f('port', ids(['in'])), f('glide', [null, 1, 'yes'])],
  },
  setSpread: {
    ok: () => ({
      op: 'setSpread',
      node: 'lfo1',
      port: 'rate',
      spread: { kind: 'random', amount: 1 },
    }),
    fields: [
      f('node', ids(['out1', 'knob1'])),
      f('port', ids(['out'])),
      f('spread', [
        1,
        'range',
        [],
        { kind: 'wobbly' },
        { kind: 'range', amount: Number.NaN },
        { kind: 'each', values: [Number.NaN] },
        { kind: 'each', values: 'x' },
      ]),
    ],
  },
};

const setPath = (target: Record<string, unknown>, path: string[], value: unknown) => {
  let at = target;
  for (const key of path.slice(0, -1)) {
    const next = at[key];
    at[key] = Array.isArray(next) ? [...next] : next && typeof next === 'object' ? { ...next } : {};
    at = at[key] as Record<string, unknown>;
  }
  const last = path.at(-1)!;
  if (value === undefined) delete at[last];
  else at[last] = value;
};

/** One operation with one field set to a value that does not fit, and where it came from. */
export interface BadCase {
  intents: unknown[];
  what: string;
}

/** An intent of `op` with one field gone wrong. */
function withField(doc: PatchDocument, op: Intent['op'], field: Field, value: unknown): BadCase {
  const intent = structuredClone(SPECS[op].ok(doc)) as unknown as Record<string, unknown>;
  setPath(intent, field.path, value);
  return { intents: [intent], what: `${op}.${field.path.join('.')} = ${show(value)}` };
}

/** Every intent of `op` with one field gone wrong, one for each wrong value of each field. */
export function badFields(doc: PatchDocument, op: Intent['op']): BadCase[] {
  return SPECS[op].fields.flatMap(field =>
    field.bad.map(value => withField(doc, op, field, value)),
  );
}

/** A random intent of `op` with one field gone wrong. */
export function badField(r: Rng, doc: PatchDocument, op: Intent['op']): BadCase {
  const field = r.pick(SPECS[op].fields);
  return withField(doc, op, field, r.pick(field.bad));
}

export const show = (v: unknown) => {
  if (typeof v === 'number') return Object.is(v, -0) ? '-0' : String(v);
  if (typeof v === 'string')
    return v.length > 40 ? `"${v.slice(0, 12)}…" (${v.length} chars)` : JSON.stringify(v);
  if (v === undefined) return 'undefined';
  const s = JSON.stringify(v);
  return s.length > 60 ? `${s.slice(0, 40)}… (${s.length} chars)` : s;
};

/** Edits that fit, to put around a bad one. */
export const FITTING: Intent[] = [
  { op: 'setName', name: 'Half done' },
  { op: 'addNode', node: { type: 'den.lfo' } },
  { op: 'setValue', node: 'filter1', port: 'resonance', value: 2 },
  { op: 'move', node: 'osc1', pos: { x: 3, y: 4 } },
  { op: 'setLabel', node: 'osc1', label: 'Saw' },
];

/** Cases that are wrong only together with the operations before them in the same list. */
export function badBatches(r: Rng): BadCase[] {
  const cases: Array<[string, unknown[]]> = [
    [
      'connect a module to itself',
      [
        {
          op: 'connect',
          from: { node: 'osc1', port: 'out' },
          to: { node: 'osc1', port: 'frequency' },
          replace: true,
        },
      ],
    ],
    [
      'connect a loop',
      [
        {
          op: 'connect',
          from: { node: 'filter1', port: 'out' },
          to: { node: 'osc1', port: 'frequency' },
          replace: true,
        },
      ],
    ],
    [
      'connect across a part edge',
      [
        {
          op: 'connect',
          from: { node: 'osc9', port: 'out' },
          to: { node: 'filter1', port: 'cutoff' },
          replace: true,
        },
      ],
    ],
    [
      'connect into a part from outside',
      [
        {
          op: 'connect',
          from: { node: 'osc1', port: 'out' },
          to: { node: 'gain9', port: 'in' },
          replace: true,
        },
      ],
    ],
    [
      'use a removed node',
      [
        { op: 'removeNode', id: 'osc1' },
        { op: 'setValue', node: 'osc1', port: 'frequency', value: 220 },
      ],
    ],
    [
      'connect a removed node',
      [
        { op: 'removeNode', id: 'gain1' },
        { op: 'connect', from: { node: 'osc1', port: 'out' }, to: { node: 'gain1', port: 'in' } },
      ],
    ],
    [
      'remove a node twice',
      [
        { op: 'removeNode', id: 'osc1' },
        { op: 'removeNode', id: 'osc1' },
      ],
    ],
    [
      'disconnect twice',
      [
        { op: 'disconnect', id: 'e5' },
        { op: 'disconnect', id: 'e5' },
      ],
    ],
    [
      'update a removed element',
      [
        { op: 'removeElement', id: 'title1' },
        { op: 'updateElement', id: 'title1', set: { text: 'x' } },
      ],
    ],
    [
      'place a removed element',
      [
        { op: 'removeElement', id: 'pic1' },
        { op: 'setRect', id: 'pic1', rect: { x: 0, y: 0, w: 5, h: 5 } },
      ],
    ],
    [
      'ungroup twice',
      [
        { op: 'ungroup', id: 'group1' },
        { op: 'ungroup', id: 'group1' },
      ],
    ],
    [
      'use a removed asset',
      [
        { op: 'removeElement', id: 'pic1' },
        { op: 'removeAsset', id: 'assets/dot.png' },
        {
          op: 'setLook',
          look: { background: [{ kind: 'image', asset: 'assets/dot.png', fit: 'cover' }] },
        },
      ],
    ],
    [
      'rename a removed asset',
      [
        { op: 'removeAsset', id: 'assets/kick.wav' },
        { op: 'updateAsset', id: 'assets/kick.wav', set: { name: 'k' } },
      ],
    ],
    [
      'unpack a part twice',
      [
        { op: 'unpackPart', node: 'tone1' },
        { op: 'unpackPart', node: 'tone1' },
      ],
    ],
    [
      'set a removed part parameter',
      [
        { op: 'removeParam', part: 'tone', id: 'frequency' },
        { op: 'setValue', node: 'tone1', port: 'frequency', value: 220 },
      ],
    ],
    [
      'the same new node id twice',
      [
        { op: 'addNode', node: { id: 'twin1', type: 'den.lfo' } },
        { op: 'addNode', node: { id: 'twin1', type: 'den.lfo' } },
      ],
    ],
    [
      'a node id an element takes',
      [
        {
          op: 'addElement',
          element: { id: 'twin1', kind: 'shape', shape: 'rect', rect: { x: 0, y: 0, w: 4, h: 4 } },
        },
        { op: 'addNode', node: { id: 'twin1', type: 'den.lfo' } },
      ],
    ],
    [
      'an element id a group takes',
      [
        { op: 'group', ids: ['knob1', 'pic1'], id: 'twin1' },
        {
          op: 'addElement',
          element: { id: 'twin1', kind: 'shape', shape: 'rect', rect: { x: 0, y: 0, w: 4, h: 4 } },
        },
      ],
    ],
    [
      'the same new edge id twice',
      [
        {
          op: 'connect',
          id: 'e900',
          from: { node: 'osc1', port: 'out' },
          to: { node: 'box1', port: 'in' },
        },
        {
          op: 'connect',
          id: 'e900',
          from: { node: 'osc1', port: 'out' },
          to: { node: 'lfo1', port: 'rate' },
        },
      ],
    ],
    [
      'the same asset twice, different contents',
      [
        {
          op: 'addAsset',
          asset: { id: 'assets/a.png', name: 'a.png', mime: 'image/png', bytes: 1, hash: HASH },
        },
        {
          op: 'addAsset',
          asset: { id: 'assets/a.png', name: 'a.png', mime: 'image/png', bytes: 2, hash: HASH },
        },
      ],
    ],
    [
      'a part id taken twice',
      [
        { op: 'makePart', ids: ['filter1'], id: 'twin' },
        { op: 'makePart', ids: ['vca1'], id: 'twin' },
      ],
    ],
    [
      'a removed node into a part',
      [
        { op: 'removeNode', id: 'filter1' },
        { op: 'makePart', ids: ['filter1'] },
      ],
    ],
    [
      'a use of a part that does not exist',
      [{ op: 'addNode', node: { type: 'kit.part', part: 'nope' } }],
    ],
    [
      'count on a removed node',
      [
        { op: 'removeNode', id: 'lfo1' },
        { op: 'setCount', node: 'lfo1', count: 2 },
      ],
    ],
    ['unknown op', [{ op: 'explode' }]],
    ['op without a name', [{ node: 'osc1' }]],
    ['op not an object', [r.pick([null, undefined, 1, 'setName', [], true])]],
  ];
  return cases.map(([what, intents]) => ({ what, intents }));
}

/** A random case that is wrong only together. */
export const badBatch = (r: Rng): BadCase => r.pick(badBatches(r));

/** Every operation type. */
export const OPS = Object.keys(SPECS) as Array<Intent['op']>;
