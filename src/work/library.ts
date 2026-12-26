// My parts: parts kept outside any one patch, so every patch can use them (the
// palette shows them next to den's modules). Saving a part again makes a new
// version; a patch keeps the contents of the version it placed, and is offered
// a newer one with what changed shown first (like a Figma library update).
// Two parts are one My part only when they share contents: an entry's id is
// made once and never from the name alone, and an id that turns up with other
// contents (a file or a work from someone else) is another part.
// Pure data: the editor keeps the library in the host's storage
// (src/editor/records.ts); files carry it to other machines.
import {
  NODE_ID_PATTERN,
  PART_ID_PATTERN,
  PORT_ID_PATTERN,
  clone,
  randomId,
  type EdgeId,
  type NodeId,
  type PartDef,
  type PartParam,
  type PartPort,
  type PatchDocument,
  type PatchEdge,
  type PatchNode,
} from './schema.ts';
import { canonicalJson, hashString } from './hash.ts';
import type { Catalog } from './catalog.ts';
import type { Issue } from './issues.ts';
import { checkFace, faceAssetUses } from './face.ts';
import {
  MAX_ASSET_BYTES,
  assetSource,
  assetFile,
  assetsOf,
  checkAsset,
  styleAssets,
  type AssetMeta,
} from './ui.ts';
import { checkCode, collectCode, codePath, faceLayers, type PartCode } from './part-code.ts';
import { assetReads } from './codebox-assets.ts';
import { membersOf, partIdFor, partInterface, readParamRange } from './parts.ts';
import { cutText } from './text.ts';

export const LIBRARY_SCHEMA = 'den-kit/my-parts';
export const LIBRARY_VERSION = 1;
/** Versions kept per part (the newest ones). */
export const KEEP_VERSIONS = 10;
export const MAX_LIBRARY_PARTS = 200;
/** Ids kept per part from other My parts (MyPart.aliases). */
const MAX_ALIASES = 20;

/** A part and everything it needs: its definition, the parts used inside it, and their nodes and cables (ids as they were in the patch). */
export interface PartBundle {
  part: PartDef;
  parts: Record<string, PartDef>;
  nodes: Record<NodeId, PatchNode>;
  edges: Record<EdgeId, PatchEdge>;
  /** The assets it uses (what they are; the bytes stay in the host's storage, and go inside exported files). */
  assets?: Record<string, AssetMeta>;
  code?: PartCode;
}
export interface MyPartVersion {
  version: number;
  savedAt: number;
  bundle: PartBundle;
}
export interface MyPart {
  id: string;
  name: string;
  doc?: string;
  /** The id it has where it came from, when a file brought it and that id was another part's here. */
  origin?: string;
  /** The ids it has in other My parts whose versions a file added to it here: works placed from those name them. */
  aliases?: string[];
  versions: MyPartVersion[];
}
export interface Library {
  parts: Record<string, MyPart>;
}

export const emptyLibrary = (): Library => ({ parts: {} });
export const latest = (part: MyPart): MyPartVersion => part.versions[part.versions.length - 1]!;
export const versionOf = (part: MyPart, version: number) =>
  part.versions.find(v => v.version === version);

/** A fresh id for a new My part: its name as an id, then letters made once, so the same name saved by someone else (or again after this one is removed) is another part. */
export function entryIdFor(library: Library, name: string): string {
  const base = partIdFor({ parts: {} }, name);
  for (;;) {
    const id = randomId(base).replace('-', '').slice(0, 32);
    if (!Object.hasOwn(library.parts, id)) return id;
  }
}

/**
 * The My part a part of a patch came from and its version there, or undefined when `from` names
 * none here. An entry with that id (or brought in from a file under that id) is the one only when
 * its contents fit: the version the part records is what the part was then (`from.hash`) or is now
 * (`hash`), or another version is, as a file merged here may bring versions under other numbers
 * (mergeLibrary). What cannot be checked is taken as fitting, in the entry with that id or else in
 * the one entry brought in under it where it fits: a record without a hash, of a version the entry
 * has, and a version older than every one the entry keeps.
 */
