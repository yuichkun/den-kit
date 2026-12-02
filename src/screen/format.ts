// How a control's value reads as text (knob readouts, bound text on the plugin),
// and where it sits along the control's travel.
import { fromPosition, toPosition, type Range } from '../behaviors/range.ts';

const digits = (v: number) => {
  const a = Math.abs(v);
  const text = a >= 100 ? v.toFixed(0) : a >= 10 ? v.toFixed(1) : v.toFixed(a >= 1 ? 2 : 3);
  // What rounds to zero reads 0, without a sign (a drag can stop a hair below it).
  return Number(text) === 0 ? '0' : text;
};
export function formatValue(value: number, unit: string) {
  const abs = Math.abs(value);
  // Short times read as milliseconds and high frequencies as kHz, like the patch view.
  if (unit === 's' && abs < 1) return `${digits(value * 1000)} ms`;
  if (unit === 'Hz' && abs >= 1000) return `${digits(value / 1000)} kHz`;
  const text = abs >= 1000 ? `${(value / 1000).toFixed(abs >= 10000 ? 1 : 2)}k` : digits(value);
  return unit ? `${text} ${unit}` : text;
}

const rangeOf = (min: number, max: number, log: boolean): Range => ({
  min,
  max,
  scale: log ? 'log' : 'linear',
});
/** 0..1 position of `value`, where the control's behavior puts it (min may be above max); out-of-range values sit at the ends. */
export function toUnit(value: number, min: number, max: number, log: boolean) {
  if (!(Math.abs(max - min) > 0) || !Number.isFinite(value)) return 0;
  // Into the range first: a log range has no position for 0 and below.
  const v = Math.min(Math.max(min, max), Math.max(Math.min(min, max), value));
  return toPosition(rangeOf(min, max, log), v);
}
export function fromUnit(u: number, min: number, max: number, log: boolean) {
  return fromPosition(rangeOf(min, max, log), u);
}
