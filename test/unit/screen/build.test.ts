import { describe, expect, it } from 'vite-plus/test';
import { catalog } from '../../../src/sound/blocks/index.ts';
import { generate } from '../../../src/sound/codegen.ts';
import { applyIntents, type Intent } from '../../../src/work/ops.ts';
import { edgesInto, type PatchNode } from '../../../src/work/schema.ts';
import { parseDocument, serializeDocument } from '../../../src/work/persistence.ts';
import { partStarter, starter } from '../../../src/work/starters.ts';
import { CANVAS_TEMPLATE, insertIntents } from '../../../src/screen/inserts.ts';
import { pluginSpec } from '../../../src/screen/build.ts';
import { moduleBox } from '../../../src/work/layout.ts';
import { intersects } from '../../../src/screen/edit.ts';
import { controlFor, removableControl } from '../../../src/screen/controls.ts';

const box = (node: PatchNode) => {
  const { width, height } = moduleBox(catalog, node);
  return { ...node.pos, w: width, h: height };
};

const knob = (
  id: string,
  label: string,
  node: string,
  port: string,
  min: number,
  max: number,
  scale: string,
  value: number,
  x: number,
): Intent[] => [
  {
    op: 'addNode',
    node: {
      id,
      type: 'ui.knob',
      label,
      pos: { x: -300, y: x },
      panel: { x, y: 120, w: 110, h: 130 },
      config: { min, max, scale, unit: '' },
      values: { value },
    },
  },
  { op: 'connect', from: { node: id, port: 'out' }, to: { node, port } },
];

describe('plugin window from a patch', () => {
  it('keeps a knob clear of a slider on the patch, including after re-adding it', () => {
    let doc = starter('bass', catalog);
    const add = (key: string, x: number) => {
      doc = applyIntents(doc, insertIntents(key, { x, y: 120 }, doc, catalog), catalog).doc;
    };
    add('knob', 80);
    add('slider', 220);
    expect(intersects(box(doc.nodes.knob1!), box(doc.nodes.slider1!))).toBe(false);
    doc = applyIntents(doc, [{ op: 'removeNode', id: 'knob1' }], catalog).doc;
    add('knob', 80);
    expect(intersects(box(doc.nodes.knob1!), box(doc.nodes.slider1!))).toBe(false);
  });

  it('shows the panel widgets with their values, ranges and probes; widgets off the panel stay off', () => {
    const doc = applyIntents(
      starter('bass', catalog),
      [
        ...knob('kcut', 'Cutoff', 'cut1', 'hz', 40, 8000, 'log', 300, 40),
        {
          op: 'addNode',
          node: {
            id: 'pad1',
            type: 'ui.xy',
            label: 'Pad',
            pos: { x: -300, y: 600 },
            panel: { x: 320, y: 20, w: 160, h: 160 },
          },
        },
        {
          op: 'addNode',
          node: {
            id: 'scope1',
            type: 'ui.scope',
            pos: { x: -300, y: 700 },
            panel: { x: 20, y: 280, w: 200, h: 60 },
          },
        },
        { op: 'connect', from: { node: 'gain1', port: 'out' }, to: { node: 'scope1', port: 'in' } },
        {
          op: 'addNode',
          node: {
            id: 'hidden1',
            type: 'ui.knob',
            pos: { x: -300, y: 900 },
            config: { min: 0, max: 1 },
          },
        },
      ],
      catalog,
    ).doc;
    const spec = pluginSpec(doc, catalog, generate(doc, catalog));
    expect(spec).toMatchObject({
      width: doc.panel.width,
      height: doc.panel.height,
      theme: doc.panel.theme,
    });
    expect(spec.widgets.map(w => w.id)).toEqual(['kcut', 'pad1', 'scope1']);
    expect(spec.widgets[0]).toMatchObject({
      type: 'ui.knob',
      label: 'Cutoff',
      config: { min: 40, max: 8000, scale: 'log', unit: '', default: 40 },
      values: { value: 300 },
      probe: null,
    });
    expect(spec.widgets[1]!.values).toEqual({ x: 0.5, y: 0.5 }); // defaults filled in
    expect(spec.widgets[2]!.probe).toBe(0);
    expect(pluginSpec(doc, catalog, { probes: [] }).controls.scope1!.probe).toBeNull();
  });
});

