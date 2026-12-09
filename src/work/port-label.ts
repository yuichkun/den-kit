// Names for inputs shown on patch modules and on controls made from them.
import type { PortDef } from './catalog.ts';

const shortNames = new Map([
  ['attack', 'A'],
  ['decay', 'D'],
  ['sustain', 'S'],
  ['release', 'R'],
  ['resonance', 'Res'],
  ['frequency', 'Freq'],
  ['frequencyHz', 'Freq'],
  ['cutoffHz', 'Cutoff'],
  ['poleHz', 'Cutoff'],
  ['timeLeftSeconds', 'Time'],
  ['timeSeconds', 'Time'],
  ['feedback', 'Fdbk'],
  ['thresholdDb', 'Thresh'],
  ['depthSeconds', 'Depth'],
  ['rateHz', 'Rate'],
  ['modulatorHz', 'Mod'],
  ['deviationHz', 'Dev'],
  ['feedbackHz', 'Fdbk'],
  ['gainDb', 'Gain'],
  ['semitones', 'Semi'],
  ['octaves', 'Oct'],
  ['phaseOffset', 'Phase'],
  ['correlation', 'Corr'],
  ['seconds', 'Time'],
  ['b', 'Amount'],
  ['hz', 'Base'],
]);

/** A plugin control spells out the module's single-letter shortcuts and keeps the gate input's name. */
export function portLabel(port: PortDef, view: 'patch' | 'plugin'): string {
  if (port.label !== undefined) return port.label;
  if (view === 'plugin' && port.type === 'gate' && port.id === 'gate') return 'gate';
  const short = shortNames.get(port.id);
  if (short && (view === 'patch' || short.length > 1)) return short;
  return port.id.charAt(0).toUpperCase() + port.id.slice(1);
}
