// Copy, paste and duplicate for the selection: the same in the patch and in the
// UI view (a widget is a module there too; decorations are the plugin's
// own). Cables between copied modules come along, so do groups copied whole; a
// lamp or readout copied with the control it points at points at the copy; pasted
// things shift a little so they do not hide the originals, and in the patch further
// on while a pasted module would land on another (placement.ts). File settings and
// plugin layers carry asset metadata; the paste reads the contents from the session’s store.
// A part use carries its definition, including the parts used inside it.
// Code parts keep their live references here and take a snapshot to other works.
import { codeProject } from '../workspace/template.ts';
import { collectCode, placeCode } from '../work/part-code.ts';
import { controlWithValues } from '../work/bindings.ts';
import { clampPortValue } from '../work/catalog.ts';
import { freeSpotNear } from '../work/layout.ts';
import { bundleHash, extractBundle, type PartBundle } from '../work/library.ts';
import { applyIntents, ModuleLimitError, OpError, type Intent } from '../work/ops.ts';
import { checkPlacement } from '../work/part-ops.ts';
import { CONTROL_OF, skinDef } from '../work/skins.ts';
import { nextNodeId, type PartDef, type PatchDocument, type PatchNode } from '../work/schema.ts';
import {
  assetsOf,
  assetSource,
  assetUses,
  emptyUi,
  placedWidgets,
  stackOrder,
  type AssetMeta,
  type UiElement,
  type WidgetStyle,
} from '../work/ui.ts';
import { sidebarTools } from './keys.ts';
import type { KitSession } from './session.ts';
import { clearOffset, PASTE_STEP } from './placement.ts';

interface Copied {
  work: string;
  sources: ReturnType<typeof collectCode>;
  nodes: PatchNode[];
  parts: Map<string, { bundle: PartBundle; hash: string; from: PartDef['from']; use: string }>;
  assets: Map<string, AssetMeta>;
  edges: PatchDocument['edges'][string][];
  layers: (UiElement | PatchNode)[];
  groups: string[][];
}
let copied: Copied | null = null;

/** Only file pickers refer to assets. Other config strings and a codebox's source stay literal. */
function assetSettings(session: KitSession, node: PatchNode) {
  const settings: [key: string, path: string][] = [];
  for (const field of session.catalog.find(node.type)?.config ?? []) {
    const path = node.config[field.id];
    if (field.kind === 'asset' && typeof path === 'string' && path) settings.push([field.id, path]);
  }
  return settings;
}

function screenAssets(nodes: PatchNode[], layers: Copied['layers']) {
  const elements = Object.fromEntries(layers.filter(el => 'kind' in el).map(el => [el.id, el]));
  return assetUses(
    { ...emptyUi(), elements },
    nodes.map(n => [n.id, n.style]),
  ).keys();
}

export function copySelection(
  session: KitSession,
  selection: Iterable<string> = session.selection.value,
): boolean {
  const doc = session.doc.value,
    picked = new Set(selection);
  const ids = new Set([...picked].filter(id => doc.nodes[id]));
  const layers = stackOrder(doc.ui, placedWidgets(doc, session.catalog))
    .filter(id => picked.has(id))
    .map(id => doc.ui.elements[id] ?? doc.nodes[id]!);
  if (!ids.size && !layers.length) return false;
  // A control copied without its target needs the value it had when copied.
  const nodes = [...ids].map(id => controlWithValues(doc, doc.nodes[id]!, session.catalog));
  const parts: Copied['parts'] = new Map();
  for (const { part, id } of nodes) {
    if (!part || !doc.parts[part] || parts.has(part)) continue;
    const bundle = extractBundle(doc, part);
    parts.set(part, { bundle, hash: bundleHash(bundle), from: doc.parts[part].from, use: id });
  }
  const files = assetsOf(doc.files);
  const assets = new Map<string, AssetMeta>();
  for (const node of nodes)
    for (const [, path] of assetSettings(session, node)) {
      const meta = files[path];
      if (meta) assets.set(path, meta);
    }
  const sources = collectCode(doc.files, layers);
  for (const path of [...screenAssets(nodes, layers), ...sources.assets]) {
    const meta = files[path];
    if (meta) assets.set(path, meta);
  }
  copied = {
    work: doc.id,
    sources,
    nodes,
    parts,
    assets,
    edges: Object.values(doc.edges).filter(e => ids.has(e.from.node) && ids.has(e.to.node)),
    layers,
    groups: Object.values(doc.ui.groups).filter(m => m.every(id => picked.has(id))),
  };
  return true;
}

