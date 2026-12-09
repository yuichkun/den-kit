// Undo and redo checked with random sequences of operations: people's edits, drags,
// code parts moving a control and AI requests (one undo step each, also while a drag
// goes on), mixed with undo and redo. After every step the work must be exactly what it was after that step
// (or before it, for undo), the history must hold one step per edit, redo must be
// gone after a new edit, and the sound den-kit runs must match the work: a change
// the history calls value-only must not change the compiled program. A failure
// prints its seed and the smallest sequence that still fails. Locally, RANDOM_UNDO_RUNS,
// RANDOM_UNDO_FIRST and RANDOM_UNDO_LENGTH run more or longer sequences, RANDOM_UNDO_SEED
// one, and RANDOM_UNDO_HUNT=<file> collects every kind of failure instead of stopping.
import { appendFileSync } from 'node:fs';
import { describe, expect, it } from 'vite-plus/test';
import { catalog } from '../../../src/sound/blocks/index.ts';
import { currentAssets, currentValues, generate } from '../../../src/sound/codegen.ts';
import { History, commit, type Author, type CommitOptions } from '../../../src/work/history.ts';
import { applyIntents, isStructural, type Intent, type ResolvedOp } from '../../../src/work/ops.ts';
import { keysOf, overlaps } from '../../../src/work/changes.ts';
import { emptyDocument, type PatchDocument, type PatchNode } from '../../../src/work/schema.ts';
import { STARTERS, starter } from '../../../src/work/starters.ts';
import { stackable, spreadable } from '../../../src/work/stacks.ts';
import { stackOrder } from '../../../src/work/ui.ts';
import { validate } from '../../../src/work/validate.ts';
import { CODEBOX_TEMPLATE } from '../../../src/work/codebox-template.ts';
import { extractBundle } from '../../../src/work/library.ts';

// ---- random numbers ------------------------------------------------------------------------

/** mulberry32: small, fast and the same everywhere. */
function prng(seed: number) {
  let a = seed >>> 0;
  const next = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const int = (n: number) => Math.floor(next() * n);
  return {
    next,
    int,
    chance: (p: number) => next() < p,
    pick<T>(list: readonly T[]): T | undefined {
      return list.length ? list[int(list.length)] : undefined;
    },
    some<T>(list: readonly T[], max: number): T[] {
      const copy = [...list];
      const out: T[] = [];
      for (let k = 1 + int(Math.max(1, max)); k > 0 && copy.length; k--)
        out.push(copy.splice(int(copy.length), 1)[0]!);
      return out;
    },
  };
}
type Rng = ReturnType<typeof prng>;

// ---- sequences -----------------------------------------------------------------------------

type Who = 'person' | 'ai' | 'part';
interface Commit {
  intents: Intent[];
  who: Who;
  group?: string;
  gesture?: string;
}
/** `mixed`: a drag and an AI request at the same time, their calls taking turns (see replay). */
type Action =
  | { kind: 'edit'; commits: Commit[]; mixed?: boolean }
  | { kind: 'undo' }
  | { kind: 'redo' };
interface Sequence {
  start: string;
  actions: Action[];
}

const AUTHORS: Record<Who, Author> = {
  person: { kind: 'human' },
  ai: { kind: 'ai-llm', take: 'rq', trace: 'rq' },
  part: { kind: 'part', element: 'code1' },
};

function startDoc(start: string): PatchDocument {
  if ((STARTERS as readonly string[]).includes(start))
    return starter(start as (typeof STARTERS)[number], catalog);
  return emptyDocument('Random', 'random');
}

const MODULES = [
  'den.oscillator',
  'den.filter',
  'den.envelope',
  'den.lfo',
  'den.drive',
  'den.samplePlayer',
  'kit.gain',
  'kit.mul',
  'kit.add',
  'kit.value',
  'kit.mix',
  'kit.pan',
  'kit.history',
  'kit.codebox',
  'kit.comment',
];
const CONTROLS = new Set(['ui.knob', 'ui.slider', 'ui.toggle', 'ui.button', 'ui.xy']);
const WIDGETS = ['ui.knob', 'ui.slider', 'ui.toggle', 'ui.button', 'ui.xy', 'ui.scope', 'ui.meter'];
const COLORS = ['#ff3366', '#22aa88', 'accent', 'fg', '#123456', 'rgb(10, 20, 30)'];
const CODE_GAIN = CODEBOX_TEMPLATE.replace('mul(0.1)', 'mul(0.3)');
const hex = (r: Rng) => Array.from({ length: 64 }, () => '0123456789abcdef'[r.int(16)]).join('');

const nodesIn = (doc: PatchDocument, inside: string | undefined) =>
  Object.values(doc.nodes).filter(n => n.inside === inside);
const kindOf = (n: PatchNode) => catalog.find(n.type)?.kind;
const widgetsOnPlugin = (doc: PatchDocument) =>
  Object.values(doc.nodes).filter(n => n.panel && kindOf(n) === 'widget');
const knobs = (n: PatchNode) => catalog.inputs(n).filter(p => p.role !== 'audio');
const assets = (doc: PatchDocument, kind: 'image' | 'audio') =>
  Object.entries(doc.files)
    .filter(([path, f]) => path.startsWith('assets/') && 'type' in f && f.type.startsWith(kind))
    .map(([path]) => path);
const rect = (r: Rng) => ({ x: r.int(500), y: r.int(260), w: 20 + r.int(120), h: 20 + r.int(80) });

/** A value for a knob: mostly in range, sometimes past it with clamp. */
function knobValue(r: Rng, port: ReturnType<typeof knobs>[number]) {
  if (port.type === 'gate') return { value: r.chance(0.5) };
  const min = port.min ?? 0,
    max = port.max ?? 1;
  if (r.chance(0.1)) return { value: max + 1 + r.int(100), clamp: true };
  return { value: Math.round((min + r.next() * (max - min)) * 1000) / 1000 };
}

