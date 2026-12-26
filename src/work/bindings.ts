// A published input has one value on the sound module. Its plugin control has a stable
// id, range and appearance. An XY pad addresses two such controls in normalized units.
import { defaultValue, isParamInput, type Catalog, type PortDef } from './catalog.ts';
import { fail } from './op-error.ts';
import { own, type PatchDocument, type PatchNode, type PortRef } from './schema.ts';

export const CONTROL_TYPES = ['ui.knob', 'ui.slider', 'ui.toggle', 'ui.button'] as const;
export type ControlType = (typeof CONTROL_TYPES)[number];
export function controlFamily(type: string) {
  if (type === 'ui.knob' || type === 'ui.slider') return 'signal';
  if (type === 'ui.toggle' || type === 'ui.button') return 'gate';
  return undefined;
}

export function publishedInputs(doc: PatchDocument, id: string) {
  const inputs = new Map<string, PatchNode>();
  for (const n of Object.values(doc.nodes))
    if (n.binding?.node === id) inputs.set(n.binding.port, n);
  return inputs;
}

/** Includes a gate that follows the notes only when its module runs in a voice. */
export function canPublish(port: PortDef | undefined): port is PortDef {
  return !!port && !port.hidden && isParamInput(port, 'global');
}

export function checkBindings(doc: PatchDocument, catalog: Catalog) {
  const connected = new Set<string>();
  const wired = new Set<string>();
  for (const { from, to } of Object.values(doc.edges)) {
    connected.add(to.node + '.' + to.port);
    wired.add(from.node);
    wired.add(to.node);
  }
  for (const n of Object.values(doc.nodes)) {
    if (
      n.patchOnly &&
      (n.panel || n.binding || n.xyBindings || catalog.find(n.type)?.kind !== 'widget')
    )
      fail('bad-binding', 'Only a standalone control off the plugin can be patch-only.');
    if (!n.binding && !n.xyBindings) continue;
    if (wired.has(n.id) || n.inside)
      fail('bad-binding', 'A plugin binding cannot have patch cables or live in a part.');
    if (n.binding) {
      const { node, port } = n.binding;
      const source = own(doc.nodes, node);
      const input = source && catalog.input(source, port);
      if (
        !source ||
        source.inside ||
        catalog.find(source.type)?.kind === 'widget' ||
        !canPublish(input) ||
        controlFamily(n.type) !== input.type
      )
        fail('bad-binding', 'Unpublish ' + n.id + ' before changing its input.');
      const key = node + '.' + port;
      if (connected.has(key))
        fail(
          'bad-binding',
          'Unpublish ' +
            key +
            ' in the inspector before connecting a cable or publishing it again.',
        );
      connected.add(key);
    }
    if (n.xyBindings) {
      const { x, y } = n.xyBindings;
      if (
        n.type !== 'ui.xy' ||
        x === y ||
        ![x, y].every(id => {
          const target = own(doc.nodes, id);
          return target && !target.patchOnly && controlFamily(target.type) === 'signal';
        })
      )
        fail('bad-binding', 'Choose two different published knobs or sliders for the XY pad.');
    }
  }
}

function axisRange(control: PatchNode, catalog: Catalog) {
  const port = catalog.input(control, 'value')!;
  const min = port.min ?? 0,
    max = port.max ?? 1;
  return { min, max, log: port.scale === 'log' && min > 0 && max > 0 };
}

function targetValue(doc: PatchDocument, n: PatchNode, catalog: Catalog) {
  const { node, port } = n.binding ?? { node: n.id, port: 'value' };
  const source = doc.nodes[node]!;
  return source.values[port] ?? defaultValue(catalog.input(source, port)!);
}

function axisPosition(doc: PatchDocument, id: string, catalog: Catalog) {
  const n = doc.nodes[id]!;
  const { min, max, log } = axisRange(n, catalog);
  if (min === max) return 0;
  const v = Number(targetValue(doc, n, catalog));
  const position = log
    ? Math.log(Math.max(Math.min(min, max), v) / min) / Math.log(max / min)
    : (v - min) / (max - min);
  return Math.max(0, Math.min(1, position));
}

export function controlWithValues(doc: PatchDocument, n: PatchNode, catalog: Catalog): PatchNode {
  if (n.binding) return { ...n, values: { value: targetValue(doc, n, catalog) } };
  if (!n.xyBindings) return n;
  const { x, y } = n.xyBindings;
  return { ...n, values: { x: axisPosition(doc, x, catalog), y: axisPosition(doc, y, catalog) } };
}

export function controlTarget(
  doc: PatchDocument,
  catalog: Catalog,
  n: PatchNode,
  key: string,
  value: number | boolean,
): PortRef & { value: number | boolean } {
  if (n.xyBindings && (key === 'x' || key === 'y')) {
    const axis = doc.nodes[n.xyBindings[key]]!;
    const { min, max, log } = axisRange(axis, catalog);
    const p = Number(value);
    const raw =
      p === 0 ? min : p === 1 ? max : log ? min * (max / min) ** p : min + (max - min) * p;
    return { ...(axis.binding ?? { node: axis.id, port: 'value' }), value: raw };
  }
  return { ...(n.binding ?? { node: n.id, port: key }), value };
}