type ImportPart = Extract<Intent, { op: 'importPart' }>;

/** Try the bundle operations on a copy so other selected modules still paste if a part cannot.
 * Place outer bundles first: a selected use may share a definition one of them brings along.
 */
function planParts(session: KitSession, selection: Copied) {
  let doc = session.doc.value;
  const matches = new Map<string, string>();
  const imports = new Map<string, { project: Intent[]; intent: ImportPart; node: string }>();
  const refused = new Map<string, string>();
  const hashes = new Map<string, string>();
  const outerFirst = [...selection.parts.values()].sort(
    (a, b) => Object.keys(b.bundle.parts).length - Object.keys(a.bundle.parts).length,
  );
  for (const { bundle, hash, from, use } of outerFirst) {
    const same = (def: PartDef) => {
      if (def.name !== bundle.part.name) return false;
      if (!hashes.has(def.id)) hashes.set(def.id, bundleHash(extractBundle(doc, def.id)));
      return hashes.get(def.id) === hash;
    };
    const id = bundle.part.id;
    const original = doc.parts[id];
    const match = original && same(original) ? original : Object.values(doc.parts).find(same);
    if (match) {
      matches.set(id, match.id);
      continue;
    }
    const intent: ImportPart = { op: 'importPart', bundle, from };
    try {
      // Plan outside the destination part so its contents still compare as they were before paste.
      const project = codeProject(doc.files, bundle.code);
      const result = applyIntents(doc, [...project, intent], session.catalog);
      doc = result.doc;
      const node = result.created[0]!;
      matches.set(id, doc.nodes[node]!.part!);
      imports.set(use, { project, intent, node });
    } catch (error) {
      if (error instanceof ModuleLimitError) return error;
      if (!(error instanceof OpError)) throw error;
      refused.set(id, error.message.replace(/\.$/, ''));
    }
  }
  return { doc, matches, imports, refused };
}

/**
 * Paste what was copied (into the part the Sound view shows, or the main patch); the new things become the selection.
 * Modules that cannot go there stay behind and the rest is pasted: the toast says why. A module the patch has one of,
 * such as Out, stays behind without a word.
 */