/** The intents of the editor's duplicate (src/editor/clipboard.ts): copies shifted a little, their cables and groups. */
function duplicateIntents(doc: PatchDocument, ids: string[]): Intent[] {
  const intents: Intent[] = [];
  const taken = new Set([
    ...Object.keys(doc.nodes),
    ...Object.keys(doc.ui.elements),
    ...Object.keys(doc.ui.groups),
  ]);
  const rename = new Map<string, string>();
  const fresh = (old: string) => {
    const stem = old.replace(/\d+$/, '') || 'node';
    let n = 1;
    while (taken.has(`${stem}${n}`)) n++;
    taken.add(`${stem}${n}`);
    rename.set(old, `${stem}${n}`);
    return `${stem}${n}`;
  };
  for (const id of ids) {
    const n = doc.nodes[id];
    if (n) {
      if (catalog.find(n.type)?.singleton) continue;
      const { iface: _, ...rest } = n;
      intents.push({
        op: 'addNode',
        node: {
          ...rest,
          id: fresh(n.id),
          pos: { x: n.pos.x + 40, y: n.pos.y + 40 },
          panel: n.panel ? { ...n.panel, x: n.panel.x + 20, y: n.panel.y + 20 } : undefined,
        },
      });
    }
    const el = doc.ui.elements[id];
    if (el) {
      const bound =
        'bind' in el && el.bind
          ? { bind: el.bind.replace(/^[^.@]+/, m => rename.get(m) ?? m) }
          : {};
      intents.push({
        op: 'addElement',
        element: {
          ...el,
          ...bound,
          id: fresh(el.id),
          rect: { ...el.rect, x: el.rect.x + 20, y: el.rect.y + 20 },
        } as never,
      });
    }
  }
  for (const e of Object.values(doc.edges))
    if (rename.has(e.from.node) && rename.has(e.to.node))
      intents.push({
        op: 'connect',
        from: { node: rename.get(e.from.node)!, port: e.from.port },
        to: { node: rename.get(e.to.node)!, port: e.to.port },
      });
  return intents;
}

