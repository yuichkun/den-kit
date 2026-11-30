// How a module's values read on the patch.
import { describe, expect, it } from 'vite-plus/test';
import { formatValue } from '../../../src/editor/grid-style.ts';

describe('formatValue', () => {
  it('reads a value a hair off zero, where a drag to the middle of -1..1 can stop, without a minus sign', () => {
    expect(formatValue(-1.11022e-16)).toBe('0.00');
    expect(formatValue(-1e-9, 'mix')).toBe('0.0 %');
    expect(formatValue(-1e-9, 'Hz')).toBe('0.0 Hz');
    expect(formatValue(-1e-9, 's')).toBe('0.0 ms');
    expect(formatValue(-0.25)).toBe('-0.25');
  });
});