export function sourceEntry(
  library: Library,
  from: PartDef['from'],
  hash: string,
): { entry: MyPart; version: number } | undefined {
  if (!from) return undefined;
  const own = Object.hasOwn(library.parts, from.id) ? library.parts[from.id]! : undefined;
  const placed = own && versionOf(own, from.version);
  if (placed && from.hash === undefined) return { entry: own!, version: from.version };
  // Every entry it may have come from: the one with its id, then those brought in under that id.
  const entries = [
    ...(own ? [own] : []),
    ...Object.values(library.parts).filter(
      e => e !== own && (e.origin === from.id || !!e.aliases?.includes(from.id)),
    ),
  ];
  // What the part was when placed decides before what it is now, in every entry: the recorded
  // version first, then the version that holds those contents.
  for (const contents of [from.hash, hash]) {
    if (contents === undefined) continue;
    for (const entry of entries) {
      const recorded = versionOf(entry, from.version);
      if (recorded && bundleHash(recorded.bundle) === contents)
        return { entry, version: from.version };
      const renumbered = entry.versions.find(v => bundleHash(v.bundle) === contents);
      if (renumbered) return { entry, version: renumbered.version };
    }
  }
  const unchecked = entries.filter(e =>
    versionOf(e, from.version) ? from.hash === undefined : from.version < e.versions[0]!.version,
  );
  const entry =
    own && unchecked[0] === own ? own : unchecked.length === 1 ? unchecked[0] : undefined;
  return entry && { entry, version: from.version };
}

const byId = <T extends { id: string }>(a: T, b: T) => a.id.localeCompare(b.id);
const isObject = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === 'object' && !Array.isArray(v);

/** The part `defId` of `doc` with all it needs (the parts used inside it too). */
export function extractBundle(doc: PatchDocument, defId: string, saving = false): PartBundle {
  const root = doc.parts[defId];
  if (!root) throw new Error(`No part "${defId}".`);
  const parts: Record<string, PartDef> = {};
  const nodes: Record<NodeId, PatchNode> = {};
  const stack = [defId],
    seen = new Set<string>();
  while (stack.length) {
    const id = stack.pop()!;
    if (seen.has(id) || !doc.parts[id]) continue;
    seen.add(id);
    if (id !== defId) {
      const def = clone(doc.parts[id]!);
      delete def.from;
      parts[id] = def;
    }
    for (const n of membersOf(doc, id)) {
      const copy = clone(n);
      delete copy.iface;
      nodes[n.id] = copy;
      if (n.type === 'kit.part' && n.part) stack.push(n.part);
    }
  }
  const edges: Record<EdgeId, PatchEdge> = {};
  for (const e of Object.values(doc.edges).sort(byId))
    if (nodes[e.from.node] && nodes[e.to.node]) edges[e.id] = clone(e);
  const part = clone(root);
  delete part.from;
  // The assets it uses: its faces' pictures and fonts, what its sound reads (a sampler's sound, a
  // codebox's assets) and what its controls' styles show.
  const files = assetsOf(doc.files);
  const { code, assets: used, problem } = collectCode(doc.files, faceLayers({ part, parts }));
  if (saving && problem) throw new Error(problem);
  for (const def of [part, ...Object.values(parts)])
    if (def.face) for (const id of faceAssetUses(def.face).keys()) used.add(id);
  for (const n of Object.values(nodes)) {
    for (const value of Object.values(n.config)) if (typeof value === 'string') used.add(value);
    if (n.code) for (const id of assetReads(n.code)) used.add(id);
    for (const id of styleAssets(n.style)) used.add(id);
  }
  const assets: Record<string, AssetMeta> = {};
  for (const id of [...used].sort()) if (files[id]) assets[id] = clone(files[id]!);
  return {
    part,
    parts,
    nodes,
    edges,
    ...(code ? { code } : {}),
    ...(Object.keys(assets).length ? { assets } : {}),
  };
}

/**
 * What a part is, whatever its ids and wherever its boxes sit: two bundles with
 * the same hash sound and behave the same. Ids are renamed in a fixed order
 * (definitions by name, nodes by place and type) so a part placed in another
 * patch (where its ids may change) still matches the version it came from.
 */