describe('a control made for an input', () => {
  it.each([
    ['percussion', 'pdepth1', 'b', 24],
    ['bass', 'fdepth1', 'b', 3],
    ['percussion', 'penv1', 'attack', 0],
  ] as const)('keeps %s %s.%s at %s outside the dial range', (kind, node, port, value) => {
    const doc = starter(kind, catalog);
    const { id, intents } = controlFor(doc, catalog, { node, port });
    const after = applyIntents(doc, intents, catalog).doc;
    const knob = after.nodes[id]!;
    expect(knob.values.value).toBe(value);
    expect(knob.config.min).toBeLessThanOrEqual(value);
    expect(knob.config.max).toBeGreaterThanOrEqual(value);
    if (value === 0) expect(knob.config.scale).toBe('linear');
  });

  it('puts controls for the same envelope in separate spaces on the patch', () => {
    let doc = starter('bass', catalog);
    for (const port of ['attack', 'decay', 'sustain', 'release']) {
      const { id, intents } = controlFor(doc, catalog, { node: 'fenv1', port });
      doc = applyIntents(doc, intents, catalog).doc;
      for (const other of Object.keys(doc.nodes)) {
        if (other !== id)
          expect(intersects(box(doc.nodes[id]!), box(doc.nodes[other]!))).toBe(false);
      }
    }
  });

  it.each([
    ['cut1', 'hz', 'Cutoff Mod Base'],
    ['sample1', 'gate', 'UPPER gate'],
    ['env1', 'attack', 'ADSR Attack'],
  ])('names the control for %s.%s "%s"', (node, port, label) => {
    const { doc } = applyIntents(
      starter('bass', catalog),
      [
        { op: 'addNode', node: { id: 'sample1', type: 'den.samplePlayer', label: 'UPPER' } },
        { op: 'addNode', node: { id: 'env1', type: 'den.envelope' } },
      ],
      catalog,
    );
    const { intents } = controlFor(doc, catalog, { node, port });
    expect(intents[0]).toMatchObject({ op: 'addNode', node: { label } });
  });

  it("keeps a part's name and its parameter label, including a single letter", () => {
    const { doc } = applyIntents(
      partStarter(catalog, 'Tone'),
      [
        { op: 'addNode', node: { id: 'env1', type: 'den.envelope', inside: 'part' } },
        { op: 'addParam', part: 'part', node: 'env1', port: 'attack', id: 'attack', label: 'X' },
      ],
      catalog,
    );
    const request = { node: 'part1', port: 'attack' };
    expect(controlFor(doc, catalog, request).intents[0]).toMatchObject({
      node: { label: 'Tone X' },
    });
    expect(controlFor(doc, catalog, { ...request, label: 'Rise' }).intents[0]).toMatchObject({
      node: { label: 'Rise' },
    });
  });

  it("resets to the input's default, not the bottom of its range; a knob placed by hand resets to its min", () => {
    const doc = starter('bass', catalog);
    const cutoff = catalog.input(doc.nodes.cut1!, 'hz')!;
    const { intents } = controlFor(doc, catalog, { node: 'cut1', port: 'hz' });
    const { intents: slider } = controlFor(doc, catalog, {
      node: 'filter1',
      port: 'resonance',
      type: 'ui.slider',
    });
    let after = applyIntents(doc, [...intents, ...slider], catalog).doc;
    // Placed by hand and connected to nothing.
    const [hand] = knob('khand', 'Hand', 'cut1', 'hz', 40, 8000, 'log', 500, 400);
    after = applyIntents(after, [hand!], catalog).doc;
    const widgets = pluginSpec(after, catalog, generate(after, catalog)).widgets;
    const of = (id: string) => widgets.find(w => w.id === id)!.config.default;
    expect(cutoff.default).toBe(1000);
    expect(of('knob1')).toBe(1000);
    expect(of('slider1')).toBe(catalog.input(doc.nodes.filter1!, 'resonance')!.default);
    expect(of('khand')).toBe(40);
  });
});