export async function paste(session: KitSession): Promise<boolean> {
  const selection = copied;
  if (!selection) return false;
  const epoch = session.loadEpoch.value;
  const destination = () => (session.seeing.value.view === 'ui' ? undefined : session.scope.value);
  const inside = destination();
  const available = new Map<string, boolean>();
  for (const meta of selection.assets.values()) {
    const source = assetSource(meta);
    if (!available.has(source)) {
      available.set(source, !!(await session.assets.read(meta).catch(() => null)));
      if (session.loadEpoch.value !== epoch || destination() !== inside) return false;
    }
  }
  // Resolve names and placement against the current work after the storage reads.
  const doc = session.doc.value;
  const parts = planParts(session, selection);
  if (parts instanceof ModuleLimitError) {
    session.toast('warn', parts.message);
    return false;
  }
  const { clipboard, left, why } = fitting(session, selection, inside, parts);
  const rename = new Map<string, string>();
  const intents: Intent[] = [...parts.imports.values()].flatMap(placed => [
    ...placed.project,
    placed.intent,
  ]);
  const sources = clipboard.sources;
  let codeNames = new Map<string, string>();
  if (sources.code && clipboard.work !== doc.id) {
    if (sources.problem) {
      session.toast('warn', sources.problem);
      return false;
    }
    try {
      const project = codeProject(parts.doc.files, sources.code);
      const work = project.length
        ? applyIntents(parts.doc, project, session.catalog).doc
        : parts.doc;
      const { names, add } = placeCode(work.files, clipboard.layers, sources.code);
      codeNames = names;
      intents.push(...project, { op: 'setProjectFiles', files: add });
    } catch (error) {
      if (!(error instanceof OpError)) throw error;
      session.toast('warn', error.message);
      return false;
    }
  }
  const taken = new Set([
    ...Object.keys(parts.doc.nodes),
    ...Object.keys(doc.ui.elements),
    ...Object.keys(doc.ui.groups),
  ]);
  const fresh = (old: string) => {
    const id = nextNodeId(doc, old.replace(/\d+$/, '') || 'node', taken);
    taken.add(id);
    rename.set(old, id);
    return id;
  };
  const nodes = clipboard.nodes.filter(n => !session.catalog.find(n.type)?.singleton);
  // A control can come before its source in the selection.
  for (const n of nodes) {
    const imported = parts.imports.get(n.id);
    if (imported) rename.set(n.id, imported.node);
    else fresh(n.id);
  }
  const shift = clearOffset(
    doc,
    inside,
    nodes.map(n => n.pos),
    PASTE_STEP,
    1,
  );
  const files = assetsOf(parts.doc.files);
  const placed = new Map<string, string>();
  const takenPaths = new Set(Object.keys(parts.doc.files));
  function pastePath(path: string): string {
    const asset = clipboard.assets.get(path);
    if (!asset || !available.get(assetSource(asset))) return '';
    const existing = files[path];
    if (existing && assetSource(existing) === assetSource(asset)) return path;
    const earlier = placed.get(path);
    if (earlier) return earlier;
    const meta = session.assets.place(
      asset,
      asset.name,
      p => takenPaths.has(p) || (p !== path && clipboard.assets.has(p)),
    );
    intents.push({ op: 'addAsset', asset: meta });
    takenPaths.add(meta.id);
    placed.set(path, meta.id);
    return meta.id;
  }
  // Literal asset paths in a source must still reach the same contents.
  if (clipboard.work !== doc.id)
    for (const path of sources.assets) {
      if (pastePath(path) !== path) {
        session.toast(
          'warn',
          `Cannot paste without the same file at "${path}". Check the code part’s assets.`,
        );
        return false;
      }
    }
  // Pictures and fonts cannot be left blank like a file picker. Never fall
  // through to a different file at the same path when the source is missing.
  for (const path of screenAssets(nodes, clipboard.layers)) {
    if (!pastePath(path)) {
      session.toast('warn', `Cannot paste without "${path}". Restore the file and copy again.`);
      return false;
    }
  }
  const moved = (path: string) => placed.get(path) ?? path;
  function moveStyle(item: UiElement | WidgetStyle) {
    for (const fill of item.style?.fill ?? [])
      if (fill.kind === 'image') fill.asset = moved(fill.asset);
    if ('textStyle' in item && item.textStyle?.font)
      item.textStyle.font = moved(item.textStyle.font);
  }
  const missing: string[] = [];
  const layout = { ...doc, nodes: { ...doc.nodes } };
  const detached: PatchNode[] = [];
  for (const n of nodes) {
    const pos = { x: n.pos.x + shift.x, y: n.pos.y + shift.y };
    const placedUse = parts.imports.get(n.id);
    if (placedUse) {
      const { intent, node } = placedUse;
      intent.pos = pos;
      intent.inside = inside;
      layout.nodes[node] = { ...n, id: node, pos, inside };
      // importPart creates the first use at its defaults.
      if (n.label) intents.push({ op: 'setLabel', node, label: n.label });
      if (n.count) intents.push({ op: 'setCount', node, count: n.count });
      for (const [port, value] of Object.entries(n.values))
        intents.push({ op: 'setValue', node, port, value });
      for (const [port, spread] of Object.entries(n.spread ?? {}))
        intents.push({ op: 'setSpread', node, port, spread });
      for (const port of n.stepped ?? [])
        intents.push({ op: 'setGlide', node, port, glide: false });
      continue;
    }
    const id = rename.get(n.id)!;
    const target = n.part && parts.matches.get(n.part);
    const { iface: _, ...rest } = n;
    if (rest.style && placed.size) {
      rest.style = structuredClone(rest.style);
      moveStyle(rest.style);
      const skin = rest.style.skin;
      const control = CONTROL_OF[n.type];
      if (skin?.params && control)
        for (const p of skinDef(control, skin.name)?.params ?? []) {
          const value = skin.params[p.id];
          if (p.kind === 'asset' && typeof value === 'string') skin.params[p.id] = moved(value);
        }
    }
    // Paste creates a new node. Keep the sound of settings omitted in a saved work.
    const config = session.catalog.config(n);
    for (const [key, path] of assetSettings(session, n)) {
      config[key] = pastePath(path);
      if (!config[key]) missing.push(`${id}’s ${key} ("${path}")`);
    }
    const copy: PatchNode = {
      ...rest,
      config,
      id,
      inside,
      pos,
      ...(target ? { part: target } : {}),
      panel: undefined,
    };
    if (n.binding) {
      const source = rename.get(n.binding.node);
      if (source) {
        copy.binding = { node: source, port: n.binding.port };
        copy.values = {};
      } else {
        delete copy.binding;
        const value = n.values.value;
        if (typeof value === 'number')
          copy.values = { value: clampPortValue(session.catalog.input(copy, 'value')!, value) };
        detached.push(copy);
      }
    } else if (n.xyBindings) {
      const x = rename.get(n.xyBindings.x);
      const y = rename.get(n.xyBindings.y);
      if (x && y) copy.xyBindings = { x, y };
      else {
        delete copy.xyBindings;
        detached.push(copy);
      }
    }
    layout.nodes[id] = copy;
    intents.push({ op: 'addNode', node: copy });
  }
  // Standalone copies need real patch positions, including when several were at (0, 0).
  for (const n of detached) n.pos = freeSpotNear(layout, session.catalog, n, n.pos);
  for (const e of clipboard.edges)
    if (rename.has(e.from.node) && rename.has(e.to.node))
      intents.push({
        op: 'connect',
        from: { node: rename.get(e.from.node)!, port: e.from.port },
        to: { node: rename.get(e.to.node)!, port: e.to.port },
      });
  // Create all controls before resolving bindings, then place them and decorations back to front.
  for (const el of clipboard.layers) {
    if (!('kind' in el)) {
      const node = rename.get(el.id);
      const panel = el.panel;
      if (node && panel)
        intents.push({
          op: 'setPanel',
          node,
          panel: { ...panel, x: panel.x + 20, y: panel.y + 20 },
        });
      continue;
    }
    const copy = structuredClone(el);
    moveStyle(copy);
    if (copy.kind === 'code') copy.part = codeNames.get(copy.part) ?? copy.part;
    if (copy.kind === 'image') copy.asset = moved(copy.asset);
    const id = fresh(el.id);
    const bound =
      'bind' in el && el.bind ? { bind: el.bind.replace(/^[^.@]+/, m => rename.get(m) ?? m) } : {};
    intents.push({
      op: 'addElement',
      element: {
        ...copy,
        ...bound,
        id,
        rect: { ...el.rect, x: el.rect.x + 20, y: el.rect.y + 20 },
      } as never,
    });
  }
  for (const members of clipboard.groups) {
    const ids = members.map(m => rename.get(m)).filter((m): m is string => !!m);
    if (ids.length >= 2) intents.push({ op: 'group', ids });
  }
  if (!intents.length) {
    if (left) session.toast('info', `Nothing to paste here: ${why}.`);
    return false;
  }
  const r = session.commit(intents, { label: 'Paste' });
  if (!r.ok) {
    session.toast('warn', r.error.message);
    return false;
  }
  session.selectEdges([]);
  session.select([...rename.values()]);
  if (left)
    session.toast(
      'info',
      `Pasted all but ${left === 1 ? 'one module' : `${left} modules`}: ${why}.`,
    );
  if (missing.length)
    session.toast(
      'warn',
      `Unavailable files left these settings empty: ${missing.join(', ')}. Choose a replacement in the inspector.`,
    );
  return true;
}