export function bundleHash(bundle: PartBundle): string {
  const defs = [
    bundle.part,
    ...Object.values(bundle.parts).sort(
      (a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id),
    ),
  ];
  const partName = new Map(defs.map((d, i) => [d.id, `p${i}`]));
  const nodeName = new Map<string, string>();
  for (const def of defs) {
    const inside = Object.values(bundle.nodes)
      .filter(n => n.inside === def.id)
      .sort(
        (a, b) =>
          a.type.localeCompare(b.type) ||
          a.pos.x - b.pos.x ||
          a.pos.y - b.pos.y ||
          a.id.localeCompare(b.id),
      );
    inside.forEach((n, i) => nodeName.set(n.id, `${partName.get(def.id)}n${i}`));
  }
  const pn = (id: string | undefined) =>
    id === undefined ? undefined : (partName.get(id) ?? `?${id}`);
  const nn = (id: string) => nodeName.get(id) ?? `?${id}`;
  const portRefs = (list: Array<PartPort | PartParam>) =>
    list.map(p => ({ ...p, node: nn(p.node) }));
  // A work may rename an entry. Compare its references and source under a stable name.
  const entries = new Map<string, string>();
  const files = { ...bundle.code?.files };
  const face = (def: PartDef) => {
    if (!bundle.code || !def.face) return def.face ?? null;
    const elements = def.face.elements.map(el => {
      if (el.kind !== 'code') return el;
      const path = codePath(bundle.code!.files, el.part);
      if (!entries.has(path)) {
        const name = 'entry' + entries.size;
        entries.set(path, name);
        files[name + (path.endsWith('x') ? '.tsx' : '.ts')] = files[path];
        delete files[path];
      }
      return { ...el, part: entries.get(path) };
    });
    return { ...def.face, elements };
  };
  const shape = {
    defs: defs.map(d => ({
      id: pn(d.id),
      name: d.name,
      doc: d.doc ?? null,
      inputs: portRefs(d.inputs),
      outputs: portRefs(d.outputs),
      params: portRefs(d.params),
      face: face(d),
    })),
    ...(bundle.code ? { code: { files, dependencies: bundle.code.dependencies } } : {}),
    nodes: Object.values(bundle.nodes)
      .map(n => {
        const { pos: _p, id, inside, part, ...rest } = n;
        return { ...rest, id: nn(id), inside: pn(inside), part: pn(part) };
      })
      .sort((a, b) => a.id.localeCompare(b.id)),
    edges: Object.values(bundle.edges)
      .map(e => `${nn(e.from.node)}.${e.from.port}>${nn(e.to.node)}.${e.to.port}`)
      .sort(),
    // Its assets by path (a placed part keeps them) and what they hold: other contents at a path are another part.
    assets: Object.values(bundle.assets ?? {})
      .map(a => `${a.id}=${assetSource(a)}`)
      .sort(),
  };
  return hashString(canonicalJson(shape));
}

/**
 * The part of `doc` that is `entry`'s newest version, unchanged: placing `entry` again adds a use of it. The part
 * may name `entry` by an id it was brought in under, and its version by that copy's number (sourceEntry).
 */
export function placedUnchanged(
  doc: PatchDocument,
  entry: MyPart,
  library: Library,
): PartDef | undefined {
  const last = latest(entry);
  const hash = bundleHash(last.bundle);
  const ids = new Set([
    entry.id,
    ...(entry.origin ? [entry.origin] : []),
    ...(entry.aliases ?? []),
  ]);
  return Object.values(doc.parts).find(p => {
    if (!p.from || !ids.has(p.from.id) || bundleHash(extractBundle(doc, p.id)) !== hash)
      return false;
    const source = sourceEntry(library, p.from, hash);
    return source?.entry.id === entry.id && source.version === last.version;
  });
}

export interface SaveResult {
  library: Library;
  entry: MyPart;
  version: number;
  /** What the patch's definition records: where it came from, and what it was then. */
  from: { id: string; version: number; hash: string };
  /** Nothing changed since the version it came from: no new version was made. */
  unchanged: boolean;
}

/**
 * Save part `defId` of `doc`: a new version of the My part it came from (when
 * it came from one that is still there, sourceEntry), or a new My part. A part
 * that is the newest version of a My part, under the same name, is that My part
 * unchanged, even when it no longer records it (an undo can take that away).
 */
