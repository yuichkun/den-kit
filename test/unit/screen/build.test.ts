import { describe, expect, it } from 'vite-plus/test';
import { catalog } from '../../../src/sound/blocks/index.ts';
import { generate } from '../../../src/sound/codegen.ts';
import { applyIntents, type Intent } from '../../../src/work/ops.ts';
import { starter } from '../../../src/work/starters.ts';
import { pluginSpec } from '../../../src/screen/build.ts';
import { controlFor } from '../../../src/screen/controls.ts';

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
      probe: -1,
    });
    expect(spec.widgets[1]!.values).toEqual({ x: 0.5, y: 0.5 }); // defaults filled in
    expect(spec.widgets[2]!.probe).toBe(0);
  });
});

describe('a control made for an input', () => {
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