/** What was copied without the modules that cannot go into `inside`, how many those are and why they cannot. */
function fitting(
  session: KitSession,
  copied: Copied,
  inside: string | undefined,
  parts: Exclude<ReturnType<typeof planParts>, ModuleLimitError>,
) {
  const { doc, matches, refused } = parts;
  const why = new Set<string>();
  const nodes = copied.nodes.filter(n => {
    const def = session.catalog.find(n.type);
    if (def?.singleton) return true;
    const part = n.part && matches.get(n.part);
    const reason = n.part && refused.get(n.part);
    if (reason) {
      why.add(reason);
      return false;
    }
    try {
      checkPlacement(doc, session.catalog, n.type, inside, part ?? n.part);
      return true;
    } catch {
      why.add(
        def?.kind === 'partIn' || def?.kind === 'partOut'
          ? 'a part’s inputs and outputs work only inside a part'
          : def?.kind === 'widget'
            ? 'controls stay in the main patch'
            : part && doc.parts[part]
              ? `${doc.parts[part]!.name} cannot go inside itself`
              : 'the part it uses is no longer in this work',
      );
      return false;
    }
  });
  return {
    clipboard: { ...copied, nodes },
    left: copied.nodes.length - nodes.length,
    why: [...why].join('; '),
  };
}

export async function duplicate(
  session: KitSession,
  selection?: Iterable<string>,
): Promise<boolean> {
  return copySelection(session, selection) && paste(session);
}

/** Keep view shortcuts out of text fields and the sidebar's own controls. */
export const typing = (e: KeyboardEvent) =>
  sidebarTools(e) ||
  !!(e.target as HTMLElement | null)?.closest?.('input, textarea, select, [contenteditable]');