export function saveToLibrary(
  library: Library,
  doc: PatchDocument,
  defId: string,
  now = Date.now(),
): SaveResult {
  const def = doc.parts[defId];
  if (!def) throw new Error(`No part "${defId}".`);
  const bundle = extractBundle(doc, defId, true);
  const hash = bundleHash(bundle);
  let source = sourceEntry(library, def.from, hash);
  if (!source) {
    const same = Object.values(library.parts).find(
      p => p.name === def.name && bundleHash(latest(p).bundle) === hash,
    );
    if (same) source = { entry: same, version: latest(same).version };
  }
  if (source) {
    const existing = source.entry;
    const last = latest(existing);
    if (
      last.version === source.version &&
      bundleHash(last.bundle) === hash &&
      existing.name === def.name &&
      (existing.doc ?? '') === (def.doc ?? '')
    ) {
      return {
        library,
        entry: existing,
        version: last.version,
        from: { id: existing.id, version: last.version, hash },
        unchanged: true,
      };
    }
    const version = last.version + 1;
    const entry: MyPart = {
      ...existing,
      name: def.name,
      ...(def.doc ? { doc: def.doc } : {}),
      versions: [...existing.versions, { version, savedAt: now, bundle }].slice(-KEEP_VERSIONS),
    };
    if (!def.doc) delete entry.doc;
    return {
      library: { parts: { ...library.parts, [entry.id]: entry } },
      entry,
      version,
      from: { id: entry.id, version, hash },
      unchanged: false,
    };
  }
  if (Object.keys(library.parts).length >= MAX_LIBRARY_PARTS)
    throw new Error(`My parts holds at most ${MAX_LIBRARY_PARTS} parts; remove some first.`);
  const id = entryIdFor(library, def.name);
  const entry: MyPart = {
    id,
    name: def.name,
    ...(def.doc ? { doc: def.doc } : {}),
    versions: [{ version: 1, savedAt: now, bundle }],
  };
  return {
    library: { parts: { ...library.parts, [id]: entry } },
    entry,
    version: 1,
    from: { id, version: 1, hash },
    unchanged: false,
  };
}

export function removeFromLibrary(library: Library, id: string): Library {
  if (!library.parts[id]) return library;
  const parts = { ...library.parts };
  delete parts[id];
  return { parts };
}

/** What a newer version changes on the outside of a part (and whether its inside changed at all). */
export interface BundleDiff {
  params: { added: string[]; removed: string[] };
  inputs: { added: string[]; removed: string[] };
  outputs: { added: string[]; removed: string[] };
  inside: boolean;
}
export function diffBundles(from: PartBundle, to: PartBundle): BundleDiff {
  const ids = (list: Array<{ id: string; label?: string }>) =>
    new Map(list.map(p => [p.id, p.label ?? p.id]));
  const side = (
    a: Array<{ id: string; label?: string }>,
    b: Array<{ id: string; label?: string }>,
  ) => {
    const x = ids(a),
      y = ids(b);
    return {
      added: [...y].filter(([id]) => !x.has(id)).map(([, l]) => l),
      removed: [...x].filter(([id]) => !y.has(id)).map(([, l]) => l),
    };
  };
  return {
    params: side(from.part.params, to.part.params),
    inputs: side(from.part.inputs, to.part.inputs),
    outputs: side(from.part.outputs, to.part.outputs),
    inside: bundleHash(from) !== bundleHash(to),
  };
}
/** "adds Rate; removes Tone" — for people. */
export function describeDiff(diff: BundleDiff): string {
  const bits: string[] = [];
  const list = (names: string[]) => names.map(n => `“${n}”`).join(', ');
  if (diff.params.added.length)
    bits.push(`adds the knob${diff.params.added.length > 1 ? 's' : ''} ${list(diff.params.added)}`);
  if (diff.params.removed.length)
    bits.push(
      `removes the knob${diff.params.removed.length > 1 ? 's' : ''} ${list(diff.params.removed)} (its values go)`,
    );
  if (diff.inputs.added.length)
    bits.push(
      `adds the input${diff.inputs.added.length > 1 ? 's' : ''} ${list(diff.inputs.added)}`,
    );
  if (diff.inputs.removed.length)
    bits.push(
      `removes the input${diff.inputs.removed.length > 1 ? 's' : ''} ${list(diff.inputs.removed)} (their cables go)`,
    );
  if (diff.outputs.added.length)
    bits.push(
      `adds the output${diff.outputs.added.length > 1 ? 's' : ''} ${list(diff.outputs.added)}`,
    );
  if (diff.outputs.removed.length)
    bits.push(
      `removes the output${diff.outputs.removed.length > 1 ? 's' : ''} ${list(diff.outputs.removed)} (their cables go)`,
    );
  if (!bits.length)
    bits.push(
      diff.inside ? 'changes what is inside; the knobs and connections stay' : 'changes nothing',
    );
  return bits.join('; ');
}

// ---- checking a bundle (from storage, a file or the AI) ----------------------------------------

