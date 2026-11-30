// How values read on the plugin: short times in ms, high frequencies in kHz.
import { describe, expect, it } from 'vite-plus/test';
import { formatValue, fromUnit, toUnit } from '../../../src/screen/format.ts';

describe('formatValue', () => {
  it('reads times under a second as milliseconds', () => {
    expect(formatValue(0.42, 's')).toBe('420 ms');
    expect(formatValue(0.0015, 's')).toBe('1.50 ms');
    expect(formatValue(0.06, 's')).toBe('60.0 ms');
    expect(formatValue(0, 's')).toBe('0 ms');
    expect(formatValue(2.6, 's')).toBe('2.60 s');
  });
  it('reads frequencies from 1000 Hz up as kHz', () => {
    expect(formatValue(340, 'Hz')).toBe('340 Hz');
    expect(formatValue(2600, 'Hz')).toBe('2.60 kHz');
    expect(formatValue(11025, 'Hz')).toBe('11.0 kHz');
  });
  it('keeps three significant digits otherwise', () => {
    expect(formatValue(0.72, '')).toBe('0.720');
    expect(formatValue(-32, 'dB')).toBe('-32.0 dB');
    expect(formatValue(14, 'st')).toBe('14.0 st');
    expect(formatValue(12000, '')).toBe('12.0k');
  });
  it('reads a value a hair off zero, where a drag to the middle of -1..1 stops, as 0', () => {
    expect(formatValue(-8.9e-16, '')).toBe('0');
    expect(formatValue(8.9e-16, '')).toBe('0');
    expect(formatValue(-1e-9, 's')).toBe('0 ms');
  });
  it('maps values onto 0..1 and back (log ranges too)', () => {
    expect(toUnit(1000, 100, 10000, true)).toBeCloseTo(0.5);
    expect(fromUnit(0.5, 100, 10000, true)).toBeCloseTo(1000);
    expect(toUnit(5, 0, 10, false)).toBe(0.5);
  });
  it('maps a range whose min is above its max where the control moves on it', () => {
    expect(toUnit(0.25, 1, 0, false)).toBe(0.75);
    expect(toUnit(2, 1, 0, false)).toBe(0);
    expect(toUnit(1000, 10000, 100, true)).toBeCloseTo(0.5);
    expect(fromUnit(0.75, 1, 0, false)).toBe(0.25);
  });
});
