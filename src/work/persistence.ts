// The document as JSON (in a work file, see work-file.ts, and in saved records).
// Imports require the patch's main sections. Recovery reads what it can.
// Unknown versions are refused, and individual repairs are reported.
import { checkBindings } from './bindings.ts';
import { fitPortValue, type Catalog } from './catalog.ts';
import { hashString, canonicalJson } from './hash.ts';
import type { Issue } from './issues.ts';
import {
  MAX_COUNT,
  NODE_ID_PATTERN,
  PART_ID_PATTERN,
  PATCH_SCHEMA,
  PATCH_VERSION,
  BASE_PATCH_VERSION,
  PORT_ID_PATTERN,
  THEMES,
  isControlOutput,
  nextNodeId,
  type PartDef,
  type PartParam,
  type PartPort,
  type PatchDocument,
  type PatchEdge,
  type PatchNode,
  type Spread,
  type ThemeId,
} from './schema.ts';
import { applyIntents } from './ops.ts';
import { refreshInterfaces } from './part-ops.ts';
import { CONTROL_OF } from './skins.ts';
import { checkSpread, spreadable, stackable } from './stacks.ts';
import { checkFace } from './face.ts';
import { partInterface, readParamRange } from './parts.ts';
import { readFiles, WORK_LIMITS } from './files.ts';
import {
  LIMITS,
  networkOrigin,
  assetsOf,
  checkElement,
  checkLook,
  checkWidgetStyle,
  emptyUi,
  placedWidgets,
  type CheckContext,
} from './ui.ts';
import { cutText } from './text.ts';

/** Why a work cannot be read: it is no den-kit work, it is one that is damaged, or another den-kit made it. */
export type Refusal = 'not-a-work' | 'damaged' | 'newer' | 'older' | 'json' | 'too-large';
export type ParseResult =
  | { ok: true; doc: PatchDocument; report: Issue[] }
  | { ok: false; error: string; why: Refusal };

const isObject = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === 'object' && !Array.isArray(v);
const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

/** The document as JSON. */
export function serializeDocument(doc: PatchDocument): string {
  // A part's ports are worked out from its definition when the file is read.
  const nodes = Object.fromEntries(
    Object.entries(doc.nodes).map(([id, n]) => {
      if (!n.iface) return [id, n];
      const { iface: _, ...rest } = n;
      return [id, rest];
    }),
  );
  const version = Object.values(doc.nodes).some(
    n =>
      n.binding ||
      n.xyBindings ||
      n.patchOnly ||
      (n.type === 'kit.value' && Object.keys(n.config).length > 0),
  )
    ? PATCH_VERSION
    : BASE_PATCH_VERSION;
  return JSON.stringify({ ...doc, nodes, schema: PATCH_SCHEMA, version }, null, 2) + '\n';
}