/** Check a bundle: a reason when it cannot be placed, else the bundle as kept. */
export function checkBundle(raw: unknown, catalog: Catalog): PartBundle | string {
  if (!isObject(raw) || !isObject(raw.part))
    return 'a part from My parts is {part, parts, nodes, edges}';
  const readDef = (v: unknown, key?: string): PartDef | string => {
    if (
      !isObject(v) ||
      typeof v.id !== 'string' ||
      !PART_ID_PATTERN.test(v.id) ||
      (key !== undefined && key !== v.id)
    )
      return `a part definition has a bad id (${isObject(v) ? String(v.id) : 'not an object'})`;
    const ports = (list: unknown): PartPort[] | null =>
      Array.isArray(list) &&
      list.every(
        p =>
          isObject(p) &&
          typeof p.id === 'string' &&
          PORT_ID_PATTERN.test(p.id) &&
          typeof p.node === 'string',
      )
        ? list.map(p => ({ id: (p as PartPort).id, node: (p as PartPort).node }))
        : null;
    const params =
      Array.isArray(v.params) &&
      v.params.every(
        p =>
          isObject(p) &&
          typeof p.id === 'string' &&
          PORT_ID_PATTERN.test(p.id) &&
          typeof p.node === 'string' &&
          typeof p.port === 'string',
      )
        ? (v.params as PartParam[]).map(p => {
            const range = readParamRange(p.range);
            return {
              id: p.id,
              node: p.node,
              port: p.port,
              ...(typeof p.label === 'string' && p.label ? { label: cutText(p.label, 40) } : {}),
              ...(range ? { range } : {}),
            };
          })
        : null;
    const inputs = ports(v.inputs),
      outputs = ports(v.outputs);
    if (!inputs || !outputs || !params)
      return `part ${v.id}: its inputs, outputs or parameters cannot be read`;
    const def: PartDef = {
      id: v.id,
      name: typeof v.name === 'string' && v.name.trim() ? cutText(v.name.trim(), 60) : v.id,
      inputs,
      outputs,
      params,
    };
    if (typeof v.doc === 'string' && v.doc.trim()) def.doc = cutText(v.doc.trim(), 600);
    return def;
  };
  const faces = new Map<string, unknown>();
  const root = readDef(raw.part);
  if (typeof root === 'string') return root;
  if ((raw.part as Record<string, unknown>).face !== undefined)
    faces.set(root.id, (raw.part as Record<string, unknown>).face);
  const parts: Record<string, PartDef> = {};
  if (raw.parts !== undefined && !isObject(raw.parts)) return 'parts must be an object';
  for (const [key, v] of Object.entries(raw.parts ?? {})) {
    const def = readDef(v, key);
    if (typeof def === 'string') return def;
    if (def.id === root.id) return `part ${def.id} is used inside itself`;
    if (isObject(v) && v.face !== undefined) faces.set(key, v.face);
    parts[key] = def;
  }
  const defs = new Map<string, PartDef>([[root.id, root], ...Object.entries(parts)]);
  if (!isObject(raw.nodes)) return 'nodes must be an object';
  const nodes: Record<NodeId, PatchNode> = {};
  for (const [key, v] of Object.entries(raw.nodes)) {
    if (!isObject(v) || typeof v.type !== 'string' || v.id !== key || !NODE_ID_PATTERN.test(key))
      return `node "${key}" cannot be read`;
    const def = catalog.find(v.type);
    if (!def) return `node ${key} is a "${v.type}", which this den-kit does not know`;
    if (def.kind === 'widget' || def.singleton)
      return `node ${key} (${def.title}) cannot be inside a part`;
    if (typeof v.inside !== 'string' || !defs.has(v.inside))
      return `node ${key} is not inside one of the bundle's parts`;
    if (def.kind === 'part' && (typeof v.part !== 'string' || !parts[v.part]))
      return `node ${key} uses a part the bundle does not carry`;
    if (
      !isObject(v.pos) ||
      typeof v.pos.x !== 'number' ||
      typeof v.pos.y !== 'number' ||
      !isObject(v.config) ||
      !isObject(v.values)
    )
      return `node ${key} cannot be read`;
    const node = clone(v) as unknown as PatchNode;
    delete node.iface;
    nodes[key] = node;
  }
  // No part inside itself, at any depth.
  const uses = (id: string) =>
    Object.values(nodes)
      .filter(n => n.inside === id && n.type === 'kit.part')
      .map(n => n.part!);
  for (const id of defs.keys()) {
    const seen = new Set<string>(),
      stack = uses(id);
    while (stack.length) {
      const p = stack.pop()!;
      if (p === id) return `part ${id} is used inside itself`;
      if (seen.has(p)) continue;
      seen.add(p);
      stack.push(...uses(p));
    }
  }
  for (const def of defs.values()) {
    for (const p of def.inputs)
      if (nodes[p.node]?.type !== 'kit.partIn' || nodes[p.node]!.inside !== def.id)
        return `part ${def.id}: input ${p.id} is not one of its Part input nodes`;
    for (const p of def.outputs)
      if (nodes[p.node]?.type !== 'kit.partOut' || nodes[p.node]!.inside !== def.id)
        return `part ${def.id}: output ${p.id} is not one of its Part output nodes`;
    for (const p of def.params)
      if (!nodes[p.node] || nodes[p.node]!.inside !== def.id)
        return `part ${def.id}: parameter ${p.id} points at a node that is not inside it`;
  }
  if (raw.edges !== undefined && !isObject(raw.edges)) return 'edges must be an object';
  const edges: Record<EdgeId, PatchEdge> = {};
  for (const [key, v] of Object.entries(raw.edges ?? {})) {
    if (
      !isObject(v) ||
      !isObject(v.from) ||
      !isObject(v.to) ||
      typeof v.from.node !== 'string' ||
      typeof v.to.node !== 'string' ||
      typeof v.from.port !== 'string' ||
      typeof v.to.port !== 'string'
    )
      return `cable ${key} cannot be read`;
    const a = nodes[v.from.node],
      b = nodes[v.to.node];
    if (!a || !b) return `cable ${key} joins a node the bundle does not carry`;
    if (a.inside !== b.inside) return `cable ${key} crosses the edge of a part`;
    edges[key] = {
      id: key,
      from: { node: v.from.node, port: v.from.port },
      to: { node: v.to.node, port: v.to.port },
    };
  }
  // Faces are checked against each part's parameters (pictures they use may be missing here: kept, said when the face is put on the plugin).
  const here = { nodes, edges, parts: { ...parts, [root.id]: root } } as unknown as PatchDocument;
  for (const [id, face] of faces) {
    const def = id === root.id ? root : parts[id]!;
    try {
      def.face = checkFace(face, def, partInterface(here, catalog, def).inputs, {
        assets: {},
        lenient: true,
      });
    } catch (error) {
      return `part ${id}: its face cannot be read (${error instanceof Error ? error.message : String(error)})`;
    }
  }
  // What its assets are (one that cannot be read stays behind, and shows as missing where it is used).
  const assets: Record<string, AssetMeta> = {};
  if (isObject(raw.assets))
    for (const [key, v] of Object.entries(raw.assets)) {
      try {
        const a = checkAsset(
          isObject(v) ? Object.fromEntries(Object.entries(v).filter(([k]) => k !== 'data')) : v,
        );
        if (a.id === key) assets[key] = a;
      } catch {
        /* left behind */
      }
    }
  const bundle: PartBundle = {
    part: root,
    parts,
    nodes,
    edges,
    ...(Object.keys(assets).length ? { assets } : {}),
  };
  if (raw.code !== undefined) {
    const code = checkCode(
      raw.code,
      faceLayers(bundle),
      Object.fromEntries(Object.values(assets).map(a => [a.id, assetFile(a)])),
    );
    if (typeof code === 'string') return code;
    bundle.code = code;
  }
  return bundle;
}

