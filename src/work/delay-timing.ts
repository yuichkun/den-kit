// Delay / Chorus, Ping-Pong Delay and Flanger pass both channels through dry
// when den rejects a base time. Check the expanded patch, where each use of
// a part has its own settings, even before the sound is running.
import type { Catalog } from './catalog.ts';
import type { Issue } from './issues.ts';
import { parameterOf } from './parameters.ts';
import type { PatchDocument, PatchNode, PortRef } from './schema.ts';

export function delayTimingIssue(
  node: PatchNode,
  doc: PatchDocument,
  catalog: Catalog,
  drivers: ReadonlyMap<string, PortRef>,
): Issue | undefined {
  if (
    node.type !== 'den.delayFx' &&
    node.type !== 'den.pingPongDelay' &&
    node.type !== 'den.flanger'
  )
    return;
  const buffer = catalog.get(node.type).config.find(c => c.id === 'maxDelaySeconds');
  const capacity = Number(node.config.maxDelaySeconds ?? buffer?.default);
  // Knobs and switches have a known setting. A cable from a running signal
  // replaces the input's saved value, so never use that value to predict it.
  function setting(port: string): number | undefined {
    const from = drivers.get(`${node.id}.${port}`);
    if (!from) return Math.fround(Number(node.values[port] ?? catalog.input(node, port)?.default));
    const source = doc.nodes[from.node];
    if (!source) return;
    const control = parameterOf(source, catalog);
    if (control)
      return Math.fround(Number(control.value[control.kind === 'xy' ? from.port : 'value']));
    if (source.type === 'kit.value' && !drivers.has(`${source.id}.value`))
      return Math.fround(Number(source.values.value ?? catalog.input(source, 'value')?.default));
  }

  const sync = node.type === 'den.delayFx' ? setting('sync') : 0;
  if (sync === undefined) return;
  const beats = sync >= 0.5;
  const bpm = beats ? setting('bpm') : 60;
  if (bpm === undefined) return;
  const warn = (port: string, message: string): Issue => ({
    severity: 'warning',
    code: 'delay-timing',
    node: node.id,
    port,
    message: `${node.id} passes both channels through unchanged. ${message}`,
  });
  if (bpm < 30 || bpm > 300) return warn('bpm', 'Set the tempo between 30 and 300 bpm.');
  const ports =
    node.type === 'den.flanger'
      ? ['delaySeconds']
      : node.type === 'den.pingPongDelay'
        ? ['timeSeconds']
        : beats
          ? ['beatsLeft', 'beatsRight']
          : ['timeLeftSeconds', 'timeRightSeconds'];

  for (const port of ports) {
    const value = setting(port);
    if (value === undefined) continue;
    // den compares f32 seconds, including the result of the beats conversion.
    const time = beats ? Math.fround((60 * value) / bpm) : value;
    if (time < Math.fround(1 / 48000))
      return warn(port, `Raise ${port} to give at least one sample of delay.`);
    if (time > Math.fround(capacity)) {
      const grow =
        buffer?.max && time <= Math.fround(buffer.max) ? ' or raise maxDelaySeconds' : '';
      return warn(port, `The delay exceeds ${capacity} s. Lower ${port}${grow}.`);
    }
  }
}