export function parseDocument(
  input: unknown,
  catalog: Catalog,
  mode: 'recover' | 'import' = 'recover',
): ParseResult {
  let data: unknown = input;
  if (typeof input === 'string') {
    try {
      data = JSON.parse(input);
    } catch (error) {
      return {
        ok: false,
        error: `Not valid JSON: ${error instanceof Error ? error.message : String(error)}`,
        why: 'json',
      };
    }
  }
  if (!isObject(data))
    return {
      ok: false,
      error: 'Not a den-kit patch (expected a JSON object).',
      why: 'not-a-work',
    };
  if (data.schema !== PATCH_SCHEMA)
    return {
      ok: false,
      error: `Not a den-kit patch (schema is ${JSON.stringify(data.schema ?? null)}).`,
      why: 'not-a-work',
    };
  if (!Number.isInteger(data.version))
    return { ok: false, error: 'Patch version is missing.', why: 'damaged' };
  if ((data.version as number) > PATCH_VERSION)
    return {
      ok: false,
      error: `This patch was made by a newer den-kit (version ${data.version}; this app reads up to ${PATCH_VERSION}).`,
      why: 'newer',
    };
  if ((data.version as number) < BASE_PATCH_VERSION)
    return {
      ok: false,
      error: `This work was made by an earlier preview of den-kit (version ${data.version}); this version cannot open it.`,
      why: 'older',
    };
  if (
    mode === 'import' &&
    (!isObject(data.nodes) || !isObject(data.edges) || !isObject(data.ui) || !isObject(data.files))
  )
    return {
      ok: false,
      error: 'The work file is damaged (its patch could not be read).',
      why: 'damaged',
    };
  const report: Issue[] = [];
  const doc: PatchDocument = {
    schema: PATCH_SCHEMA,
    version: PATCH_VERSION,
    id:
      typeof data.id === 'string' && data.id
        ? cutText(data.id, 80)
        : `patch-${hashString(JSON.stringify(data)).slice(0, 8)}`,
    name: typeof data.name === 'string' && data.name.trim() ? cutText(data.name, 80) : 'Untitled',
    revision:
      Number.isInteger(data.revision) && (data.revision as number) >= 0
        ? (data.revision as number)
        : 0,
    nodes: {},
    edges: {},
    panel: { width: 640, height: 360, theme: 'graphite' },
    ui: emptyUi(),
    parts: {},
    files: {},
  };
  // Files first: the plugin screen refers to assets by path.
  doc.files = readFiles(data.files, report);
  if (isObject(data.panel)) {
    if (finite(data.panel.width) && data.panel.width >= 200)
      doc.panel.width = Math.min(4000, data.panel.width);
    if (finite(data.panel.height) && data.panel.height >= 120)
      doc.panel.height = Math.min(4000, data.panel.height);
    if (THEMES.includes(data.panel.theme as ThemeId)) doc.panel.theme = data.panel.theme as ThemeId;
  }
  const rename = new Map<string, string>();
  const nextSuffix = new Map<string, number>();
  // Spreads are checked once every node's inputs are known (a part's come from its definition).
  const spreads = new Map<string, Record<string, unknown>>();
  const nodeMap = isObject(data.nodes) ? data.nodes : {};
  const keys = Object.keys(nodeMap);
  const nodeList: unknown[] | undefined = Array.isArray(data.nodes) ? data.nodes : undefined;
  const total = nodeList?.length ?? keys.length;
  if (data.nodes !== undefined && !total && !isObject(data.nodes))
    report.push({
      severity: 'warning',
      code: 'bad-nodes',
      message: 'nodes was not an object; no nodes loaded.',
    });
  const kept = Math.min(total, WORK_LIMITS.modules);
  for (let i = 0; i < kept; i++) {
    const key = nodeList ? String(i) : keys[i]!;
    const raw = nodeList ? nodeList[i] : nodeMap[key];
    if (!isObject(raw) || typeof raw.type !== 'string') {
      report.push({
        severity: 'warning',
        code: 'dropped-node',
        message: `Dropped node "${key}": missing type.`,
      });
      continue;
    }
    let id = typeof raw.id === 'string' ? raw.id : key;
    if (!NODE_ID_PATTERN.test(id) || doc.nodes[id]) {
      const fresh = nextNodeId(doc, raw.type.split('.').pop() ?? 'node', undefined, nextSuffix);
      report.push({
        severity: 'warning',
        code: 'renamed-node',
        node: fresh,
        message: `Node id "${id}" was invalid or duplicated; renamed to ${fresh}.`,
      });
      id = fresh;
    }
    rename.set(key, id);
    if (typeof raw.id === 'string' && !rename.has(raw.id)) rename.set(raw.id, id);
    const node: PatchNode = {
      id,
      type: raw.type,
      pos:
        isObject(raw.pos) && finite(raw.pos.x) && finite(raw.pos.y)
          ? { x: raw.pos.x, y: raw.pos.y }
          : { x: 0, y: 0 },
      config: {},
      values: {},
    };
    if (raw.binding !== undefined) {
      if (
        !isObject(raw.binding) ||
        typeof raw.binding.node !== 'string' ||
        typeof raw.binding.port !== 'string'
      )
        return { ok: false, error: 'Invalid plugin input binding.', why: 'damaged' };
      node.binding = { node: raw.binding.node, port: raw.binding.port };
    }
    if (raw.xyBindings !== undefined) {
      if (
        !isObject(raw.xyBindings) ||
        typeof raw.xyBindings.x !== 'string' ||
        typeof raw.xyBindings.y !== 'string'
      )
        return { ok: false, error: 'Invalid XY pad binding.', why: 'damaged' };
      node.xyBindings = { x: raw.xyBindings.x, y: raw.xyBindings.y };
    }
    if (raw.patchOnly === true) node.patchOnly = true;
    const def = catalog.find(raw.type);
    if (!def)
      report.push({
        severity: 'error',
        code: 'unknown-type',
        node: id,
        message: `Unknown block "${raw.type}"; kept as a missing block.`,
      });
    if (typeof raw.label === 'string') node.label = cutText(raw.label, 80);
    if (isObject(raw.config))
      for (const [k, v] of Object.entries(raw.config)) {
        if (typeof v === 'string' || typeof v === 'boolean' || finite(v)) node.config[k] = v;
        else
          report.push({
            severity: 'warning',
            code: 'dropped-config',
            node: id,
            message: `Dropped config ${k}: not a plain value.`,
          });
      }
    if (isObject(raw.values))
      for (const [k, v] of Object.entries(raw.values)) {
        if (typeof v === 'boolean' || finite(v)) node.values[k] = v;
        else
          report.push({
            severity: 'warning',
            code: 'dropped-value',
            node: id,
            port: k,
            message: `Dropped value ${k}: not a finite number.`,
          });
      }
    if (
      isObject(raw.panel) &&
      finite(raw.panel.x) &&
      finite(raw.panel.y) &&
      finite(raw.panel.w) &&
      finite(raw.panel.h) &&
      raw.panel.w > 0 &&
      raw.panel.h > 0
    )
      node.panel = { x: raw.panel.x, y: raw.panel.y, w: raw.panel.w, h: raw.panel.h };
    if (typeof raw.code === 'string') node.code = cutText(raw.code, 64000);
    if (isObject(raw.ports) && Array.isArray(raw.ports.inputs) && Array.isArray(raw.ports.outputs))
      node.ports = {
        inputs: raw.ports.inputs
          .filter(isObject)
          .map(p => ({ id: String(p.id), type: p.type === 'gate' ? 'gate' : 'signal' })),
        outputs: raw.ports.outputs
          .filter(isObject)
          .map(p => ({ id: String(p.id), type: p.type === 'gate' ? 'gate' : 'signal' })),
      };
    else if (def?.kind === 'codebox') node.ports = { inputs: [], outputs: [] };
    if (typeof raw.text === 'string') node.text = cutText(raw.text, 2000);
    if (typeof raw.inside === 'string' && raw.inside) node.inside = raw.inside;
    if (raw.type === 'kit.part' && typeof raw.part === 'string') node.part = raw.part;
    if (raw.count !== undefined && raw.count !== 1) {
      if (
        !Number.isInteger(raw.count) ||
        (raw.count as number) < 1 ||
        (raw.count as number) > MAX_COUNT
      )
        report.push({
          severity: 'warning',
          code: 'dropped-count',
          node: id,
          message: `Dropped ×${String(raw.count)} on ${id}: a count is a whole number from 1 to ${MAX_COUNT}.`,
        });
      else if (def && !stackable(catalog, raw.type))
        report.push({
          severity: 'warning',
          code: 'dropped-count',
          node: id,
          message: `Dropped ×${raw.count} on ${id}: ${def.title} cannot run as copies.`,
        });
      else node.count = raw.count as number;
    }
    if (raw.spread !== undefined) {
      if (isObject(raw.spread)) spreads.set(id, raw.spread);
      else
        report.push({
          severity: 'warning',
          code: 'dropped-spread',
          node: id,
          message: `Dropped the spreads of ${id}: not an object.`,
        });
    }
    if (raw.style !== undefined) {
      const control = CONTROL_OF[raw.type];
      try {
        if (!control) throw new Error('only widgets have a plugin style');
        node.style = checkWidgetStyle(control, raw.style, lenient(doc, report, id));
      } catch (error) {
        report.push({
          severity: 'warning',
          code: 'dropped-style',
          node: id,
          message: `Dropped the look of ${id}: ${error instanceof Error ? error.message : String(error)}`,
        });
      }
    }
    if (def) {
      // Drop config keys and values the block does not know (report them). A part's inputs are known once its definition is read.
      for (const k of Object.keys(node.config))
        if (!def.config.some(c => c.id === k)) {
          delete node.config[k];
          report.push({
            severity: 'warning',
            code: 'dropped-config',
            node: id,
            message: `Dropped unknown config "${k}".`,
          });
        }
      if (def.kind !== 'part') repairValues(node, catalog, report);
    }
    if (raw.stepped !== undefined) {
      const ports = catalog.inputs(node).filter(port => catalog.canGlide(node, port));
      const kept = new Set<string>();
      if (Array.isArray(raw.stepped))
        for (const name of raw.stepped) {
          if (ports.some(port => port.id === name)) kept.add(name);
          else
            report.push({
              severity: 'warning',
              code: 'dropped-glide',
              node: id,
              message: `Dropped an unavailable stepped input on ${id}.`,
            });
        }
      else
        report.push({
          severity: 'warning',
          code: 'dropped-glide',
          node: id,
          message: `Dropped the stepped inputs on ${id}: expected a list.`,
        });
      if (kept.size) node.stepped = [...kept];
    }
    doc.nodes[id] = node;
  }
  const omitted = total - kept;
  if (omitted > 0)
    report.push({
      severity: 'warning',
      code: 'dropped-node',
      message: `${omitted} ${omitted === 1 ? 'module was' : 'modules were'} left out: a work holds at most ${WORK_LIMITS.modules} modules.`,
    });
  for (const n of Object.values(doc.nodes)) {
    if (n.binding) {
      n.binding.node = rename.get(n.binding.node) ?? n.binding.node;
      n.values = {};
    }
    if (n.xyBindings) {
      n.xyBindings.x = rename.get(n.xyBindings.x) ?? n.xyBindings.x;
      n.xyBindings.y = rename.get(n.xyBindings.y) ?? n.xyBindings.y;
    }
  }
  const faces = readParts(data.parts, doc, report, rename);
  const orphans = Object.values(doc.nodes).filter(
    n => n.inside !== undefined && !doc.parts[n.inside],
  );
  for (const n of orphans) delete doc.nodes[n.id];
  if (orphans.length)
    report.push({
      severity: 'warning',
      code: 'dropped-node',
      message: `Dropped ${orphans.length} node(s) inside a part the file does not define (${orphans
        .slice(0, 4)
        .map(n => n.id)
        .join(', ')}).`,
    });
  refreshInterfaces(doc, catalog);
  for (const n of Object.values(doc.nodes))
    if (n.type === 'kit.part') repairValues(n, catalog, report);
  // Faces are checked once the parts' parameters are known.
  for (const [id, raw] of faces) {
    const def = doc.parts[id];
    if (!def) continue;
    try {
      def.face = checkFace(raw, def, partInterface(doc, catalog, def).inputs, {
        assets: assetsOf(doc.files),
        lenient: true,
        warn: message => report.push({ severity: 'warning', code: 'face-reference', message }),
      });
    } catch (error) {
      report.push({
        severity: 'warning',
        code: 'dropped-face',
        message: `Dropped the face of part "${id}": ${error instanceof Error ? error.message : String(error)}`,
      });
    }
  }
  for (const [id, raw] of spreads) {
    const node = doc.nodes[id];
    if (!node) continue;
    if (!catalog.has(node.type)) {
      report.push({
        severity: 'warning',
        code: 'dropped-spread',
        node: id,
        message: `Dropped the spreads of ${id}: its block is unknown.`,
      });
      continue;
    }
    const kept: Record<string, Spread> = {};
    for (const [port, value] of Object.entries(raw)) {
      const def = catalog.input(node, port);
      const checked = spreadable(def)
        ? checkSpread(value, def!)
        : `${port} is not a knob that can spread`;
      if (typeof checked === 'string')
        report.push({
          severity: 'warning',
          code: 'dropped-spread',
          node: id,
          port,
          message: `Dropped the spread of ${id}.${port}: ${checked}.`,
        });
      else kept[port] = checked;
    }
    if (Object.keys(kept).length) node.spread = kept;
  }
  const rawEdges = isObject(data.edges)
    ? Object.values(data.edges)
    : Array.isArray(data.edges)
      ? (data.edges as unknown[])
      : [];
  const taken = new Set<string>();
  let counter = 0;
  for (const raw of rawEdges) {
    if (!isObject(raw) || !isObject(raw.from) || !isObject(raw.to)) {
      report.push({
        severity: 'warning',
        code: 'dropped-edge',
        message: 'Dropped a malformed cable.',
      });
      continue;
    }
    const from = rename.get(String(raw.from.node)),
      to = rename.get(String(raw.to.node));
    const fromPort = String(raw.from.port),
      toPort = String(raw.to.port);
    if (!from || !to) {
      report.push({
        severity: 'warning',
        code: 'dropped-edge',
        message: `Dropped cable ${String(raw.from.node)}.${fromPort} → ${String(raw.to.node)}.${toPort}: missing node.`,
      });
      continue;
    }
    if (!doc.nodes[from] || !doc.nodes[to]) {
      report.push({
        severity: 'warning',
        code: 'dropped-edge',
        message: `Dropped cable ${from}.${fromPort} → ${to}.${toPort}: missing node.`,
      });
      continue;
    }
    const source = doc.nodes[from]!,
      target = doc.nodes[to]!;
    if (
      (catalog.has(source.type) && !catalog.output(source, fromPort)) ||
      (catalog.has(target.type) && !catalog.input(target, toPort))
    ) {
      report.push({
        severity: 'warning',
        code: 'dropped-edge',
        message: `Dropped cable ${from}.${fromPort} → ${to}.${toPort}: unknown port.`,
      });
      continue;
    }
    if ((source.inside ?? '') !== (target.inside ?? '')) {
      report.push({
        severity: 'warning',
        code: 'dropped-edge',
        message: `Dropped cable ${from}.${fromPort} → ${to}.${toPort}: it crosses the edge of a part.`,
      });
      continue;
    }
    const key = `${to}.${toPort}`;
    if (taken.has(key)) {
      report.push({
        severity: 'warning',
        code: 'dropped-edge',
        node: to,
        port: toPort,
        message: `Dropped a second cable into ${key}.`,
      });
      continue;
    }
    taken.add(key);
    let id =
      typeof raw.id === 'string' && /^[A-Za-z0-9_-]{1,40}$/.test(raw.id) && !doc.edges[raw.id]
        ? raw.id
        : '';
    while (!id || doc.edges[id]) id = `e${++counter}`;
    const edge: PatchEdge = {
      id,
      from: { node: from, port: fromPort },
      to: { node: to, port: toPort },
    };
    if (raw.inspectorControl === true && isControlOutput(source, fromPort))
      edge.inspectorControl = true;
    doc.edges[id] = edge;
  }
  if (isObject(data.panel) && (data.version as number) >= 2) {
    if (finite(data.panel.width) && data.panel.width >= 120)
      doc.panel.width = Math.min(4000, data.panel.width);
    if (finite(data.panel.height) && data.panel.height >= 80)
      doc.panel.height = Math.min(4000, data.panel.height);
  }
  if (isObject(data.ui)) readUi(data.ui, doc, report, rename);
  function finish(loaded: PatchDocument): ParseResult {
    try {
      checkBindings(loaded, catalog);
    } catch (error) {
      return {
        ok: false,
        error: error instanceof Error ? error.message : 'Invalid plugin binding.',
        why: 'damaged',
      };
    }
    // stackOrder draws unlisted controls in patch order. Keep those layers when undo reinserts a node.
    loaded.ui.order = [...new Set([...loaded.ui.order, ...placedWidgets(loaded, catalog)])];
    return { ok: true, doc: loaded, report };
  }
  if (!Object.keys(doc.parts).length) return finish(doc);
  // Parts: inputs, outputs and parameters follow what is inside; parts nothing uses are dropped (as after any edit).
  try {
    const before = new Set(Object.keys(doc.parts));
    const synced = applyIntents(doc, [], catalog).doc;
    const gone = [...before].filter(id => !synced.parts[id]);
    if (gone.length)
      report.push({
        severity: 'info',
        code: 'dropped-part',
        message: `Dropped part(s) nothing uses: ${gone.join(', ')}.`,
      });
    return finish({ ...synced, revision: doc.revision });
  } catch (error) {
    return {
      ok: false,
      error: `The parts in this file could not be read: ${error instanceof Error ? error.message : String(error)}`,
      why: 'damaged',
    };
  }
}