/** One edit someone might make to the work as it is now (it may still be refused). */
function randomIntent(
  r: Rng,
  doc: PatchDocument,
  counter: { n: number },
): Intent | Intent[] | null {
  const nodes = Object.values(doc.nodes);
  const parts = Object.keys(doc.parts);
  const scope = r.chance(0.8) || !parts.length ? undefined : r.pick(parts);
  const here = nodesIn(doc, scope);
  const elements = Object.values(doc.ui.elements);
  const uses = nodes.filter(n => n.type === 'kit.part');
  const choice = r.int(50);
  switch (choice) {
    case 0:
    case 1:
    case 2: {
      const type = r.pick(MODULES)!;
      const node: Record<string, unknown> = { type, pos: { x: r.int(800), y: r.int(500) } };
      if (scope) node.inside = scope;
      if (r.chance(0.2)) node.label = `L${r.int(99)}`;
      if (type === 'kit.codebox' && r.chance(0.5)) node.code = CODE_GAIN;
      if (type === 'kit.comment') node.text = `note ${r.int(1000)}`;
      return { op: 'addNode', node: node as never };
    }
    case 3: {
      const type = r.pick(WIDGETS)!;
      return {
        op: 'addNode',
        node: { type, pos: { x: r.int(800), y: r.int(500) }, panel: rect(r) },
      };
    }
    case 4:
    case 5:
    case 6:
    case 7: {
      const from = r.pick(here.filter(n => catalog.outputs(n).length));
      // A control fed from inside a voice that also drives the voice makes compiling throw: no cables into controls.
      const to = r.pick(
        here.filter(n => catalog.inputs(n).length && n.id !== from?.id && !CONTROLS.has(n.type)),
      );
      if (!from || !to) return null;
      return {
        op: 'connect',
        from: { node: from.id, port: r.pick(catalog.outputs(from))!.id },
        to: { node: to.id, port: r.pick(catalog.inputs(to))!.id },
        replace: r.chance(0.5),
      };
    }
    case 8: {
      const edge = r.pick(Object.values(doc.edges));
      return edge ? { op: 'disconnect', id: edge.id } : null;
    }
    case 9:
    case 10:
    case 11:
    case 12: {
      const node = r.pick(nodes.filter(n => knobs(n).length));
      if (!node) return null;
      const port = r.pick(knobs(node))!;
      return { op: 'setValue', node: node.id, port: port.id, ...knobValue(r, port) };
    }
    case 13: {
      const node = r.pick(nodes);
      return node
        ? { op: 'setLabel', node: node.id, label: r.chance(0.7) ? `n${r.int(50)}` : null }
        : null;
    }
    case 14: {
      const node = r.pick(nodes);
      return node ? { op: 'move', node: node.id, pos: { x: r.int(900), y: r.int(600) } } : null;
    }
    case 15:
    case 16: {
      const node = r.pick(nodes);
      return node ? { op: 'removeNode', id: node.id } : null;
    }
    case 17: {
      const picked = r.some([...here.map(n => n.id), ...(scope ? [] : elements.map(e => e.id))], 3);
      return picked.length ? duplicateIntents(doc, picked) : null;
    }
    case 18: {
      const picked = r.some(
        here
          .filter(n => kindOf(n) !== 'widget' && kindOf(n) !== 'partIn' && kindOf(n) !== 'partOut')
          .map(n => n.id),
        3,
      );
      if (!picked.length) return null;
      counter.n++;
      return { op: 'makePart', ids: picked, name: r.chance(0.5) ? `Part ${counter.n}` : undefined };
    }
    case 19: {
      const use = r.pick(uses);
      return use ? { op: 'unpackPart', node: use.id } : null;
    }
    case 20: {
      const use = r.pick(uses);
      return use ? { op: 'detachPart', node: use.id } : null;
    }
    case 21: {
      const node = r.pick(nodes.filter(n => stackable(catalog, n.type)));
      return node ? { op: 'setCount', node: node.id, count: 1 + r.int(4) } : null;
    }
    case 22: {
      const node = r.pick(nodes.filter(n => (n.count ?? 1) > 1));
      const port = node && r.pick(catalog.inputs(node).filter(spreadable));
      if (!node || !port) return null;
      return {
        op: 'setSpread',
        node: node.id,
        port: port.id,
        spread: r.chance(0.2)
          ? null
          : r.chance(0.5)
            ? { kind: 'range', amount: r.int(3) }
            : { kind: 'random', amount: 1, seed: r.int(9) },
      };
    }
    case 23: {
      const kind = r.pick(['text', 'shape', 'led', 'image'] as const)!;
      const element: Record<string, unknown> = { kind, rect: rect(r) };
      if (kind === 'text') element.text = `T${r.int(99)}`;
      if (kind === 'shape') element.shape = r.pick(['rect', 'ellipse']);
      if (kind === 'led') {
        const w = r.pick(widgetsOnPlugin(doc));
        if (!w) return null;
        element.bind = w.id;
      }
      if (kind === 'image') {
        const a = r.pick(assets(doc, 'image'));
        if (!a) return null;
        element.asset = a;
      }
      return { op: 'addElement', element: element as never };
    }
    case 24:
    case 25: {
      const target = r.pick([...elements.map(e => e.id), ...widgetsOnPlugin(doc).map(n => n.id)]);
      return target ? { op: 'setRect', id: target, rect: rect(r) } : null;
    }
    case 26: {
      const w = r.pick(
        widgetsOnPlugin(doc).filter(n => n.type === 'ui.knob' || n.type === 'ui.slider'),
      );
      if (!w) return null;
      const skin =
        w.type === 'ui.knob' ? r.pick(['classic', 'ring', 'cap', 'dot']) : r.pick(['bar', 'fader']);
      return {
        op: 'setStyle',
        node: w.id,
        style: r.chance(0.2)
          ? null
          : { skin: { name: skin! }, tokens: { accent: r.pick(COLORS)! } as never },
      };
    }
    case 27:
      return r.chance(0.5)
        ? {
            op: 'setLook',
            look: {
              tokens: { accent: r.pick(COLORS)!, bg: r.chance(0.3) ? null : '#101010' },
            } as never,
          }
        : {
            op: 'setLook',
            look: {
              skins: { knob: r.chance(0.3) ? null : { name: r.pick(['ring', 'dot'])! } },
            } as never,
          };
    case 28: {
      const c = r.pick(nodes.filter(n => n.type === 'kit.comment'));
      return c ? { op: 'setText', node: c.id, text: `sticky ${r.int(1000)}` } : null;
    }
    case 29: {
      counter.n++;
      const image = r.chance(0.5);
      return {
        op: 'addAsset',
        asset: {
          id: image ? `assets/pic${counter.n}.png` : `assets/snd${counter.n}.wav`,
          name: image ? `pic${counter.n}.png` : `snd${counter.n}.wav`,
          mime: image ? 'image/png' : 'audio/wav',
          bytes: 100 + r.int(1000),
          hash: `sha256-${hex(r)}`,
          ...(image ? { width: 16, height: 16 } : {}),
        },
      };
    }
    case 30: {
      const sampler = r.pick(nodes.filter(n => n.type === 'den.samplePlayer'));
      const sound = r.pick([...assets(doc, 'audio'), '']);
      return sampler && sound !== undefined
        ? { op: 'setConfig', node: sampler.id, key: 'sound', value: sound }
        : null;
    }
    case 31: {
      const a = r.pick(assets(doc, 'image'));
      return {
        op: 'setUnderlay',
        underlay: a && r.chance(0.8) ? { asset: a, opacity: 0.5, visible: true } : null,
      };
    }
    case 32: {
      const a = r.pick([...assets(doc, 'image'), ...assets(doc, 'audio')]);
      if (!a) return null;
      if (r.chance(0.4)) return { op: 'removeAsset', id: a };
      if (r.chance(0.5)) return { op: 'updateAsset', id: a, set: { name: `ren${r.int(99)}` } };
      return {
        op: 'replaceAsset',
        id: a,
        contents: { hash: `sha256-${hex(r)}`, bytes: 50 + r.int(500) },
      };
    }
    case 33: {
      const box = r.pick(nodes.filter(n => n.type === 'kit.codebox'));
      if (!box) return null;
      return r.chance(0.5)
        ? { op: 'setCode', node: box.id, code: r.chance(0.5) ? CODE_GAIN : CODEBOX_TEMPLATE }
        : {
            op: 'setCode',
            node: box.id,
            code: CODEBOX_TEMPLATE,
            ports: {
              inputs: [{ id: 'in', type: 'signal' }],
              outputs: r.chance(0.5)
                ? [{ id: 'out', type: 'signal' }]
                : [
                    { id: 'out', type: 'signal' },
                    { id: 'side', type: 'signal' },
                  ],
            },
          };
    }
    case 34: {
      const ids = r.some(
        stackOrder(
          doc.ui,
          widgetsOnPlugin(doc).map(n => n.id),
        ),
        3,
      );
      if (r.chance(0.5)) {
        const g = r.pick(Object.keys(doc.ui.groups));
        if (g) return { op: 'ungroup', id: g };
      }
      return ids.length >= 2 || (ids.length && r.chance(0.5))
        ? r.chance(0.5)
          ? { op: 'group', ids }
          : { op: 'arrange', ids, to: r.pick(['front', 'back', 'forward', 'backward'] as const)! }
        : null;
    }
    case 35: {
      const part = r.pick(parts);
      if (!part) return null;
      const def = doc.parts[part]!;
      if (r.chance(0.5)) return { op: 'updatePart', part, name: `Renamed ${r.int(99)}` };
      const param = r.pick(def.params);
      if (param && r.chance(0.4)) return { op: 'removeParam', part, id: param.id };
      const inner = r.pick(nodesIn(doc, part).filter(n => knobs(n).some(p => p.type === 'signal')));
      const port = inner && r.pick(knobs(inner).filter(p => p.type === 'signal'));
      return inner && port ? { op: 'addParam', part, node: inner.id, port: port.id } : null;
    }
    case 36:
      return r.chance(0.5)
        ? { op: 'setName', name: `Work ${r.int(99)}` }
        : r.chance(0.5)
          ? { op: 'setTheme', theme: r.pick(['graphite', 'paper', 'neon', 'studio'] as const)! }
          : { op: 'setPanelSize', width: 300 + r.int(600), height: 200 + r.int(400) };
    case 37: {
      const node = r.pick(here.filter(n => catalog.inputs(n).length));
      const port = node && r.pick(catalog.inputs(node));
      return node && port ? { op: 'disconnectInput', to: { node: node.id, port: port.id } } : null;
    }
    case 38: {
      // A part's inlet or outlet, inside a part.
      if (!scope) return null;
      return {
        op: 'addNode',
        node: {
          type: r.chance(0.5) ? 'kit.partIn' : 'kit.partOut',
          inside: scope,
          pos: { x: r.int(400), y: r.int(300) },
        },
      };
    }
    case 40: {
      // Save a part to My parts and place it again, or put another part's version in its place.
      const part = r.pick(parts);
      if (!part) return null;
      const bundle = extractBundle(doc, part);
      // Another version in a part's place keeps its uses' values even where the new knob cannot take
      // them, which breaks the sound: only placing it again (importPart) is tried.
      return { op: 'importPart', bundle, pos: { x: r.int(600), y: r.int(400) } };
    }
    case 41: {
      const path = r.pick(['src/parts/reels.ts', 'src/parts/meter.ts', 'README.md']);
      return {
        op: 'setProjectFiles',
        files: { [path!]: r.chance(0.2) ? null : `// ${r.int(1e6)}\n` },
      };
    }
    case 42:
      return r.chance(0.5)
        ? { op: 'setBrief', brief: r.chance(0.2) ? null : `brief ${r.int(99)}` }
        : {
            op: 'setNetwork',
            network: r.chance(0.3)
              ? []
              : [{ origin: `https://api${r.int(3)}.example.com`, reason: 'data' }],
          };
    case 43: {
      const el = r.pick(elements);
      if (!el) return null;
      if (r.chance(0.3)) return { op: 'removeElement', id: el.id };
      if (el.kind === 'text')
        return { op: 'updateElement', id: el.id, set: { text: `U${r.int(99)}` } };
      return { op: 'updateElement', id: el.id, set: { hidden: r.chance(0.5) ? true : null } };
    }
    case 44: {
      const w = r.pick(widgetsOnPlugin(doc));
      return w ? { op: 'setPanel', node: w.id, panel: r.chance(0.5) ? null : rect(r) } : null;
    }
    case 45:
      return {
        op: 'addElement',
        element: r.chance(0.5)
          ? ({
              kind: 'svg',
              rect: rect(r),
              svg: '<svg viewBox="0 0 10 10"><circle cx="5" cy="5" r="4"/></svg>',
            } as never)
          : ({ kind: 'canvas', rect: rect(r), code: 'export default function draw() {}' } as never),
      };
    case 46: {
      const part = r.pick(parts);
      if (!part) return null;
      const def = doc.parts[part]!;
      const port = r.pick([...def.inputs, ...def.outputs, ...def.params]);
      return {
        op: 'updatePart',
        part,
        doc: r.chance(0.3) ? null : `does ${r.int(9)}`,
        ...(port ? { labels: { [port.id]: r.chance(0.3) ? null : `P${r.int(9)}` } } : {}),
      };
    }
    default: {
      // A range that leaves a knob's value outside it is accepted and breaks the sound, so the range stays.
      const node = r.pick(nodes.filter(n => n.type === 'ui.knob' || n.type === 'ui.slider'));
      if (!node) return null;
      return { op: 'setConfig', node: node.id, key: 'unit', value: r.pick(['', 'Hz', 's', 'dB'])! };
    }
  }
}