describe('removing controls from the patch inspector', () => {
  const target = { node: 'cut1', port: 'hz' };
  const base = starter('bass', catalog);
  const { intents, id } = controlFor(base, catalog, { ...target, fromInspector: true });
  const { doc } = applyIntents(base, intents, catalog);
  const cable = edgesInto(doc, target.node, target.port)[0]!;

  it('recognises both a knob and a toggle after importing the work', () => {
    for (const [kind, node, port, type] of [
      ['bass', 'cut1', 'hz', 'ui.knob'],
      ['chorus', 'delay1', 'sync', 'ui.toggle'],
    ] as const) {
      const start = starter(kind, catalog);
      const made = controlFor(start, catalog, { node, port, fromInspector: true });
      const after = applyIntents(start, made.intents, catalog).doc;
      const loaded = parseDocument(serializeDocument(after), catalog, 'import');
      if (!loaded.ok) throw new Error(loaded.error);
      const edge = edgesInto(loaded.doc, node, port)[0]!;
      expect(loaded.doc.nodes[edge.from.node]!.type).toBe(type);
      expect(removableControl(loaded.doc, catalog, edge)).toBe(true);
    }
  });

  it('keeps a control made outside the inspector or rewired in a later edit', () => {
    const normal = controlFor(base, catalog, target);
    const after = applyIntents(base, normal.intents, catalog).doc;
    expect(edgesInto(after, target.node, target.port)[0]!.inspectorControl).toBeUndefined();
    const rewired = applyIntents(
      doc,
      [
        { op: 'disconnect', id: cable.id },
        { op: 'connect', from: cable.from, to: cable.to, inspectorControl: true },
      ],
      catalog,
    ).doc;
    const edge = edgesInto(rewired, target.node, target.port)[0]!;
    expect(edge.inspectorControl).toBeUndefined();
    expect(removableControl(rewired, catalog, edge)).toBe(false);
    expect(removableControl(rewired, catalog, cable)).toBe(false);
  });

  it('ignores malformed markers and markers on ordinary modules without losing their cables', () => {
    const raw = JSON.parse(serializeDocument(doc));
    const ordinary = edgesInto(doc, 'filter1', 'input')[0]!;
    raw.edges[cable.id].inspectorControl = 'true';
    raw.edges[ordinary.id].inspectorControl = true;
    const loaded = parseDocument(raw, catalog, 'import');
    if (!loaded.ok) throw new Error(loaded.error);
    for (const edge of [cable, ordinary]) {
      const saved = loaded.doc.edges[edge.id]!;
      expect(saved.inspectorControl).toBeUndefined();
      expect(saved.from).toEqual(edge.from);
      expect(saved.to).toEqual(edge.to);
      expect(removableControl(loaded.doc, catalog, saved)).toBe(false);
    }
  });

  it('keeps a knob with a marker on a cable to an audio input', () => {
    const raw = JSON.parse(serializeDocument(doc));
    const audio = edgesInto(doc, 'filter1', 'input')[0]!;
    delete raw.edges[audio.id];
    raw.edges[cable.id].to = audio.to;
    const loaded = parseDocument(raw, catalog, 'import');
    if (!loaded.ok) throw new Error(loaded.error);
    const edge = loaded.doc.edges[cable.id]!;
    expect(edge.to).toEqual(audio.to);
    expect(removableControl(loaded.doc, catalog, edge)).toBe(false);
  });

  const rect = { x: 30, y: 30, w: 120, h: 32 };
  const text = { kind: 'text', id: 'title1', rect, text: 'Pitch' } as const;
  it('disregards canvas template examples and references to a different knob', () => {
    const after = applyIntents(
      doc,
      [
        { op: 'addElement', element: { kind: 'canvas', rect, code: CANVAS_TEMPLATE } },
        { op: 'setProjectFiles', files: { 'src/parts/dial.ts': `export const key = '${id}0'` } },
      ],
      catalog,
    ).doc;
    expect(removableControl(after, catalog, after.edges[cable.id]!)).toBe(true);
  });

  it.each<[string, Intent[]]>([
    [
      'a group',
      [
        { op: 'addElement', element: text },
        { op: 'group', ids: [id, text.id] },
      ],
    ],
    ['a text binding', [{ op: 'addElement', element: { ...text, bind: id + '.value' } }]],
    ['an LED binding', [{ op: 'addElement', element: { kind: 'led', rect, bind: id } }]],
    ['plugin CSS', [{ op: 'setLook', look: { css: `[data-widget=${id}] { opacity: 0.8; }` } }]],
    [
      'a canvas',
      [
        {
          op: 'addElement',
          element: { kind: 'canvas', rect, code: `export default f => f.value('${id}')` },
        },
      ],
    ],
    [
      'a code part property',
      [{ op: 'addElement', element: { kind: 'code', rect, part: 'dial', props: { control: id } } }],
    ],
    [
      'a project file',
      [{ op: 'setProjectFiles', files: { 'src/parts/dial.ts': `export const key = '${id}'` } }],
    ],
  ])('keeps the knob if used by %s', (_, changes) => {
    const after = applyIntents(doc, changes, catalog).doc;
    expect(removableControl(after, catalog, after.edges[cable.id]!)).toBe(false);
  });
});
