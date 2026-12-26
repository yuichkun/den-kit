// A plugin control can present an input directly, or drive it over a cable. Both
// take their range, starting value and reset value from the input.
import { defaultValue, isParamInput, type Catalog, type PortDef } from '../work/catalog.ts';
import { portLabel } from '../work/port-label.ts';
import { freeSpotNear } from '../work/layout.ts';
import type { Intent } from '../work/ops.ts';
import {
  edgesOf,
  isControlOutput,
  type PatchDocument,
  type PatchEdge,
  type PatchNode,
} from '../work/schema.ts';
import { isText } from '../work/files.ts';
import { CONTROL_SIZE } from '../work/face.ts';
import { CONTROL_OF } from '../work/skins.ts';
import { groupOf, type WidgetStyle } from '../work/ui.ts';
import { intersects } from './edit.ts';
import { CANVAS_TEMPLATE } from './inserts.ts';
import type { Rect } from './spec.ts';

import type { ControlType } from '../work/bindings.ts';
export type { ControlType };
export { CONTROL_SIZE };
const UNITS = ['Hz', 's', 'dB', 'oct', 'st', 'mix', 'gain', 'ratio', 'note'];

/**
 * A knob's range, scale and unit for an input: its UI range, and a log knob
 * that would start at 0 starts at a small step instead (1 ms, 0.01 Hz, 20 Hz),
 * so the musical part of the range is not squeezed into the first sliver.
 */
export function knobConfig(port: PortDef): {
  min: number;
  max: number;
  scale: 'linear' | 'log';
  unit: string;
} {
  let min = port.uiMin ?? port.min ?? 0;
  const max = port.uiMax ?? port.max ?? 1;
  const scale = port.scale ?? 'linear';
  if (scale === 'log' && min <= 0 && max > 0)
    min = Math.min(
      max / 10,
      port.unit === 's'
        ? 0.001
        : port.unit === 'Hz'
          ? port.roles?.includes('rate')
            ? 0.01
            : 20
          : max / 1000,
    );
  return { min, max, scale, unit: port.unit && UNITS.includes(port.unit) ? port.unit : '' };
}

/** Start at the input's current value without changing which way the dial runs. */
export function controlSettings(
  node: PatchNode,
  port: PortDef,
): Pick<PatchNode, 'config' | 'values'> {
  const current = node.values[port.id] ?? defaultValue(port);
  if (port.type === 'gate') return { config: {}, values: { value: Boolean(current) } };

  const value = Number(current);
  const { min, max, scale, unit } = knobConfig(port);
  const reversed = min > max;
  const low = Math.min(min, max, value);
  const high = Math.max(min, max, value);
  const config: PatchNode['config'] = {
    min: reversed ? high : low,
    max: reversed ? low : high,
    scale: low <= 0 ? 'linear' : scale,
    unit,
  };
  if (typeof port.default === 'number')
    config.initial = Math.min(high, Math.max(low, port.default));
  return { config, values: { value } };
}

export interface ControlRequest {
  node: string;
  port: string;
  /** Bind directly to the input and leave its patch wiring alone. */
  publish?: boolean;
  /** The inspector's + and × are paired on this cable. */
  fromInspector?: true;
  /** Knob by default (a switch for an on/off input). */
  type?: ControlType;
  label?: string;
  /** Where it goes on the plugin; left out: the first free space. */
  panel?: Rect;
  style?: WidgetStyle;
  /** The new control's id; left out: knob1, knob2… */
  id?: string;
}
export class ControlError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ControlError';
  }
}

/** Things on the plugin that a new control should not cover (backdrops, big pictures and full-size canvases do not count). */
export function obstacles(doc: PatchDocument, catalog: Catalog): Rect[] {
  const area = doc.panel.width * doc.panel.height;
  const out: Rect[] = [];
  for (const n of Object.values(doc.nodes))
    if (n.panel && CONTROL_OF[n.type] && catalog.find(n.type)?.kind === 'widget') out.push(n.panel);
  for (const el of Object.values(doc.ui.elements)) {
    if (el.hidden || (el.kind === 'shape' && el.locked) || el.rect.w * el.rect.h > area * 0.4)
      continue;
    out.push(el.rect);
  }
  return out;
}

/** The first place (top to bottom, left to right, on an 8 px grid) where a w × h box fits with a gap around it; null when the plugin is full. */
export function freeSpot(
  doc: PatchDocument,
  catalog: Catalog,
  w: number,
  h: number,
  taken: readonly Rect[] = [],
  margin = 16,
  gap = 12,
): Rect | null {
  const W = doc.panel.width,
    H = doc.panel.height;
  const blocked = [...obstacles(doc, catalog), ...taken].map(r => ({
    x: r.x - gap,
    y: r.y - gap,
    w: r.w + 2 * gap,
    h: r.h + 2 * gap,
  }));
  for (let y = margin; y + h <= H - margin; y += 8) {
    for (let x = margin; x + w <= W - margin; x += 8) {
      const box = { x, y, w, h };
      if (!blocked.some(b => intersects(b, box))) return box;
    }
  }
  return null;
}

