// The patch knob and inspector drag use the comfortable range as one turn of travel.
// The pointer stops at the ends of that turn, but the value can travel to either port limit.
import { knobConfig } from '../screen/controls.ts';
import { clampPortValue, type PortDef } from '../work/catalog.ts';

export function patchKnobRange(port: PortDef) {
  const { min, max, scale } = knobConfig(port);
  const logFloor = scale === 'log' ? Math.min(min, max) : 0;
  // Continue the log curve below its lower end at the same slope, so zero has a finite position.
  const toAxis = (v: number) =>
    logFloor > 0 ? (v < logFloor ? v / logFloor - 1 : Math.log(v / logFloor)) : v;
  const fromAxis = (v: number) => (logFloor > 0 ? logFloor * (v < 0 ? 1 + v : Math.exp(v)) : v);
  const start = toAxis(min);
  const span = toAxis(max) - start;
  return {
    min,
    max,
    position: (value: number) => (span === 0 ? 0 : (toAxis(value) - start) / span),
    valueAt(position: number, digits: number) {
      const value = fromAxis(start + position * span);
      if (port.integer) return clampPortValue(port, value);
      // Outside the dial, a small step can be much smaller than the displayed precision.
      const precision = position < 0 || position > 1 ? 15 : digits;
      return clampPortValue(port, Number(value.toPrecision(precision)));
    },
  };
}