// ---- files and storage -------------------------------------------------------------------

/** My parts as JSON. With `assetData` (data: URLs by what they hold, assetSource) the parts' assets travel inside (a file for another machine). */
export function serializeLibrary(
  library: Library,
  ids?: readonly string[],
  options: { assetData?: Readonly<Record<string, string>> } = {},
): string {
  let parts = ids
    ? Object.fromEntries(ids.filter(id => library.parts[id]).map(id => [id, library.parts[id]!]))
    : library.parts;
  const data = options.assetData;
  if (data)
    parts = Object.fromEntries(
      Object.entries(parts).map(([id, entry]) => [
        id,
        {
          ...entry,
          versions: entry.versions.map(v =>
            v.bundle.assets
              ? {
                  ...v,
                  bundle: {
                    ...v.bundle,
                    assets: Object.fromEntries(
                      Object.entries(v.bundle.assets).map(([a, meta]) => [
                        a,
                        data[assetSource(meta)] ? { ...meta, data: data[assetSource(meta)] } : meta,
                      ]),
                    ),
                  },
                }
              : v,
          ),
        },
      ]),
    );
  return (
    JSON.stringify({ schema: LIBRARY_SCHEMA, version: LIBRARY_VERSION, parts }, null, 2) + '\n'
  );
}
/**
 * The assets the parts in `library` use, one per contents (to put inside an exported file): parts from
 * different works may hold other contents at the same path.
 */