function repairValues(node: PatchNode, catalog: Catalog, report: Issue[]) {
  const ports = new Map(catalog.inputs(node).map(p => [p.id, p]));
  for (const [k, value] of Object.entries(node.values)) {
    const port = ports.get(k);
    if (!port) {
      delete node.values[k];
      report.push({
        severity: 'warning',
        code: 'dropped-value',
        node: node.id,
        port: k,
        message: `Dropped value for unknown input "${k}".`,
      });
    } else if (
      (node.type === 'kit.codebox' || (node.type === 'kit.part' && port.role === 'control')) &&
      (port.type === 'gate') !== (typeof value === 'boolean')
    ) {
      const converted = fitPortValue(port, value);
      node.values[k] = converted;
      report.push({
        severity: 'info',
        code: 'converted-value',
        node: node.id,
        port: k,
        message: `Converted ${node.id}.${k} from ${value} to ${converted} to match its input type.`,
      });
    }
  }
}

/** Part definitions: what can be read is kept (node references follow renamed nodes), the rest reported. */
function readParts(
  raw: unknown,
  doc: PatchDocument,
  report: Issue[],
  rename: Map<string, string>,
): Map<string, unknown> {
  const faces = new Map<string, unknown>();
  if (raw === undefined) return faces;
  if (!isObject(raw)) {
    report.push({
      severity: 'warning',
      code: 'dropped-part',
      message: 'parts was not an object; no parts loaded.',
    });
    return faces;
  }
  const ref = (id: unknown) => (typeof id === 'string' ? (rename.get(id) ?? id) : '');
  for (const [key, value] of Object.entries(raw)) {
    if (!isObject(value) || !PART_ID_PATTERN.test(key)) {
      report.push({
        severity: 'warning',
        code: 'dropped-part',
        message: `Dropped part "${key}": ${isObject(value) ? 'its id is invalid' : 'not an object'}.`,
      });
      continue;
    }
    const taken = new Set<string>();
    const ports = (list: unknown): PartPort[] => {
      const out: PartPort[] = [];
      if (Array.isArray(list))
        for (const p of list)
          if (
            isObject(p) &&
            typeof p.id === 'string' &&
            PORT_ID_PATTERN.test(p.id) &&
            !taken.has(p.id)
          ) {
            taken.add(p.id);
            out.push({ id: p.id, node: ref(p.node) });
          }
      return out;
    };
    const inputs = ports(value.inputs);
    const params: PartParam[] = [];
    if (Array.isArray(value.params))
      for (const p of value.params) {
        if (
          !isObject(p) ||
          typeof p.id !== 'string' ||
          !PORT_ID_PATTERN.test(p.id) ||
          taken.has(p.id) ||
          typeof p.port !== 'string'
        ) {
          report.push({
            severity: 'warning',
            code: 'dropped-param',
            message: `Part "${key}": dropped a parameter that could not be read.`,
          });
          continue;
        }
        taken.add(p.id);
        const range = p.range === undefined ? undefined : readParamRange(p.range);
        if (p.range !== undefined && !range)
          report.push({
            severity: 'warning',
            code: 'dropped-range',
            message: `Part "${key}": the range of parameter "${p.id}" could not be read; it uses its knob's own.`,
          });
        params.push({
          id: p.id,
          node: ref(p.node),
          port: p.port,
          ...(typeof p.label === 'string' && p.label.trim()
            ? { label: cutText(p.label.trim(), 40) }
            : {}),
          ...(range ? { range } : {}),
        });
      }
    taken.clear();
    const def: PartDef = {
      id: key,
      name:
        typeof value.name === 'string' && value.name.trim() ? cutText(value.name.trim(), 60) : key,
      inputs,
      outputs: ports(value.outputs),
      params,
    };
    if (typeof value.doc === 'string' && value.doc.trim()) def.doc = cutText(value.doc.trim(), 600);
    if (
      isObject(value.from) &&
      typeof value.from.id === 'string' &&
      Number.isInteger(value.from.version)
    )
      def.from = {
        id: value.from.id.slice(0, 80),
        version: value.from.version as number,
        ...(typeof value.from.hash === 'string' ? { hash: value.from.hash.slice(0, 64) } : {}),
      };
    if (value.face !== undefined) faces.set(key, value.face);
    doc.parts[key] = def;
  }
  return faces;
}

