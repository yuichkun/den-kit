// How a module's values read on the patch.
import { describe, expect, it } from 'vite-plus/test';
import { cableKinds, formatValue, parseValue } from '../../../src/editor/grid-style.ts';
import { catalog } from '../../../src/sound/blocks/index.ts';
import { applyIntents } from '../../../src/work/ops.ts';
import { flatten } from '../../../src/work/parts.ts';
import { starter } from '../../../src/work/starters.ts';

it('draws each use of a nested part with the signals it carries', () => {
  const doc = applyIntents(
    starter('bass', catalog),
    [
      { op: 'makePart', ids: ['fdepth1'], name: 'Depth', node: 'depth1' },
      { op: 'makePart', ids: ['depth1'], name: 'Outer', node: 'outer1' },
      { op: 'addNode', node: { id: 'outer2', type: 'kit.part', part: 'outer', count: 2 } },
      { op: 'addNode', node: { id: 'sink', type: 'kit.mul' } },
      { op: 'connect', from: { node: 'osc1', port: 'out' }, to: { node: 'outer2', port: 'a' } },
      { op: 'connect', from: { node: 'outer2', port: 'out' }, to: { node: 'sink', port: 'a' } },
    ],
    catalog,
  ).doc;
  const flat = flatten(doc, catalog);
  const cable = (node: string, ...path: string[]) =>
    cableKinds(doc, catalog, flat, path)({ node, port: 'out' });
  expect(flat.issues).toEqual([]);
  for (const [use, kind] of [
    ['outer1', 'control'],
    ['outer2', 'audio'],
  ] as const) {
    expect(cable(use)).toBe(kind);
    expect(cable('depth1', use)).toBe(kind);
    expect(cable('fdepth1', use, 'depth1')).toBe(kind);
    expect(cable(doc.parts.depth!.inputs[0]!.node, use, 'depth1')).toBe(kind);
  }
});

describe('formatValue', () => {
  it('reads a value a hair off zero, where a drag to the middle of -1..1 can stop, without a minus sign', () => {
    expect(formatValue(-1.11022e-16)).toBe('0.00');
    expect(formatValue(-1e-9, 'mix')).toBe('0.0 %');
    expect(formatValue(-1e-9, 'Hz')).toBe('0.0 Hz');
    expect(formatValue(-1e-9, 's')).toBe('0.0 ms');
    expect(formatValue(-0.25)).toBe('-0.25');
  });
});

describe('parseValue', () => {
  it('reads native values, a decimal comma, full-width text and the units of the input', () => {
    expect(parseValue('  +1.5e3 ', 'Hz')).toBe(1500);
    expect(parseValue('1.5k', 'Hz')).toBe(1500);
    expect(parseValue('1.5 kHz', 'Hz')).toBe(1500);
    expect(parseValue('1.50k Hz', 'Hz')).toBe(1500);
    expect(parseValue('４４０', 'Hz')).toBe(440);
    expect(parseValue('１，５ ｋＨｚ', 'Hz')).toBe(1500);
    expect(parseValue('440 Hz', 'Hz')).toBe(440);
    expect(parseValue('５０％', 'mix')).toBe(0.5);
    expect(parseValue('50%', 'level')).toBe(0.5);
    expect(parseValue('50', 'level')).toBe(50);
    expect(parseValue('10ms', 's')).toBe(0.01);
    expect(parseValue('-1,5 dB', 'dB')).toBe(-1.5);
  });

  it('reads each kind of label that a knob shows', () => {
    for (const [value, unit] of [
      [1500, 'Hz'],
      [440, 'Hz'],
      [0.003, 's'],
      [2, 's'],
      [0.2, 'level'],
      [0.4, 'mix'],
      [-6, 'dB'],
      [1.5, 'gain'],
      [12, 'st'],
      [3, 'oct'],
      [0.5, 'cycles'],
      [1, 'beats'],
      [120, 'bpm'],
      [60, 'note'],
      [0.75, 'q'],
      [4, 'ratio'],
      [0, undefined],
    ] as const) {
      expect(parseValue(formatValue(value, unit), unit)).toBe(value);
    }
  });

  it('rejects incompatible units, incomplete numbers, repeated separators and overflow', () => {
    for (const text of [
      'abc',
      '',
      '   ',
      '1,',
      ',5',
      '1,2,3',
      '1.2,3',
      '1,2.3',
      '1 2',
      '1e',
      'NaN',
      'Infinity',
      '1e308 kHz',
      '10ms',
      '50%',
      '1Hz!',
    ]) {
      expect(parseValue(text, 'Hz')).toBeUndefined();
    }
    expect(parseValue('1k', 's')).toBeUndefined();
    expect(parseValue('2 Hz')).toBeUndefined();
    expect(parseValue('50 level', 'level')).toBeUndefined();
  });
});