export function libraryAssets(library: Library, ids?: readonly string[]): AssetMeta[] {
  const out = new Map<string, AssetMeta>();
  for (const entry of Object.values(library.parts))
    if (!ids || ids.includes(entry.id))
      for (const v of entry.versions)
        for (const a of Object.values(v.bundle.assets ?? {})) out.set(assetSource(a), a);
  return [...out.values()];
}
const DATA_URL = /^data:([a-z0-9.+/-]+);base64,([A-Za-z0-9+/=]+)$/;

/** Read My parts (from storage or a file): what can be read is kept, the rest reported. */
export function parseLibrary(
  input: string | unknown,
  catalog: Catalog,
):
  | { ok: true; library: Library; report: Issue[]; assetData: Record<string, string> }
  | { ok: false; error: string } {
  let data: unknown = input;
  if (typeof input === 'string') {
    try {
      data = JSON.parse(input);
    } catch (error) {
      return {
        ok: false,
        error: `Not valid JSON: ${error instanceof Error ? error.message : String(error)}`,
      };
    }
  }
  if (!isObject(data) || data.schema !== LIBRARY_SCHEMA)
    return { ok: false, error: 'Not a den-kit My parts file.' };
  if (
    !Number.isInteger(data.version) ||
    (data.version as number) > LIBRARY_VERSION ||
    (data.version as number) < 1
  )
    return {
      ok: false,
      error: `This My parts file is version ${String(data.version)}; this den-kit reads version ${LIBRARY_VERSION}.`,
    };
  const report: Issue[] = [];
  const library = emptyLibrary();
  const assetData: Record<string, string> = {},
    unreadable = new Set<string>();
  for (const [key, raw] of Object.entries(isObject(data.parts) ? data.parts : {})) {
    if (!isObject(raw) || !PART_ID_PATTERN.test(key) || !Array.isArray(raw.versions)) {
      report.push({
        severity: 'warning',
        code: 'dropped-my-part',
        message: `Dropped My part "${key}": it cannot be read.`,
      });
      continue;
    }
    const versions: MyPartVersion[] = [];
    for (const v of raw.versions) {
      if (
        !isObject(v) ||
        !Number.isInteger(v.version) ||
        (v.version as number) < 1 ||
        versions.some(x => x.version === v.version)
      ) {
        report.push({
          severity: 'warning',
          code: 'dropped-version',
          message: `My part "${key}": dropped a version that cannot be read.`,
        });
        continue;
      }
      const bundle = checkBundle(v.bundle, catalog);
      if (typeof bundle === 'string') {
        report.push({
          severity: 'warning',
          code: 'dropped-version',
          message: `My part "${key}" v${v.version}: ${bundle}.`,
        });
        continue;
      }
      // Bytes a file carried for the parts' assets (checked like a patch file's).
      for (const asset of Object.values(bundle.assets ?? {})) {
        const carried =
          isObject(v.bundle) && isObject(v.bundle.assets) && isObject(v.bundle.assets[asset.id])
            ? (v.bundle.assets[asset.id] as Record<string, unknown>).data
            : undefined;
        const contents = assetSource(asset);
        if (carried === undefined || assetData[contents] || unreadable.has(contents)) continue;
        const bytes = typeof carried === 'string' ? DATA_URL.exec(carried) : null;
        if (bytes && bytes[1] === asset.mime && bytes[2]!.length * 0.75 <= MAX_ASSET_BYTES * 1.01)
          assetData[contents] = carried as string;
        else {
          unreadable.add(contents);
          report.push({
            severity: 'warning',
            code: 'dropped-asset-data',
            message: `My part "${key}": the data of "${asset.name}" was unreadable; it shows as missing until added again.`,
          });
        }
      }
      versions.push({
        version: v.version as number,
        savedAt: typeof v.savedAt === 'number' && Number.isFinite(v.savedAt) ? v.savedAt : 0,
        bundle,
      });
    }
    if (!versions.length) {
      report.push({
        severity: 'warning',
        code: 'dropped-my-part',
        message: `Dropped My part "${key}": none of its versions can be used.`,
      });
      continue;
    }
    versions.sort((a, b) => a.version - b.version);
    const name =
      typeof raw.name === 'string' && raw.name.trim()
        ? cutText(raw.name.trim(), 60)
        : versions.at(-1)!.bundle.part.name;
    library.parts[key] = {
      id: key,
      name,
      ...(typeof raw.origin === 'string' && PART_ID_PATTERN.test(raw.origin)
        ? { origin: raw.origin }
        : {}),
      ...aliasesOf(raw.aliases, key),
      ...(typeof raw.doc === 'string' && raw.doc.trim()
        ? { doc: cutText(raw.doc.trim(), 600) }
        : {}),
      versions: versions.slice(-KEEP_VERSIONS),
    };
  }
  return { ok: true, library, report, assetData };
}

