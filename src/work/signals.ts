// What a cable carries. The patch draws it and Hear alone listens to the audio outputs.
import type { Catalog } from './catalog.ts';
import type { NodeId, PatchDocument, PortRef } from './schema.ts';

export type SignalKind = 'audio' | 'control' | 'gate';

// Only this input carries the source signal through these modules.
const signalInput = new Map([
  ['kit.voiceMix', 'in'],
  ['kit.tremolo', 'in'],
  ['den.sampleAndHold', 'input'],
]);

/** Some modules, such as Multiply, can carry either a sound or a number. */
export function signalKinds(doc: PatchDocument, catalog: Catalog) {
  function output(ref: PortRef, trace = false): SignalKind | 'inputs' {
    const n = doc.nodes[ref.node];
    if (!n) return 'audio';
    const port = catalog.output(n, ref.port);
    const category = catalog.find(n.type)?.category;
    // A gate is never a sound output, but converting a comparison back to a signal can make a pulse wave.
    if (port?.type === 'gate') return trace && category === 'math' ? 'inputs' : 'gate';
    if (signalInput.has(n.type)) return 'inputs';
    if (
      n.type === 'kit.voiceIn' ||
      n.type === 'kit.mtof' ||
      category === 'envelope' ||
      category === 'ui' ||
      category === 'modulation' ||
      (n.type === 'den.dynamics' && ['gain', 'gainDb', 'envelope'].includes(ref.port)) ||
      port?.unit === 'cycles' ||
      port?.unit === 'note' ||
      port?.unit === 'st' ||
      (port?.unit === 'Hz' && port.roles?.includes('pitch'))
    )
      return 'control';
    // A Codebox can make its own sound.
    return category === 'math' ? 'inputs' : 'audio';
  }

  // Follow sound through the patch once, including feedback through History.
  const next = new Map<NodeId, NodeId[]>();
  const pending: NodeId[] = [];
  for (const { from, to } of Object.values(doc.edges)) {
    const target = doc.nodes[to.node]?.type;
    const input = target && signalInput.get(target);
    if (input && to.port !== input) continue;
    const kind = output(from, true);
    if (kind === 'audio') pending.push(to.node);
    if (kind === 'inputs') {
      const nodes = next.get(from.node) ?? [];
      nodes.push(to.node);
      next.set(from.node, nodes);
    }
  }
  const fed = new Set<NodeId>();
  while (pending.length) {
    const node = pending.pop()!;
    if (fed.has(node)) continue;
    fed.add(node);
    for (const id of next.get(node) ?? []) pending.push(id);
  }
  return (ref: PortRef): SignalKind => {
    const kind = output(ref);
    return kind === 'inputs' ? (fed.has(ref.node) ? 'audio' : 'control') : kind;
  };
}