/** One commit: one or a few edits sent together. */
function randomIntents(r: Rng, doc: PatchDocument, counter: { n: number }): Intent[] {
  const out: Intent[] = [];
  const k = r.chance(0.75) ? 1 : 2 + r.int(2);
  for (let i = 0; i < k * 3 && out.length < k; i++) {
    const got = randomIntent(r, doc, counter);
    if (got) out.push(...(Array.isArray(got) ? got : [got]));
  }
  return out;
}

/** A drag: the same knob, node or thing on the plugin, moved a few times as one gesture. */
function randomDrag(r: Rng, doc: PatchDocument, gesture: string, who: Who): Commit[] {
  const commits: Commit[] = [];
  const times = 2 + r.int(5);
  const what = r.int(3);
  const node = r.pick(
    Object.values(doc.nodes).filter(n => knobs(n).some(p => p.type === 'signal')),
  );
  const port = node && r.pick(knobs(node).filter(p => p.type === 'signal'));
  const moved = r.pick(Object.values(doc.nodes));
  const onPlugin = r.pick([
    ...Object.keys(doc.ui.elements),
    ...widgetsOnPlugin(doc).map(n => n.id),
  ]);
  for (let k = 0; k < times; k++) {
    let intent: Intent | null = null;
    if (what === 0 && node && port)
      intent = { op: 'setValue', node: node.id, port: port.id, ...knobValue(r, port) };
    else if (what === 1 && moved)
      intent = { op: 'move', node: moved.id, pos: { x: r.int(900), y: r.int(600) } };
    else if (onPlugin) intent = { op: 'setRect', id: onPlugin, rect: rect(r) };
    if (intent) commits.push({ intents: [intent], who, gesture });
  }
  return commits;
}

