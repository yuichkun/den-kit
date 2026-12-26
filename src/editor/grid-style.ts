// How the patch shows module types and values (docs/design-system.md).
import type { Catalog, NodeDef, PortDef } from '../work/catalog.ts';
import { expandedId, type Flattened } from '../work/parts.ts';
import type { NodeId, PatchDocument, PortRef } from '../work/schema.ts';
import { signalKinds } from '../work/signals.ts';

/** The color groups of module types. io, code and parts carry no color of their own. */
export type TypeGroup =
  | 'source'
  | 'filter'
  | 'envelope'
  | 'modulation'
  | 'fx'
  | 'dynamics'
  | 'voice'
  | 'ui'
  | 'math'
  | 'neutral';
const GROUPS: Record<string, TypeGroup> = {
  source: 'source',
  filter: 'filter',
  envelope: 'envelope',
  modulation: 'modulation',
  fx: 'fx',
  dynamics: 'dynamics',
  voice: 'voice',
  ui: 'ui',
  math: 'math',
};
/** A module's color group; the class `cat-<group>` (style.css) gives its colors. */
export const typeGroup = (def: NodeDef | undefined): TypeGroup =>
  (def && GROUPS[def.category]) || 'neutral';

/** Follow the use being shown through part ports, including cables that end at another part. */
export function cableKinds(
  doc: PatchDocument,
  catalog: Catalog,
  flat: Flattened,
  path: readonly NodeId[],
) {
  const kind = signalKinds(flat.doc, catalog);
  if (!flat.expanded) return kind;
  const local = signalKinds(doc, catalog);
  return (ref: PortRef) => {
    const node = expandedId(doc, path, ref.node, catalog);
    const source = flat.partSources?.get(`${node}.${ref.port}`);
    if (source) return local(ref) === 'gate' ? 'gate' : kind(source);
    return flat.doc.nodes[node] ? kind({ node, port: ref.port }) : local(ref);
  };
}

export { visibleInputs } from '../work/layout.ts';

export const GRID = { cell: 120, snap: 12, gap: 6 } as const;

/** `value` with `digits` decimals; what rounds to zero has no minus sign. */
const fixed = (value: number, digits: number) => {
  const text = value.toFixed(digits);
  return Number(text) === 0 ? (0).toFixed(digits) : text;
};

export function formatValue(value: number, unit?: string): string {
  const a = Math.abs(value);
  if (unit === 's')
    return a < 1 ? `${fixed(value * 1000, a < 0.01 ? 1 : 0)} ms` : `${fixed(value, 2)} s`;
  if (unit === 'mix' || unit === 'level') return `${fixed(value * 100, 1)} %`;
  if (unit === 'Hz')
    return a >= 1000 ? `${fixed(value / 1000, 2)} kHz` : `${fixed(value, a >= 100 ? 0 : 1)} Hz`;
  const text = a >= 1000 ? fixed(value, 0) : a >= 100 ? fixed(value, 1) : fixed(value, 2);
  return unit && unit !== 'ratio' && unit !== 'q' ? `${text} ${unit}` : text;
}

/** Read a typed value in the input's native unit, or with its displayed unit. */
export function parseValue(text: string, unit?: PortDef['unit']): number | undefined {
  const normalized = text
    .normalize('NFKC')
    .trim()
    .replace(/(\d),(?=\d)/, '$1.');
  if (!normalized) return undefined;
  const bare = Number(normalized);
  if (Number.isFinite(bare)) return bare;

  const match = /^([+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?)\s*([a-z%]+|k\s+hz)$/i.exec(
    normalized,
  );
  if (!match) return undefined;
  let value = Number(match[1]);
  const suffix = match[2].toLowerCase();
  if (unit === 'Hz' && /^(?:k|k\s*hz)$/.test(suffix)) value *= 1000;
  else if (unit === 's' && suffix === 'ms') value /= 1000;
  else if (unit === 'mix' || unit === 'level') {
    if (suffix !== '%') return undefined;
    value /= 100;
  } else if (suffix !== unit?.toLowerCase()) return undefined;
  return Number.isFinite(value) ? value : undefined;
}
