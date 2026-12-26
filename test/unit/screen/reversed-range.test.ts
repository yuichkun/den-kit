// The ends of a control are in travel order, including when values decrease along the way.
import { describe, expect, it } from 'vite-plus/test';
import { Knob, Slider, defaultOf } from '../../../src/behaviors/index.ts';
import { widgetSpec } from '../../../src/screen/build.ts';
import { writeControl } from '../../../src/screen/canvas-api.ts';
import { catalog } from '../../../src/sound/blocks/index.ts';

describe.each([
  { min: 0, max: 10 },
  { min: 10, max: 0 },
])('a control from $min to $max', ({ min, max }) => {
  it.each([
    [3, 3],
    [undefined, min],
    [-2, 0],
    [12, 10],
  ] as const)('with initial %s, starts and resets at %s', (initial, expected) => {
    expect(defaultOf({ min, max, default: initial })).toBe(expected);
    const config: Record<string, number> = { min, max };
    if (initial !== undefined) config.initial = initial;
    for (const type of ['ui.knob', 'ui.slider']) {
      const node = { id: 'level', type, config, values: {}, pos: { x: 0, y: 0 } };
      const spec = widgetSpec(node, catalog, { probes: [] });
      const range = { min, max, default: Number(spec.config.default) };
      const control =
        type === 'ui.knob'
          ? new Knob(range)
          : new Slider(range, { orientation: 'vertical', length: 100 });
      expect(control.value).toBeCloseTo(expected);
      control.set(8);
      control.doubleClick();
      expect(control.value).toBeCloseTo(expected);
    }
  });

  const frame = () => ({
    values: { level: min },
    norms: { level: 0 },
    ranges: { level: { min, max, log: false, unit: '' } },
  });

  it.each([
    [-1, 0, 0],
    [7.5, 7.5, 0.75],
    [12, 10, 1],
  ])('keeps the canvas value and position in sync for set(%s)', (input, value, position) => {
    const f = frame();
    expect(writeControl(f, 'level', input)).toEqual({ value });
    expect(f.values.level).toBe(value);
    expect(f.norms.level).toBe(min < max ? position : 1 - position);
  });

  it('moves from min toward max for setNorm', () => {
    expect(writeControl(frame(), 'level', 0.25, true).value).toBe(min < max ? 2.5 : 7.5);
  });
});