/**
 * Plays a sequence and keeps a model of what undo and redo must give. Each edit is
 * made on the work as the replay has it, so a sequence with steps taken out still
 * plays (edits that no longer fit are refused, as they would be in the app).
 */
function generateSequence(seed: number, length: number): Sequence {
  const r = prng(seed);
  const start = r.pick([...STARTERS, 'empty', 'empty'])!;
  const counter = { n: 0 };
  let doc = startDoc(start);
  const history = new History();
  const actions: Action[] = [];
  let request = 0,
    gesture = 0;
  for (let k = 0; k < length; k++) {
    let action: Action;
    const roll = r.next();
    if (roll < 0.1 && history.canUndo) action = { kind: 'undo' };
    else if (roll < 0.15 && history.canRedo) action = { kind: 'redo' };
    else if (roll < 0.35) {
      // An AI request: a few calls, one undo step.
      const group = `rq${++request}`;
      const commits: Commit[] = [];
      let trial = doc;
      for (let c = 1 + r.int(3); c > 0; c--) {
        const intents = randomIntents(r, trial, counter);
        if (!intents.length) continue;
        commits.push({ intents, who: 'ai', group });
        const t = commit(new History(), trial, intents, catalog);
        if (t.ok) trial = t.doc;
      }
      action = { kind: 'edit', commits };
    } else if (roll < 0.42) {
      action = mixedAction(r, doc, `g${++gesture}`, `rq${++request}`, counter);
    } else if (roll < 0.5) {
      action = {
        kind: 'edit',
        commits: randomDrag(r, doc, `g${++gesture}`, r.chance(0.8) ? 'person' : 'part'),
      };
    } else {
      const intents = randomIntents(r, doc, counter);
      action = {
        kind: 'edit',
        commits: intents.length ? [{ intents, who: r.chance(0.9) ? 'person' : 'part' }] : [],
      };
    }
    actions.push(action);
    // Move the generator's view of the work on (the replay checks it).
    if (action.kind === 'undo') {
      const u = history.undo(doc);
      if (u && 'doc' in u) doc = u.doc;
    } else if (action.kind === 'redo') {
      const u = history.redo(doc);
      if (u) doc = u.doc;
    } else
      for (const c of action.commits) {
        const res = commit(history, doc, c.intents, catalog, optionsOf(c));
        if (res.ok) doc = res.doc;
      }
  }
  return { start, actions };
}

const READS_PARTS = new Set([
  'makePart',
  'unpackPart',
  'detachPart',
  'importPart',
  'replacePart',
  'updatePart',
  'addParam',
  'removeParam',
]);
/** The parts of the work one drag commit changes. */
function dragKeys(doc: PatchDocument, intent: Intent): string[] {
  if (intent.op === 'setValue') return [`node:${intent.node}/value:${intent.port}`];
  if (intent.op === 'move') return [`node:${intent.node}/pos`];
  if (intent.op === 'setRect')
    return [doc.ui.elements[intent.id] ? `element:${intent.id}/rect` : `node:${intent.id}/panel`];
  return [];
}

/**
 * A person drags while an AI request is working on other things: their calls take turns.
 * The request's edits are made on the work as it was (they do not depend on the drag) and
 * touch nothing the drag changes, so the two are one step each, in either order.
 */
function mixedAction(
  r: Rng,
  doc: PatchDocument,
  gesture: string,
  group: string,
  counter: { n: number },
): Action {
  // A knob inside a part also rewrites every use's interface (derived), which ties the drag to
  // any request that adds or changes a use: the drag stays on the main patch.
  const main = {
    ...doc,
    nodes: Object.fromEntries(
      Object.entries(doc.nodes).filter(([, n]) => !n.inside && n.type !== 'kit.part'),
    ),
  };
  const drag = randomDrag(r, main, gesture, r.chance(0.8) ? 'person' : 'part');
  // Everything the drag's edits change, the parts' interfaces they update included: two edits
  // inside a part both change its use's interface, and undoing one then keeps the other's.
  const keys: string[] = [];
  let dragged = doc;
  for (const c of drag)
    try {
      const t = applyIntents(dragged, c.intents, catalog);
      keys.push(...t.ops.flatMap(keysOf));
      dragged = t.doc;
    } catch {
      keys.push(...c.intents.flatMap(i => dragKeys(doc, i)));
    }
  const ai: Commit[] = [];
  let trial = doc;
  for (let c = 1 + r.int(3); c > 0; c--) {
    // Edits that copy or read what the drag moves (parts made, unpacked, detached or placed, and
    // their parameters) do not give the same work in either order: the request leaves them out.
    const intents = randomIntents(r, trial, counter).filter(i => !READS_PARTS.has(i.op));
    if (!intents.length) continue;
    let t;
    try {
      t = applyIntents(trial, intents, catalog);
    } catch {
      continue;
    }
    if (t.ops.some(op => keysOf(op).some(k => keys.some(d => overlaps(k, d))))) continue;
    ai.push({ intents, who: 'ai', group });
    trial = t.doc;
  }
  const commits: Commit[] = [];
  while (drag.length || ai.length) {
    const fromDrag = drag.length && (!ai.length || r.chance(0.5));
    commits.push((fromDrag ? drag : ai).shift()!);
  }
  return { kind: 'edit', commits, mixed: true };
}

function optionsOf(c: Commit): CommitOptions {
  return {
    author: c.who === 'ai' ? { kind: 'ai-llm', take: c.group!, trace: c.group! } : AUTHORS[c.who],
    group: c.group,
    gesture: c.gesture,
  };
}

// ---- what is checked -----------------------------------------------------------------------

