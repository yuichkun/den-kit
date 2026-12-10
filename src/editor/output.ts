// Output preferences belong to the listener and apply across works.
import { readOutput, type OutputSettings } from '../work/output.ts';

const KEY = 'den-kit:output';

export function savedOutput(): OutputSettings {
  try {
    return readOutput(JSON.parse(globalThis.localStorage.getItem(KEY) ?? 'null'));
  } catch {
    return readOutput();
  }
}

export function keepOutput(output: OutputSettings) {
  try {
    globalThis.localStorage.setItem(KEY, JSON.stringify(output));
  } catch {
    // The choice still applies for this session.
  }
}