function lenient(doc: PatchDocument, report: Issue[], node?: string): CheckContext {
  const widgets: Record<string, true> = {};
  for (const n of Object.values(doc.nodes)) if (CONTROL_OF[n.type]) widgets[n.id] = true;
  return {
    assets: assetsOf(doc.files),
    nodes: widgets,
    lenient: true,
    warn: message => report.push({ severity: 'warning', code: 'missing-reference', node, message }),
  };
}

/** The plugin's screen: everything that can be read is kept, the rest reported. */
function readUi(
  raw: Record<string, unknown>,
  doc: PatchDocument,
  report: Issue[],
  rename: Map<string, string>,
) {
  const ui = doc.ui;
  const ref = (id: unknown) => (typeof id === 'string' ? (rename.get(id) ?? id) : '');
  if (raw.look !== undefined) {
    try {
      ui.look = checkLook(raw.look, lenient(doc, report));
    } catch (error) {
      report.push({
        severity: 'warning',
        code: 'dropped-look',
        message: `Dropped the plugin's look: ${error instanceof Error ? error.message : String(error)}`,
      });
    }
  }
  if (isObject(raw.elements)) {
    const keys = Object.keys(raw.elements);
    const kept = Math.min(keys.length, LIMITS.elements);
    for (let i = 0; i < kept; i++) {
      const key = keys[i]!;
      const value = raw.elements[key];
      try {
        if (!NODE_ID_PATTERN.test(key) || doc.nodes[key])
          throw new Error('its id is invalid or taken by a module');
        const el = checkElement(
          {
            ...(isObject(value) ? value : {}),
            id: key,
            ...(isObject(value) && typeof value.bind === 'string' && value.bind !== '@level'
              ? { bind: value.bind.replace(/^[^.]+/, m => ref(m)) }
              : {}),
          },
          lenient(doc, report, key),
        );
        ui.elements[key] = el;
      } catch (error) {
        report.push({
          severity: 'warning',
          code: 'dropped-element',
          message: `Dropped plugin element "${key}": ${error instanceof Error ? error.message : String(error)}`,
        });
      }
    }
    const omitted = keys.length - kept;
    if (omitted > 0)
      report.push({
        severity: 'warning',
        code: 'dropped-element',
        message: `${omitted} ${omitted === 1 ? 'element was' : 'elements were'} left out: a plugin holds at most ${LIMITS.elements} elements.`,
      });
  }
  const exists = (id: string) => !!ui.elements[id] || !!doc.nodes[id];
  if (Array.isArray(raw.order)) ui.order = [...new Set(raw.order.map(ref).filter(exists))];
  if (isObject(raw.groups)) {
    const taken = new Set<string>();
    for (const [g, members] of Object.entries(raw.groups)) {
      if (!NODE_ID_PATTERN.test(g) || exists(g) || !Array.isArray(members)) {
        report.push({
          severity: 'warning',
          code: 'dropped-group',
          message: `Dropped group "${g}".`,
        });
        continue;
      }
      const kept = [...new Set(members.map(ref).filter(id => exists(id) && !taken.has(id)))];
      // A part's face (`<use>Face`) may be one control.
      if (kept.length >= 2 || (kept.length === 1 && g.endsWith('Face'))) {
        ui.groups[g] = kept;
        for (const id of kept) taken.add(id);
      } else
        report.push({
          severity: 'warning',
          code: 'dropped-group',
          message: `Dropped group "${g}": fewer than two of its members are on the plugin.`,
        });
    }
  }
  if (Array.isArray(raw.network)) {
    const network = raw.network
      .filter(isObject)
      .map(n => ({
        origin: networkOrigin(String(n.origin ?? '')),
        reason: String(n.reason ?? '')
          .trim()
          .slice(0, LIMITS.reason),
      }))
      .filter((n): n is { origin: string; reason: string } => !!n.origin && !!n.reason)
      .filter((n, i, all) => all.findIndex(m => m.origin === n.origin) === i)
      .slice(0, LIMITS.network);
    if (network.length) ui.network = network;
  }
}

/** Autosave record with a checksum, so a torn or corrupted write is detected on load. */
export interface SaveRecord {
  savedAt: number;
  checksum: string;
  text: string;
}

export function makeSaveRecord(doc: PatchDocument, now = Date.now()): SaveRecord {
  const text = serializeDocument(doc);
  return { savedAt: now, checksum: hashString(text), text };
}

export function readSaveRecord(record: unknown, catalog: Catalog): ParseResult {
  if (!isObject(record) || typeof record.text !== 'string' || typeof record.checksum !== 'string')
    return { ok: false, error: 'Autosave record is malformed.', why: 'damaged' };
  if (hashString(record.text) !== record.checksum)
    return { ok: false, error: 'Autosave checksum mismatch (corrupted write).', why: 'damaged' };
  return parseDocument(record.text, catalog);
}

/** Structural identity used to check export → import round trips. */
export function documentHash(doc: PatchDocument): string {
  return hashString(
    canonicalJson({
      nodes: doc.nodes,
      edges: doc.edges,
      panel: doc.panel,
      name: doc.name,
      ui: doc.ui,
      parts: doc.parts,
      files: doc.files,
    }),
  );
}