/** The work as data, whatever order its records' keys are in, without the revision. */
const CANONICAL = new WeakMap<PatchDocument, string>();
function canonical(doc: PatchDocument): string {
  const known = CANONICAL.get(doc);
  if (known !== undefined) return known;
  const sort = (v: unknown): unknown =>
    Array.isArray(v)
      ? v.map(sort)
      : v && typeof v === 'object'
        ? Object.fromEntries(
            Object.keys(v as object)
              .sort()
              .map(k => [k, sort((v as Record<string, unknown>)[k])]),
          )
        : v;
  const text = JSON.stringify(sort({ ...doc, revision: 0 }));
  CANONICAL.set(doc, text);
  return text;
}
/**
 * What is drawn on top of what on the plugin. Controls not in the plugin's order stack in the
 * order of the work's records, which undoing a deletion does not keep: that is checked only
 * with RANDOM_UNDO_STACKING=1.
 */
const STACKING = process.env.RANDOM_UNDO_STACKING === '1';
const stacking = (doc: PatchDocument) =>
  STACKING
    ? stackOrder(
        doc.ui,
        widgetsOnPlugin(doc).map(n => n.id),
      ).join(',')
    : '';

/** Problems an edit must never leave in the work (an operation that would is refused). */
const BROKEN = new Set([
  'bad-config',
  'bad-value',
  'dangling-edge',
  'duplicate-singleton',
  'missing-asset',
  'multiple-drivers',
  'unknown-port',
  'unknown-type',
]);
const broken = (doc: PatchDocument) =>
  validate(doc, catalog)
    .issues.filter(i => BROKEN.has(i.code))
    .map(i => `${i.code}:${i.node ?? ''}:${i.port ?? ''}`)
    .sort();

const GENERATED = new WeakMap<PatchDocument, ReturnType<typeof generate>>();
/** generate() once per document (documents are values: an edit makes a new one). */
function generated(doc: PatchDocument) {
  let g = GENERATED.get(doc);
  if (!g) GENERATED.set(doc, (g = generate(doc, catalog)));
  return g;
}
/** What each asset slot of the sound holds: its path and the contents' hash. */
function assetKeys(doc: PatchDocument, program: ReturnType<typeof generate>) {
  return JSON.stringify(
    currentAssets(doc, catalog, program).map(({ slot, path }) => {
      const f = path ? doc.files[path] : undefined;
      return [slot.event, path, f && 'hash' in f ? f.hash : ''];
    }),
  );
}

/**
 * The sound den-kit runs, kept the way the editor's session keeps it (src/editor/session.ts
 * afterChange): recompiled after a structural change, only parameter values sent after a
 * value change, the asset slots read again when an asset changes.
 */
class Engine {
  /** The work the running program was compiled from. */
  private program: PatchDocument;
  /** The parameter values sent since (null: the program's own). */
  private values: Record<string, number> | null = null;
  /** The work as it was when the asset slots were last read. */
  private assets: PatchDocument;
  constructor(doc: PatchDocument) {
    this.program = this.assets = doc;
  }
  change(doc: PatchDocument, ops: readonly ResolvedOp[]) {
    if (!ops.length) return;
    if (ops.some(op => op.op === 'setFile' && op.path.startsWith('assets/'))) this.assets = doc;
    if (!ops.some(isStructural)) {
      if (!ops.some(op => op.op === 'setValue' || (op.op === 'setField' && op.field === 'spread')))
        return;
      this.values = currentValues(doc, catalog, generated(this.program));
      return;
    }
    this.program = this.assets = doc;
    this.values = null;
  }
  /** What differs from the sound the work makes now; null when nothing does. */
  differs(doc: PatchDocument): string | null {
    if (this.program === doc && this.assets === doc && !this.values) return null;
    const truth = generated(doc),
      running = generated(this.program);
    // The work's name is only a comment at the top of the program: renaming does not recompile.
    const source = (g: ReturnType<typeof generate>) =>
      g.source.replace(/^\/\/ Generated by .*$/m, '');
    if (source(truth) !== source(running))
      return 'the compiled program is not the one the work makes';
    const values = this.values ?? running.values;
    for (const [name, value] of Object.entries(truth.values))
      if (!Object.is(values[name], value))
        return `parameter ${name} plays ${values[name]}, the work says ${value}`;
    const want = assetKeys(doc, truth),
      got = assetKeys(this.assets, running);
    if (want !== got) return `the sound reads ${got}, the work says ${want}`;
    return null;
  }
}

interface Failure {
  at: number;
  check: string;
  detail: string;
}
interface ReplayStats {
  commits: number;
  refused: number;
  steps: number;
}

