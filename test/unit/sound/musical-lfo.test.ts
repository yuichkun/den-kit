// The Musical LFO's rate is Hz in free mode and BPM in tempo mode: its knob's unit and
// range follow the mode, so a tempo set in a work stays inside the knob's range.
import { describe, expect, it } from 'vite-plus/test';
import { catalog } from '../../../src/sound/blocks/index.ts';
import { controlFor } from '../../../src/screen/controls.ts';
import { toy } from '../../../src/screen/showcase/toy.ts';
import { applyIntents } from '../../../src/work/ops.ts';
import { emptyDocument } from '../../../src/work/schema.ts';

const lfo = (config: Record<string, string> = {}) =>
  applyIntents(
    emptyDocument('t', 't'),
    [{ op: 'addNode', node: { id: 'lfo1', type: 'den.musicalLfo', config } }],
    catalog,
  ).doc;
const rate = (config?: Record<string, string>) => catalog.input(lfo(config).nodes.lfo1!, 'rate')!;
const knob = ({ unit, uiMin, uiMax }: ReturnType<typeof rate>) => ({ unit, uiMin, uiMax });

describe('Musical LFO rate', () => {
  it('is a knob in Hz up to 20 in free mode, the mode a new one has', () => {
    expect(knob(rate())).toEqual({ unit: 'Hz', uiMin: undefined, uiMax: 20 });
    expect(knob(rate({ mode: 'free' }))).toEqual(knob(rate()));
  });

  it('is a knob in bpm from 30 to 300 in tempo mode', () => {
    expect(knob(rate({ mode: 'tempo' }))).toEqual({ unit: 'bpm', uiMin: 30, uiMax: 300 });
  });

  it('takes the same values in both modes', () => {
    const limits = ({ min, max, default: def }: ReturnType<typeof rate>) => ({ min, max, def });
    expect(limits(rate())).toEqual({ min: 0, max: 1000, def: 2 });
    expect(limits(rate({ mode: 'tempo' }))).toEqual(limits(rate()));
  });

  it("holds Shape Drums' Beat inside its knob's range", () => {
    const beat = toy(catalog).nodes.beat1!;
    const port = catalog.input(beat, 'rate')!;
    expect(port.unit).toBe('bpm');
    expect(beat.values.rate).toBeGreaterThanOrEqual(port.uiMin!);
    expect(beat.values.rate).toBeLessThanOrEqual(port.uiMax!);
  });

  it('gives a control made for a tempo rate the tempo range and the tempo it has', () => {
    const doc = applyIntents(
      lfo({ mode: 'tempo' }),
      [{ op: 'setValue', node: 'lfo1', port: 'rate', value: 100 }],
      catalog,
    ).doc;
    const { intents } = controlFor(doc, catalog, { node: 'lfo1', port: 'rate' });
    const widget = applyIntents(doc, intents, catalog).doc.nodes.knob1!;
    expect(widget.config).toMatchObject({ min: 30, max: 300 });
    expect(widget.values.value).toBe(100);
  });
});