/** An entry's aliases as a file writes them: part ids, each once, never its own. */
function aliasesOf(raw: unknown, id: string): { aliases?: string[] } {
  if (!Array.isArray(raw)) return {};
  const aliases = [
    ...new Set(
      raw.filter((a): a is string => typeof a === 'string' && PART_ID_PATTERN.test(a) && a !== id),
    ),
  ].slice(-MAX_ALIASES);
  return aliases.length ? { aliases } : {};
}

/**
 * Add what a file brought. An entry is the same My part as one here when they share a version's
 * contents and one leads to the other: the same id, or one came from a file under the other's id
 * (its origin, or an alias), or both came from the same id. Its other versions go after the ones
 * here (the same content is not added twice), and the ids it goes by (its id, origin and aliases),
 * when they are others, become aliases of the one here. Any other entry is a new part; one whose
 * id is another part's here gets a fresh id and keeps the file's as its origin (and the origin the
 * file gave it as an alias).
 */
export function mergeLibrary(
  library: Library,
  incoming: Library,
): { library: Library; added: string[]; updated: string[] } {
  const parts = { ...library.parts };
  const added: string[] = [],
    updated: string[] = [];
  for (const entry of Object.values(incoming.parts)) {
    const theirs = new Set(entry.versions.map(v => bundleHash(v.bundle)));
    const shares = (e: MyPart) => e.versions.some(v => theirs.has(bundleHash(v.bundle)));
    const taken = Object.hasOwn(parts, entry.id) ? parts[entry.id]! : undefined;
    const ids = [entry.id, ...(entry.origin ? [entry.origin] : []), ...(entry.aliases ?? [])];
    const here =
      ids
        .map(id => (Object.hasOwn(parts, id) ? parts[id]! : undefined))
        .find(e => e && shares(e)) ??
      Object.values(parts).find(
        e => [e.origin, ...(e.aliases ?? [])].some(id => id && ids.includes(id)) && shares(e),
      );
    if (!here) {
      if (Object.keys(parts).length >= MAX_LIBRARY_PARTS) break;
      const id = taken ? entryIdFor({ parts }, entry.name) : entry.id;
      // Under a fresh id it keeps the file's id as its origin, and the origin the file gave it as an alias.
      const remapped = taken
        ? {
            origin: entry.id,
            ...aliasesOf(
              [...(entry.aliases ?? []), entry.origin].filter(a => a !== entry.id),
              id,
            ),
          }
        : {};
      parts[id] = { ...clone(entry), id, ...remapped };
      added.push(id);
      continue;
    }
    const known = new Set(here.versions.map(v => bundleHash(v.bundle)));
    let next = latest(here).version;
    const fresh = entry.versions
      .filter(v => !known.has(bundleHash(v.bundle)))
      .map(v => ({ ...clone(v), version: ++next }));
    // Works placed from it under the file's id stay linked to it (sourceEntry).
    const before = here.aliases ?? [];
    const aliases = [...new Set([...before, ...ids])]
      .filter(id => id !== here.id && id !== here.origin)
      .slice(-MAX_ALIASES);
    const named = aliases.length ? { aliases } : {};
    if (!fresh.length) {
      if (aliases.some(id => !before.includes(id))) parts[here.id] = { ...here, ...named };
      continue;
    }
    parts[here.id] = {
      ...here,
      name: entry.name,
      ...(entry.doc ? { doc: entry.doc } : {}),
      ...named,
      versions: [...here.versions, ...fresh].slice(-KEEP_VERSIONS),
    };
    updated.push(here.id);
  }
  return { library: { parts }, added, updated };
}