/** Replays a sequence from the start and returns the first check that fails. */
function replay(
  seq: Sequence,
  opts: { engineEvery?: number } = {},
  stats?: ReplayStats,
): Failure | null {
  let doc = startDoc(seq.start);
  const history = new History();
  const engine = new Engine(doc);
  const startBroken = new Set(broken(doc));
  const undoSnaps: Array<{ doc: string; stack: string }> = [
    { doc: canonical(doc), stack: stacking(doc) },
  ];
  const redoSnaps: Array<{ doc: string; stack: string }> = [];
  const every = opts.engineEvery ?? 1;
  let changes = 0;
  const fail = (at: number, check: string, detail = ''): Failure => ({ at, check, detail });
  const afterChange = (at: number, ops: readonly ResolvedOp[]): Failure | null => {
    engine.change(doc, ops);
    if (++changes % every !== 0) return null;
    const d = engine.differs(doc);
    if (d) return fail(at, 'sound', d);
    const now = broken(doc).filter(b => !startBroken.has(b));
    if (now.length) return fail(at, 'broken', now.join(' '));
    return null;
  };
  for (let at = 0; at < seq.actions.length; at++) {
    const action = seq.actions[at]!;
    try {
      if (action.kind === 'edit' && action.mixed) {
        // The steps it leaves, in the history's order, must each give the work the commits they hold
        // make on their own, in the order they were sent.
        const base = doc,
          size = history.size;
        const sent: Array<{ tx: string; intents: Intent[] }> = [];
        for (const step of action.commits) {
          const res = commit(history, doc, step.intents, catalog, optionsOf(step));
          if (stats) stats.commits++;
          if (!res.ok) {
            if (stats) stats.refused++;
            continue;
          }
          if (!res.tx) continue;
          doc = res.doc;
          sent.push({ tx: res.tx.id, intents: step.intents });
          const f = afterChange(at, res.ops);
          if (f) return f;
        }
        if (!sent.length) continue;
        if (history.size < size) return fail(at, 'history-size');
        redoSnaps.length = 0;
        const fresh = history.entries().slice(size);
        let expected = base;
        for (let k = 0; k < fresh.length; k++) {
          const ids = new Set(fresh.slice(0, k + 1).flatMap(e => e.merged ?? [e.id]));
          expected = base;
          for (const c of sent)
            if (ids.has(c.tx)) {
              try {
                expected = applyIntents(expected, c.intents, catalog).doc;
              } catch (error) {
                return fail(at, 'mixed-reorder-refused', String(error));
              }
            }
          undoSnaps.push({ doc: canonical(expected), stack: stacking(expected) });
        }
        if (canonical(expected) !== canonical(doc))
          return fail(at, 'mixed-order-matters', diff(canonical(expected), canonical(doc)));
        if (sent.some(c => !fresh.some(e => (e.merged ?? [e.id]).includes(c.tx))))
          return fail(at, 'mixed-lost-commit');
        if (history.canRedo) return fail(at, 'redo-kept-after-edit');
      } else if (action.kind === 'edit') {
        let recorded = false;
        for (let c = 0; c < action.commits.length; c++) {
          const step = action.commits[c]!;
          const size = history.size;
          const res = commit(history, doc, step.intents, catalog, optionsOf(step));
          if (stats) stats.commits++;
          if (!res.ok) {
            if (stats) stats.refused++;
            if (canonical(doc) !== undoSnaps.at(-1)!.doc) return fail(at, 'refused-changed');
            continue;
          }
          if (!res.tx) {
            if (canonical(res.doc) !== canonical(doc)) return fail(at, 'unrecorded-change');
            continue;
          }
          doc = res.doc;
          redoSnaps.length = 0;
          if (history.size > size) undoSnaps.push({ doc: canonical(doc), stack: stacking(doc) });
          else {
            // Merged into the step on top: the rest of a drag, or of an AI request.
            if (!step.gesture && !step.group) return fail(at, 'merged-plain-edit');
            undoSnaps[undoSnaps.length - 1] = { doc: canonical(doc), stack: stacking(doc) };
          }
          // The calls of one request, and the moves of one drag, are one step.
          if (recorded && history.size > size)
            return fail(at, step.group ? 'request-split' : 'drag-split');
          recorded = !!(step.group || step.gesture);
          const f = afterChange(at, res.ops);
          if (f) return f;
          if (history.canRedo) return fail(at, 'redo-kept-after-edit');
          if (history.size !== undoSnaps.length - 1)
            return fail(at, 'history-size', `${history.size} vs ${undoSnaps.length - 1}`);
        }
      } else if (action.kind === 'undo') {
        const u = history.undo(doc, {
          check: d =>
            validate(d, catalog).issues.some(i => i.code === 'dangling-edge') ? 'x' : null,
        });
        if (undoSnaps.length <= 1) {
          if (u !== null) return fail(at, 'undo-from-nothing');
          continue;
        }
        if (!u) return fail(at, 'undo-missing');
        if ('error' in u) return fail(at, 'undo-refused', u.error);
        if (u.kept.length) return fail(at, 'undo-kept', u.kept.map(k => k.key).join(' '));
        doc = u.doc;
        const want = undoSnaps[undoSnaps.length - 2]!;
        if (canonical(doc) !== want.doc)
          return fail(at, 'undo-wrong', diff(want.doc, canonical(doc)));
        if (stacking(doc) !== want.stack)
          return fail(at, 'undo-stacking', `${want.stack} vs ${stacking(doc)}`);
        redoSnaps.push(undoSnaps.pop()!);
        const f = afterChange(at, u.tx.ops);
        if (f) return f;
      } else {
        const u = history.redo(doc);
        if (!redoSnaps.length) {
          if (u !== null) return fail(at, 'redo-from-nothing');
          continue;
        }
        if (!u) return fail(at, 'redo-missing');
        doc = u.doc;
        const want = redoSnaps.at(-1)!;
        if (canonical(doc) !== want.doc)
          return fail(at, 'redo-wrong', diff(want.doc, canonical(doc)));
        if (stacking(doc) !== want.stack)
          return fail(at, 'redo-stacking', `${want.stack} vs ${stacking(doc)}`);
        undoSnaps.push(redoSnaps.pop()!);
        const f = afterChange(at, u.tx.ops);
        if (f) return f;
      }
    } catch (error) {
      return fail(
        at,
        'threw',
        error instanceof Error
          ? `${error.message}\n${error.stack?.split('\n').slice(1, 4).join('\n')}`
          : String(error),
      );
    }
  }
  // Then all the way back, and all the way forward again.
  const end = seq.actions.length;
  try {
    while (undoSnaps.length > 1) {
      const u = history.undo(doc);
      if (!u) return fail(end, 'undo-missing');
      if ('error' in u) return fail(end, 'undo-refused', u.error);
      if (u.kept.length) return fail(end, 'undo-kept', u.kept.map(k => k.key).join(' '));
      doc = u.doc;
      const want = undoSnaps[undoSnaps.length - 2]!;
      if (canonical(doc) !== want.doc)
        return fail(end, 'undo-wrong', diff(want.doc, canonical(doc)));
      if (stacking(doc) !== want.stack)
        return fail(end, 'undo-stacking', `${want.stack} vs ${stacking(doc)}`);
      redoSnaps.push(undoSnaps.pop()!);
      const f = afterChange(end, u.tx.ops);
      if (f) return f;
    }
    if (history.canUndo) return fail(end, 'undo-left');
    while (redoSnaps.length) {
      const u = history.redo(doc);
      if (!u) return fail(end, 'redo-missing');
      doc = u.doc;
      const want = redoSnaps.at(-1)!;
      if (canonical(doc) !== want.doc)
        return fail(end, 'redo-wrong', diff(want.doc, canonical(doc)));
      if (stacking(doc) !== want.stack)
        return fail(end, 'redo-stacking', `${want.stack} vs ${stacking(doc)}`);
      undoSnaps.push(redoSnaps.pop()!);
      const f = afterChange(end, u.tx.ops);
      if (f) return f;
    }
    if (history.canRedo) return fail(end, 'redo-left');
    if (stats) stats.steps += undoSnaps.length - 1;
  } catch (error) {
    return fail(end, 'threw', error instanceof Error ? error.message : String(error));
  }
  return null;
}