/** A fresh id for a new node: `${prefix}1`, `${prefix}2`… not used in the patch or in `taken`. */
export function freshId(
  doc: PatchDocument,
  prefix: string,
  taken: ReadonlySet<string> = new Set(),
): string {
  for (let i = 1; ; i++) {
    const id = `${prefix}${i}`;
    if (!doc.nodes[id] && !doc.ui.elements[id] && !doc.ui.groups[id] && !taken.has(id)) return id;
  }
}

/** The intents that put the requested control on the plugin. */
export function controlFor(
  doc: PatchDocument,
  catalog: Catalog,
  req: ControlRequest,
  taken: ReadonlySet<string> = new Set(),
): { intents: Intent[]; id: string; widget: PatchNode; placed: boolean } {
  const node = doc.nodes[req.node];
  if (!node) throw new ControlError(`No module "${req.node}".`);
  const port = catalog.input(node, req.port);
  if (!port)
    throw new ControlError(
      `${req.node} has no input "${req.port}". Inputs: ${catalog
        .inputs(node)
        .filter(p => !p.hidden)
        .map(p => p.id)
        .join(', ')}.`,
    );
  if (port.role === 'audio')
    throw new ControlError(`${req.node}.${req.port} is an audio input; a control cannot drive it.`);
  const gate = port.type === 'gate';
  const use = gate
    ? 'is on/off: use ui.toggle or ui.button'
    : 'takes a number: use ui.knob or ui.slider';
  const type: ControlType = req.type ?? (gate ? 'ui.toggle' : 'ui.knob');
  if (!Object.hasOwn(CONTROL_SIZE, type))
    throw new ControlError(
      `${JSON.stringify(req.type)} is not a control: ${req.node}.${req.port} ${use}.`,
    );
  if (gate !== (type === 'ui.toggle' || type === 'ui.button'))
    throw new ControlError(`${req.node}.${req.port} ${use}.`);
  const prefix =
    type === 'ui.knob'
      ? 'knob'
      : type === 'ui.slider'
        ? 'slider'
        : type === 'ui.toggle'
          ? 'toggle'
          : 'button';
  const id = req.id ?? freshId(doc, prefix, taken);
  const [w, h] = CONTROL_SIZE[type];
  const spot = req.panel ?? freeSpot(doc, catalog, w, h);
  const panel = spot ?? {
    x: Math.max(0, doc.panel.width - w - 16),
    y: Math.max(0, doc.panel.height - h - 16),
    w,
    h,
  };
  const moduleName =
    node.label ??
    (node.part ? doc.parts[node.part]?.name : undefined) ??
    catalog.get(node.type).title;
  const widget: PatchNode = {
    id,
    type,
    label: req.label ?? `${moduleName} ${portLabel(port, 'plugin')}`,
    panel,
    ...controlSettings(node, port),
    pos: { x: node.pos.x - 220, y: node.pos.y + 40 },
  };
  if (!req.publish) widget.pos = freeSpotNear(doc, catalog, widget, widget.pos);
  if (req.style) widget.style = req.style;
  if (req.publish) {
    widget.binding = { node: node.id, port: port.id };
    widget.values = {};
    widget.pos = { x: 0, y: 0 };
    if (node.type === 'kit.value' && !req.label)
      widget.label = node.label ?? (node.config.integer ? 'Int' : 'Float');
    return { intents: [{ op: 'addNode', node: widget }], id, widget, placed: !!spot };
  }
  return {
    intents: [
      { op: 'addNode', node: widget },
      {
        op: 'connect',
        from: { node: id, port: 'out' },
        to: { node: req.node, port: req.port },
        ...(req.fromInspector && { inspectorControl: true }),
      },
    ],
    id,
    widget,
    placed: !!spot,
  };
}

/** Only a control still dedicated to the input can go with its cable. */
export function removableControl(doc: PatchDocument, catalog: Catalog, cable: PatchEdge): boolean {
  if (cable.inspectorControl !== true || doc.edges[cable.id] !== cable) return false;
  const id = cable.from.node;
  const source = doc.nodes[id];
  const target = doc.nodes[cable.to.node];
  const input = target && catalog.input(target, cable.to.port);
  if (
    !source?.panel ||
    source.inside ||
    !isControlOutput(source, cable.from.port) ||
    !input ||
    input.hidden ||
    !isParamInput(input, 'global') ||
    (source.type === 'ui.toggle') !== (input.type === 'gate') ||
    edgesOf(doc, id).length !== 1 ||
    groupOf(doc.ui, id)
  )
    return false;
  const reference = new RegExp(`\\b${id}\\b`);
  if (doc.ui.look.css && reference.test(doc.ui.look.css)) return false;
  for (const el of Object.values(doc.ui.elements)) {
    if ((el.kind === 'text' || el.kind === 'led') && el.bind?.split('.')[0] === id) return false;
    // The canvas template mentions knob1 only in its example comments.
    if (el.kind === 'canvas' && el.code !== CANVAS_TEMPLATE && reference.test(el.code))
      return false;
    if (
      (el.kind === 'canvas' || el.kind === 'code') &&
      Object.entries(el.props).some(
        ([k, v]) => k === id || (typeof v === 'string' && reference.test(v)),
      )
    )
      return false;
  }
  return !Object.entries(doc.files).some(
    ([path, file]) => path.startsWith('src/') && isText(file) && reference.test(file.text),
  );
}