/** Where two canonical documents first differ. */
function diff(want: string, got: string): string {
  let i = 0;
  while (i < want.length && want[i] === got[i]) i++;
  return `want …${want.slice(Math.max(0, i - 120), i + 120)}…\n got  …${got.slice(Math.max(0, i - 120), i + 120)}…`;
}

// ---- shrinking -----------------------------------------------------------------------------

/** The smallest sequence (by delta debugging) that still fails the same check. */
function shrink(seq: Sequence, check: string): Sequence {
  const fails = (s: Sequence) => replay(s)?.check === check;
  let actions = seq.actions;
  // Drop the actions after the failure first.
  const first = replay(seq);
  if (first) actions = actions.slice(0, first.at + 1);
  let chunk = Math.max(1, Math.floor(actions.length / 2));
  while (chunk >= 1) {
    let removed = false;
    for (let i = 0; i + chunk <= actions.length;) {
      const candidate = { ...seq, actions: [...actions.slice(0, i), ...actions.slice(i + chunk)] };
      if (fails(candidate)) {
        actions = candidate.actions;
        removed = true;
      } else i += chunk;
    }
    if (!removed) chunk = Math.floor(chunk / 2);
  }
  // Then commits inside an action, and intents inside a commit.
  for (let a = 0; a < actions.length; a++) {
    const action = actions[a]!;
    if (action.kind !== 'edit') continue;
    for (let c = action.commits.length - 1; c >= 0; c--) {
      const commits = action.commits.filter((_, j) => j !== c);
      const candidate = {
        ...seq,
        actions: actions.map((x, j) => (j === a ? { kind: 'edit' as const, commits } : x)),
      };
      if (fails(candidate)) {
        actions = candidate.actions;
      }
    }
    const now = actions[a]!;
    if (now.kind !== 'edit') continue;
    for (let c = 0; c < now.commits.length; c++)
      for (let i = now.commits[c]!.intents.length - 1; i >= 0; i--) {
        const cur = actions[a] as Extract<Action, { kind: 'edit' }>;
        const intents = cur.commits[c]!.intents.filter((_, j) => j !== i);
        if (!intents.length) continue;
        const commits = cur.commits.map((x, j) => (j === c ? { ...x, intents } : x));
        const candidate = {
          ...seq,
          actions: actions.map((x, j) => (j === a ? { kind: 'edit' as const, commits } : x)),
        };
        if (fails(candidate)) actions = candidate.actions;
      }
  }
  return { ...seq, actions };
}

function report(seed: number, seq: Sequence, failure: Failure): string {
  const small = shrink(seq, failure.check);
  const again = replay(small);
  return [
    `seed ${seed}: ${failure.check} at action ${failure.at}`,
    failure.detail,
    `smallest sequence (${small.actions.length} actions), failing with ${again?.check}: ${again?.detail ?? ''}`,
    JSON.stringify(small, null, 1),
  ].join('\n');
}

// ---- the tests -----------------------------------------------------------------------------

const RUNS = Number(process.env.RANDOM_UNDO_RUNS ?? 120);
const ONLY = process.env.RANDOM_UNDO_SEED;
const LENGTH = Number(process.env.RANDOM_UNDO_LENGTH ?? 40);

const FIRST = Number(process.env.RANDOM_UNDO_FIRST ?? 1000);
/** Locally: a file to collect every failure in, one shrunk sequence per kind, instead of stopping at the first. */
const HUNT = process.env.RANDOM_UNDO_HUNT;

describe('random undo and redo', () => {
  it(
    `gives back every step exactly, over ${ONLY ? 1 : RUNS} random sequences`,
    { timeout: 600_000 },
    () => {
      const seeds = ONLY ? [Number(ONLY)] : Array.from({ length: RUNS }, (_, k) => FIRST + k);
      const stats: ReplayStats = { commits: 0, refused: 0, steps: 0 };
      const found = new Map<string, number>();
      const started = Date.now();
      for (const seed of seeds) {
        const seq = generateSequence(seed, LENGTH);
        const failure = replay(seq, { engineEvery: ONLY ? 1 : 4 }, stats);
        if (!failure) continue;
        if (!HUNT) expect.fail(report(seed, seq, failure));
        const kind = `${failure.check}: ${failure.detail
          .split('\n')[0]!
          .replace(/[0-9]+/g, '#')
          .slice(0, 80)}`;
        found.set(kind, (found.get(kind) ?? 0) + 1);
        if (found.get(kind) === 1)
          appendFileSync(HUNT, `\n\n=== ${kind}\n${report(seed, seq, failure)}`);
      }
      if (HUNT)
        appendFileSync(
          HUNT,
          `\n\n### ${seeds.length} sequences from ${FIRST} in ${Date.now() - started} ms: ${JSON.stringify(stats)} ${JSON.stringify([...found])}\n`,
        );
      // The sequences stay mostly edits that fit the work.
      expect(stats.refused / stats.commits).toBeLessThan(0.5);
      expect(stats.steps).toBeGreaterThan(seeds.length * 5);
    },
  );
});
