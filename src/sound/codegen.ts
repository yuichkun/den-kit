// Patch → one readable unworklet core-API processor module.
//
// Rules:
// - One AudioParam per unconnected control input, named `${node}_${port}`, declared
//   with the descriptor default; current values are applied at node creation, so a
//   knob turn never recompiles.
// - Voice In / Voice Mix replicate den's createInstrument loop (voice controls,
//   deferred retrigger, CC120 capture, release at block end), except that the reset
//   event frees no voice: it has no order among the notes of its audio block, so a
//   CC120 sent among them does (`silence` in audio-engine.ts). Unless a patch drives
//   done, a voice waits for its note-gated Samplers to finish releasing. A
//   note that starts on a voice that is still audible (a mono retrigger, a reused or
//   stolen poly voice) waits while the voice fades out, keeping the old note's gate,
//   pitch and velocity; then the voice restarts as in den and fades in
//   (RETRIGGER_FADE) when fade is on. With fade off, every voice starts at once as in den.
// - The reset event leaves nothing of what a feedback loop ran up: Histories and what codeboxes
//   declare go back to their first values (`boxResets`), and every other block that keeps state
//   has a reset input, which the event reaches past a cable too.
// - A block den-kit writes itself (a descriptor's `kit`) is written out once, above
//   the processor, and ticked like a codebox: an object of inputs in, of outputs out.
// - unworklet 0.4.1 expands expression DAGs recursively, so any non-trivial signal
//   that is read more than once (or by every voice) is written once per sample into
//   a transient slot and read from there. Single-use signals stay expressions, like
//   den's own final audio paths, so tiny values are never flushed needlessly.
import { isParamInput, defaultValue, type Catalog, type PortDef } from '../work/catalog.ts';
import { inlineCodebox } from './codebox.ts';
import { ASSET_BYTES, ASSET_CHUNK_FRAMES, assetCapacity, type AssetSlot } from './assets.ts';
import { hasErrors, type Issue } from '../work/issues.ts';
import { flatten, mapIssue, type FlattenOptions } from '../work/parts.ts';
import type { Scope } from '../work/scope.ts';
import {
  edgesInto,
  type NodeId,
  type PatchDocument,
  type PatchNode,
  type PortId,
  type PortSpec,
} from '../work/schema.ts';
import { validate } from '../work/validate.ts';
import { hashString } from '../work/hash.ts';

export interface ParamInfo {
  name: string;
  node: NodeId;
  port: PortId;
  min: number;
  max: number;
  default: number;
  gate: boolean;
  /** Takes a new value at once (see AudioEngine.setParam): a gate, or a pitch set in steps. */
  stepped: boolean;
}
export interface Generated {
  /** Empty when there is nothing to compile or errors block compilation. */
  source: string;
  /** Hash of `source` for reusing a compiled artifact within the work. */
  hash: string;
  params: ParamInfo[];
  /** Current values for every param, from the document. */
  values: Record<string, number>;
  /** First generated line of each inlined codebox (codebox line 1). */
  codeboxes: Record<NodeId, number>;
  probes: Array<{ node: NodeId; channel: number }>;
  voices: { node: NodeId; capacity: number; mode: 'mono' | 'poly' } | null;
  audioIn: boolean;
  issues: Issue[];
  /** Parts and copies are expanded before generation: expanded node id → original ids from the main patch down. */
  origin: Record<NodeId, NodeId[]>;
  /** Ids of the generated program's nodes (for attributing compile errors). */
  nodes: NodeId[];
  /** Codebox sources by generated node id; `copies` are the generated nodes that share that source and its problems (itself included). */
  boxes: Record<
    NodeId,
    { code: string; inputs: PortSpec[]; outputs: PortSpec[]; copies: NodeId[] }
  >;
  /** Where the assets the sound reads are loaded: samplers' sounds and what codeboxes read. */
  assets: AssetSlot[];
}

const RESERVED = new Set(
  (
    'break case catch class const continue debugger default delete do else enum export extends false finally for function if import in instanceof new null return super switch this throw true try typeof var void while with yield let static implements interface package private protected public await async of ' +
    'i n v p at core reset clear gate trigger sum blocks parts policy output input probes sig gat hist trace midi panic rendered live tuning voiceControls deferredRetrigger voiceFade voiceNote voiceGate voiceTake fadeOut fadeIn fadeDecay fadeAudible completed cleared health healthBad sampleRate select f32 f64 i32 bool state param event forSample instantiate defineProcessor audioInput audioOutput modulatePitch modulateCutoff assets kitAudio kitBytes kitStereo kitWaiting kitStart kitReady kitAssetChunks kitAssetAck residentSample CAPACITY_16 kitStepSequencer musicalClock defineSubgraph forIndex boxCore boxResets resettable'
  ).split(' '),
);
const jsName = (id: string) =>
  RESERVED.has(id) || /^kitAsset\d+_fresh(?:_batch)?$/.test(id) ? `${id}$` : id;
const lit = (value: unknown) =>
  typeof value === 'string'
    ? `'${value.replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`
    : JSON.stringify(value);
/**
 * When a note takes a voice that is still audible: the old note fades `out` (s), then
 * the voice restarts and fades `in` (s). Audible: the voice's peak level, held with a
 * `hold` (s) decay, is above `audible`.
 */
export const RETRIGGER_FADE = { out: 0.002, in: 0.001, hold: 0.01, audible: 0.001 } as const;
const num = (n: number) => (Number.isInteger(n) ? String(n) : String(n));
/** Cheap expressions that may be repeated without DAG expansion. */
const isLeafPattern = (expr: string) =>
  /^[\w$]+(\.[\w$]+)*(\.at\(i\)(\.gte\(0\.5\))?|\.read\(([\w$ +*()]*)\))?$/.test(expr) ||
  /^(f32|bool)\((-?[\d.e+-]+|true|false)\)$/.test(expr);

class Writer {
  lines: string[] = [];
  private depth = 0;
  push(line = '') {
    this.lines.push(line ? '  '.repeat(this.depth) + line : '');
  }
  indent<T>(fn: () => T): T {
    this.depth++;
    try {
      return fn();
    } finally {
      this.depth--;
    }
  }
  get line() {
    return this.lines.length;
  }
}

interface OutRef {
  expr: string;
}

export interface GenerateOptions extends FlattenOptions {
  /**
   * The frames an audio asset slot's sound has (its event, the asset's path; '' for none), when known: the slot's
   * resident holds that many (assetCapacity). Unknown: the least a resident holds.
   */
  assetFrames?: (event: string, path: string) => number | undefined;
}

export function generate(
  input: PatchDocument,
  catalog: Catalog,
  options: GenerateOptions = {},
): Generated {
  const validation = validate(input, catalog, options);
  const { flat } = validation;
  // Generation works on the expanded patch; what it finds is said in terms of the patch as drawn.
  const doc = flat.doc,
    analysis = validation.flatAnalysis;
  const issues = [...validation.issues];
  const known = issues.length;
  const finish = (list: Issue[]) => [
    ...list.slice(0, known),
    ...list.slice(known).map(i => mapIssue(i, flat)),
  ];
  // Copies of a codebox (a part used twice, a stacked codebox) share one module: it is inlined, and checked, once.
  const boxOf = new Map<string, NodeId>();
  const copies = new Map<string, NodeId[]>();
  for (const n of Object.values(doc.nodes).sort((a, b) => a.id.localeCompare(b.id)))
    if (n.code !== undefined && catalog.find(n.type)?.kind === 'codebox') {
      if (!boxOf.has(n.code)) boxOf.set(n.code, n.id);
      (copies.get(n.code) ?? copies.set(n.code, []).get(n.code)!).push(n.id);
    }
  const mapping = {
    origin: flat.origin,
    nodes: Object.keys(doc.nodes),
    boxes: Object.fromEntries(
      [...boxOf.values()].map(id => {
        const n = doc.nodes[id]!;
        return [
          id,
          {
            code: n.code ?? '',
            inputs: n.ports?.inputs ?? [],
            outputs: n.ports?.outputs ?? [],
            copies: copies.get(n.code ?? '') ?? [id],
          },
        ];
      }),
    ),
  };
  const empty = (extra: Issue[] = []): Generated => ({
    source: '',
    hash: '',
    params: [],
    values: {},
    codeboxes: {},
    probes: [],
    voices: null,
    audioIn: false,
    issues: finish([...issues, ...extra]),
    ...mapping,
    assets: [],
  });
  if (hasErrors(issues)) return empty();
  const node = (id: NodeId) => doc.nodes[id]!;
  const def = (id: NodeId) => catalog.get(node(id).type);
  const kind = (id: NodeId) => def(id).kind;
  const live = (id: NodeId) => analysis.live.has(id);
  const outNode = Object.values(doc.nodes).find(n => n.type === 'kit.out' && live(n.id));
  const probeNodes = Object.values(doc.nodes)
    .filter(n => (n.type === 'ui.scope' || n.type === 'ui.meter') && live(n.id))
    .sort((a, b) => a.id.localeCompare(b.id))
    .slice(0, 8);
  if (!outNode && !probeNodes.length)
    return empty([
      {
        severity: 'info',
        code: 'nothing-to-compile',
        message: 'Connect something to Out to hear it.',
      },
    ]);

  const scopeOf = (id: NodeId): Scope => analysis.scope.get(id) ?? 'global';
  const voiceInNode = Object.values(doc.nodes).find(n => n.type === 'kit.voiceIn' && live(n.id));
  const mixes = analysis.order.post
    .concat(analysis.order.pre)
    .filter(id => kind(id) === 'voiceMix' && live(id))
    .sort();
  const mode = voiceInNode?.config.mode === 'mono' ? 'mono' : 'poly';
  const fade = voiceInNode?.config.fade !== false;
  const capacity = voiceInNode
    ? mode === 'mono'
      ? 1
      : Number(voiceInNode.config.capacity ?? 4)
    : 0;
  const voiceOrder = analysis.order.voice.filter(live);
  const pre = analysis.order.pre.filter(id => live(id) && kind(id) !== 'voiceMix');
  const post = analysis.order.post.filter(id => live(id) && kind(id) !== 'voiceMix');
  const audioIn = Object.values(doc.nodes).some(n => n.type === 'kit.audioIn' && live(n.id));

  // ---- Params -------------------------------------------------------------
  const params: ParamInfo[] = [];
  const values: Record<string, number> = {};
  const addParam = (n: PatchNode, port: PortDef) => {
    // A knob that is the same in every copy is one AudioParam (named as if there were one copy).
    const name = flat.shared[n.id]?.[port.id] ?? `${n.id}_${port.id}`;
    if (!params.some(p => p.name === name)) {
      const gate = port.type === 'gate';
      const info: ParamInfo = {
        name,
        node: n.id,
        port: port.id,
        gate,
        stepped: catalog.alwaysSteps(n, port) || !!n.stepped?.includes(port.id),
        min: gate ? 0 : (port.min ?? -1e6),
        max: gate ? 1 : (port.max ?? 1e6),
        default: Number(defaultValue(port)),
      };
      params.push(info);
      const value = n.values[port.id];
      values[name] = value === undefined ? info.default : Number(value);
    }
    return port.type === 'gate' ? `${name}.at(i).gte(0.5)` : `${name}.at(i)`;
  };

  // ---- Use counts (decide materialization) ---------------------------------
  const uses = new Map<string, number>();
  const bump = (key: string, by: number) => uses.set(key, (uses.get(key) ?? 0) + by);
  const primMultiplicity = new Map<NodeId, Record<PortId, number>>();
  const multiplicity = (id: NodeId): Record<PortId, number> => {
    let m = primMultiplicity.get(id);
    if (m) return m;
    m = {};
    const d = def(id);
    if (d.kind === 'prim' && d.prim) {
      const inputs = catalog.inputs(node(id));
      const tokens = Object.fromEntries(inputs.map(p => [p.id, `\u0001${p.id}\u0001`]));
      const text = Object.values(d.prim(tokens, node(id), { sampleRate: 'sampleRate' })).join(' ');
      for (const p of inputs) m[p.id] = text.split(`\u0001${p.id}\u0001`).length - 1;
    }
    primMultiplicity.set(id, m);
    return m;
  };
  for (const edge of Object.values(doc.edges)) {
    if (!live(edge.to.node) || !live(edge.from.node)) continue;
    const targetDef = def(edge.to.node);
    const consumerVoice = scopeOf(edge.to.node) === 'voice' || targetDef.kind === 'voiceMix';
    const sourceGlobal =
      scopeOf(edge.from.node) === 'global' || kind(edge.from.node) === 'voiceMix';
    const port = catalog.input(node(edge.to.node), edge.to.port);
    let times =
      targetDef.kind === 'prim' && !port?.materialize
        ? Math.max(1, multiplicity(edge.to.node)[edge.to.port] ?? 1)
        : 1;
    // A port that another unconnected port falls back to is read twice.
    for (const other of catalog.inputs(node(edge.to.node)))
      if (
        other.fallback === edge.to.port &&
        !edgesInto(doc, edge.to.node, other.id).length &&
        targetDef.kind !== 'out'
      )
        times++;
    bump(
      `${edge.from.node}.${edge.from.port}`,
      consumerVoice && sourceGlobal ? times * Math.max(1, capacity) : times,
    );
  }

  // ---- Slots ---------------------------------------------------------------
  let globalF = 0,
    globalB = 0,
    voiceF = 0,
    voiceB = 0,
    histG = 0,
    histV = 0;
  const VOICE_F = '__VF__',
    VOICE_B = '__VB__';
  const slot = (type: 'signal' | 'gate', scope: Scope) => {
    if (scope === 'voice')
      return type === 'gate'
        ? `gat.read(${VOICE_B} + n * ${'__VBS__'} + ${voiceB++})`
        : `sig.read(${VOICE_F} + n * ${'__VFS__'} + ${voiceF++})`;
    return type === 'gate' ? `gat.read(${globalB++})` : `sig.read(${globalF++})`;
  };
  const writeOf = (read: string, expr: string) =>
    `${read.replace(/^(sig|gat)\.read\(/, '$1.write(').replace(/\)$/, '')}, ${expr});`;

  // ---- Emission --------------------------------------------------------------
  const w = new Writer();
  const outputs = new Map<string, OutRef>();
  const imports = new Map<string, Set<string>>();
  const need = (module: string, ...names: string[]) => {
    const set = imports.get(module) ?? imports.set(module, new Set()).get(module)!;
    names.forEach(n => set.add(n));
  };
  need(
    '@unworklet/core',
    'defineProcessor',
    'forSample',
    'audioOutput',
    'event',
    'state',
    'param',
    'f32',
    'bool',
    'select',
    'instantiate',
  );

  // Names bound to node results hold expressions, not cheap reads.
  const exprVars = new Set<string>();
  const isLeaf = (expr: string) => isLeafPattern(expr) && !exprVars.has(expr.split('.')[0]!);
  const typeOfOutput = (id: NodeId, port: PortId) =>
    catalog.output(node(id), port)?.type ?? 'signal';
  const convert = (expr: string, from: 'signal' | 'gate', to: 'signal' | 'gate') =>
    from === to ? expr : to === 'gate' ? `${expr}.gte(0.5)` : `select(${expr}, f32(1), f32(0))`;

  const voiceBinding = {
    gate: 'gate',
    retrigger: 'trigger',
    reset: 'clear.or(trigger)',
    clear: 'clear',
  } as const;
  const globalBinding = { retrigger: 'bool(false)', reset: 'reset', clear: 'reset' } as const;

  const inputExpr = (
    n: PatchNode,
    port: PortDef,
    scope: Scope,
    seen = new Set<PortId>(),
  ): string => {
    const edge = edgesInto(doc, n.id, port.id)[0];
    if (edge && live(edge.from.node)) {
      const ref = outputs.get(`${edge.from.node}.${edge.from.port}`);
      if (!ref)
        throw new Error(
          `internal: ${edge.from.node}.${edge.from.port} used before it was computed`,
        );
      const expr = convert(ref.expr, typeOfOutput(edge.from.node, edge.from.port), port.type);
      const resets = port.binding === 'reset' || port.binding === 'clear';
      return resets ? `${expr}.or(reset)` : expr;
    }
    if (port.fallback && !seen.has(port.fallback)) {
      const other = catalog.input(n, port.fallback);
      if (other) return inputExpr(n, other, scope, new Set([...seen, port.id]));
    }
    if (port.binding) {
      if (scope === 'voice') return voiceBinding[port.binding];
      if (port.binding !== 'gate') return globalBinding[port.binding];
    }
    if (!isParamInput(port, scope)) {
      const value = defaultValue(port);
      return port.type === 'gate' ? `bool(${Boolean(value)})` : `f32(${num(Number(value))})`;
    }
    return addParam(n, port);
  };

  /** Bind an output; materialize when it is read more than once and is not trivially cheap. */
  const bindOutput = (id: NodeId, port: PortId, expr: string, scope: Scope) => {
    const count = uses.get(`${id}.${port}`) ?? 0;
    if (count > 1 && !isLeaf(expr)) {
      const read = slot(typeOfOutput(id, port), scope);
      w.push(writeOf(read, expr));
      outputs.set(`${id}.${port}`, { expr: read });
    } else outputs.set(`${id}.${port}`, { expr });
  };

  const materializeInput = (expr: string, type: 'signal' | 'gate', scope: Scope) => {
    if (isLeaf(expr)) return expr;
    const read = slot(type, scope);
    w.push(writeOf(read, expr));
    return read;
  };

  // Codebox modules (top level).
  const codeboxLines: Record<NodeId, number> = {};
  const codeboxIds = [
    ...new Set(
      [...pre, ...voiceOrder, ...post]
        .filter(id => kind(id) === 'codebox')
        .map(id => boxOf.get(node(id).code ?? '') ?? id),
    ),
  ];
  const top = new Writer();
  const boxAudio = new Set<string>(),
    boxBytes = new Set<string>();
  for (const id of codeboxIds) {
    const inlined = inlineCodebox(id, node(id).code ?? '');
    issues.push(...inlined.issues);
    inlined.assets.audio.forEach(p => boxAudio.add(p));
    inlined.assets.bytes.forEach(p => boxBytes.add(p));
    top.push(`// ${id}: codebox`);
    top.push(`const ${jsName(id)}Box = (() => {`);
    codeboxLines[id] = top.line + 1;
    for (const line of inlined.lines) top.lines.push(line);
    top.push('})();');
  }
  if (hasErrors(issues)) return empty();

  // Assets: a den resident sample (bytes: a buffer) for each channel of each sampler's sound and of each audio asset a codebox reads,
  // loaded from the page in chunks through an event. A sampler's sound is not in the source, only how many frames its
  // resident holds: pointing it at a sound that fits never recompiles. Each chunk received is counted, and the count
  // goes back to the page once a block (kitAssetAck), so that it sends no more chunks than the event's ring holds.
  const assets: AssetSlot[] = [];
  const assetLines: string[] = [];
  const residents = new Map<string, { left: string; right: string }>();
  const capacityOf = (event: string, path: string) =>
    assetCapacity(options.assetFrames?.(event, path));
  const resident = (event: string, capacity: number, fresh?: string) => {
    need('@denaudio/den/sample', 'residentSample');
    need('@unworklet/core', 'CAPACITY_16', 'i32');
    assetLines.push(
      `const ${event} = instantiate(residentSample, { capacity: ${capacity}, sourceSampleRate: sampleRate, chunkCapacity: ${ASSET_CHUNK_FRAMES} }, { name: '${event}' });`,
      // A replacement holds only this slot's Sampler. The initial load has its own common start.
      `event<{ data: Float32Array; offset: number; batch: number }>({ from: 'main', name: '${event}', capacity: CAPACITY_16, payloadCapacity: ${ASSET_CHUNK_FRAMES * 4} }).onReceive(({ data, offset, batch }) => { ${event}.write(data, i32(offset)); kitAssetChunks.write(kitAssetChunks.read().add(1));${fresh ? ` ${fresh}.write(${fresh}.read().or(offset.lte(0))); ${fresh}_batch.write(batch);` : ''} });`,
    );
  };
  // A held gate retriggers when reset ends. Hold both channels of the same slot in reset until the
  // whole edit arrives. A late release from an earlier edit cannot start a newer, partial sound.
  const freshFlags = new Map<NodeId, string>();
  for (const id of [...pre, ...post, ...voiceOrder]) {
    const den = def(id).den;
    for (const key of Object.keys(den?.assets ?? {})) {
      const left = `kitAsset${assets.length}`;
      const fresh = `${left}_fresh`;
      const value = node(id).config[key];
      const capacity = capacityOf(left, typeof value === 'string' ? value : '');
      assetLines.push(
        `const ${fresh} = state.bool(false).named('${fresh}');`,
        `const ${fresh}_batch = state.f32(0).named('${fresh}_batch');`,
      );
      // Negative marks a partial transfer. No acknowledgement can make it playable.
      const hold = `${fresh}.read().or(${fresh}_batch.read().lt(0)).or(${fresh}_batch.read().gt(kitReady.read()))`;
      freshFlags.set(id, freshFlags.has(id) ? `${freshFlags.get(id)}.or(${hold})` : hold);
      assets.push({ event: left, kind: 'left', node: id, config: key, capacity });
      resident(left, capacity, fresh);
      const right = `kitAsset${assets.length}`;
      assets.push({ event: right, kind: 'right', node: id, config: key, capacity });
      resident(right, capacity, fresh);
      residents.set(`${id}.${key}`, { left, right });
    }
  }
  // A den block with assets plays one channel: one instance for each channel of its sounds.
  if (residents.size)
    assetLines.push(
      "const kitReady = state.f32(0).named('kit_readyAssets');",
      "event<{ batch: number }>({ from: 'main', name: 'kitAssetsReady' }).onReceive(({ batch }) => { kitReady.write(kitReady.read().max(batch)); });",
      // The live engine starts all held Samplers on the same sample, without resetting the rest of the patch.
      "const kitWaiting = state.bool(false).named('kit_waitForSamplers');",
      "const kitStart = state.bool(false).named('kit_startSamplers');",
      "event<{ value: number }>({ from: 'main', name: 'kitStartSamplers' }).onReceive(({ value }) => { kitWaiting.write(value.lte(0)); kitStart.write(value.gt(0)); });",
      "const kitStereo = (make: (channel: 'left' | 'right') => any) => { const left = make('left'), right = make('right'); return { tick: (...args: any[]) => ({ left: left.tick(...args), right: right.tick(...args) }) }; };",
    );
  if (boxAudio.size || boxBytes.size) need('@unworklet/core', 'f64', 'i32', 'f32', 'select');
  for (const path of [...boxAudio].sort()) {
    const left = `kitAsset${assets.length}`;
    const capacity = capacityOf(left, path);
    assets.push({ event: left, kind: 'left', path, capacity });
    resident(left, capacity);
    const right = `kitAsset${assets.length}`;
    assets.push({ event: right, kind: 'right', path, capacity });
    resident(right, capacity);
    assetLines.push(`kitAudio.set(${lit(path)}, [${left}, ${right}]);`);
  }
  // The chunk count comes first: the residents' events add to it.
  if (assets.length)
    assetLines.unshift(
      "const kitAssetChunks = state.i32(0).named('kitAssetChunks');",
      "const kitAssetAck = event<{ chunks: number }>({ to: 'main', name: 'kitAssetAck', capacity: CAPACITY_16 });",
    );
  for (const path of [...boxBytes].sort()) {
    const event = `kitAsset${assets.length}`;
    assets.push({ event, kind: 'bytes', path });
    need('@unworklet/core', 'CAPACITY_16', 'i32');
    assetLines.push(
      `const ${event} = { data: state.buffer.u8({ size: ${ASSET_BYTES} }).named('${event}'), length: state.i32(0).named('${event}_length') };`,
      `event<{ data: Uint8Array; length: number }>({ from: 'main', name: '${event}', capacity: CAPACITY_16, payloadCapacity: ${ASSET_BYTES} }).onReceive(({ data, length }) => { ${event}.data.copyFrom(data); ${event}.length.write(i32(length)); });`,
      `kitBytes.set(${lit(path)}, ${event});`,
    );
  }

  // Instances.
  const kitBlocks = new Set<string>();
  const instanceLines: string[] = [];
  const voiceInstances: string[] = [];
  const instanceExpr = (id: NodeId, name: string): string | null => {
    const d = def(id),
      n = node(id);
    if (d.kind === 'codebox')
      return `instantiate(${jsName(boxOf.get(n.code ?? '') ?? id)}Box, { sampleRate }, { name: ${name} })`;
    if (d.kind === 'block' && d.kit) {
      // den-kit's own block: its subgraph is written out once, above the processor.
      if (!kitBlocks.has(d.kit.name)) {
        kitBlocks.add(d.kit.name);
        for (const m of d.imports ?? []) need(m.module, ...m.names);
        top.push(`// ${d.title}: den-kit's own block`);
        for (const line of `const ${d.kit.name} = ${d.kit.source};`.split('\n'))
          top.lines.push(line);
      }
      const fields = Object.entries(catalog.config(n)).map(([k, v]) => `${k}: ${lit(v)}`);
      return `instantiate(${d.kit.name}, { ${['sampleRate', ...fields].join(', ')} }, { name: ${name} })`;
    }
    if (d.kind !== 'block' || !d.den) return null;
    need(d.den.module, d.den.export);
    const config = catalog.config(n);
    const mapped = d.den.mapConfig
      ? d.den.mapConfig(config)
      : Object.fromEntries((d.den.configKeys ?? Object.keys(config)).map(k => [k, config[k]]));
    const fields = [
      ...(d.den.sampleRate === false ? [] : ['sampleRate']),
      ...Object.entries(mapped).map(([k, v]) => `${k}: ${lit(v)}`),
      ...Object.entries(d.den.msToFrames ?? {}).map(
        ([key, field]) => `${field}: Math.round(${lit(config[key])} * sampleRate / 1000)`,
      ),
    ];
    const assetKeys = Object.entries(d.den.assets ?? {});
    if (!assetKeys.length)
      return `instantiate(${d.den.export}, { ${fields.join(', ')} }, { name: ${name} })`;
    const channelFields = assetKeys.map(
      ([key, denKey]) =>
        `${denKey}: { left: ${residents.get(`${id}.${key}`)!.left}, right: ${residents.get(`${id}.${key}`)!.right} }[channel]`,
    );
    return `kitStereo(channel => instantiate(${d.den.export}, { ${[...fields, ...channelFields].join(', ')} }, { name: ${name} + '_' + channel }))`;
  };
  // `at(id)` first, so a constructor error (den RangeError, codebox throw) names its node.
  for (const id of [...pre, ...post]) {
    const e = instanceExpr(id, lit(id));
    if (e) instanceLines.push(`${jsName(id)}: (at('${id}'), ${e}),`);
  }
  for (const id of voiceOrder) {
    const e = instanceExpr(id, `\`${id}_v\${n}\``);
    if (e) voiceInstances.push(`${jsName(id)}: (at('${id}'), ${e}),`);
  }

  // Widgets and Value-like leaves are known before emission.
  const preBind = (id: NodeId) => {
    const n = node(id),
      d = def(id);
    if (d.kind !== 'widget') return;
    for (const port of catalog.inputs(n)) addParam(n, port);
    if (n.type === 'ui.xy') {
      outputs.set(`${id}.x`, { expr: `${id}_x.at(i)` });
      outputs.set(`${id}.y`, { expr: `${id}_y.at(i)` });
    } else if (n.type === 'ui.toggle' || n.type === 'ui.button')
      outputs.set(`${id}.out`, { expr: `${id}_value.at(i).gte(0.5)` });
    else if (catalog.outputs(n).length) outputs.set(`${id}.out`, { expr: `${id}_value.at(i)` });
  };
  for (const id of [...pre, ...post]) preBind(id);

  const histories = { global: [] as NodeId[], voice: [] as NodeId[] };
  for (const id of [...pre, ...post, ...voiceOrder])
    if (kind(id) === 'history') histories[scopeOf(id)].push(id);
  const histSlot = new Map<NodeId, number>();
  for (const id of histories.global) histSlot.set(id, histG++);
  for (const id of histories.voice) histSlot.set(id, histV++);
  const histRef = (id: NodeId) =>
    scopeOf(id) === 'voice'
      ? `${histG} + n * ${Math.max(1, histV)} + ${histSlot.get(id)}`
      : `${histSlot.get(id)}`;

  // Use the gate the Sampler actually receives, including a signal converted to a gate.
  const samplerGates = new Map<NodeId, string>();
  const emitNode = (id: NodeId, scope: Scope, holder: string) => {
    const n = node(id),
      d = def(id);
    // Labels stay out of the source so renaming never recompiles.
    const start = () => w.push(`at('${id}'); // ${d.title}`);
    const inputsOf = () => catalog.inputs(n);
    switch (d.kind) {
      case 'widget':
      case 'comment':
      case 'voiceIn':
      case 'voiceMix':
      case 'history':
        return; // handled elsewhere
      case 'audioIn': {
        need('@unworklet/core', 'audioInput');
        outputs.set(`${id}.left`, { expr: 'input.ch(0).at(i)' });
        outputs.set(`${id}.right`, { expr: 'input.ch(1).at(i)' });
        return;
      }
      case 'out': {
        // The final mix is written once per sample (flushes |x| < 1e-30, i.e. below -600 dBFS)
        // and read back for both channels and the health check, instead of expanding it repeatedly.
        start();
        const [left, right] = inputsOf();
        const hasRight = edgesInto(doc, id, 'right').some(e => live(e.from.node));
        const l = slot('signal', 'global');
        w.push(writeOf(l, `select(reset, f32(0), ${inputExpr(n, left!, scope)})`));
        if (hasRight) {
          const r = slot('signal', 'global');
          w.push(writeOf(r, `select(reset, f32(0), ${inputExpr(n, right!, scope)})`));
          w.push(`const outL = ${l}, outR = ${r};`);
        } else w.push(`const outL = ${l}, outR = outL;`);
        return;
      }
      case 'prim': {
        start();
        const multi = multiplicity(id);
        const exprs: Record<PortId, string> = {};
        for (const port of inputsOf()) {
          let expr = inputExpr(n, port, scope);
          if (port.materialize || (multi[port.id] ?? 0) > 1)
            expr = materializeInput(expr, port.type, scope);
          exprs[port.id] = expr;
        }
        for (const m of d.imports ?? []) need(m.module, ...m.names);
        const result = d.prim!(exprs, n, { sampleRate: 'sampleRate' });
        const keys = Object.keys(result);
        exprVars.add(jsName(id));
        if (keys.length === 1) {
          const name = jsName(id);
          w.push(`const ${name} = ${result[keys[0]!]};`);
          bindOutput(id, keys[0]!, name, scope);
        } else {
          const name = jsName(id);
          w.push(`const ${name} = { ${keys.map(k => `${k}: ${result[k]}`).join(', ')} };`);
          for (const k of keys) bindOutput(id, k, `${name}.${k}`, scope);
        }
        return;
      }
      case 'block':
      case 'codebox': {
        start();
        const ports = new Map(inputsOf().map(p => [p.id, p]));
        const arg = (portId: PortId) => {
          const port = ports.get(portId)!;
          let expr = inputExpr(n, port, scope);
          if (portId === 'reset' && freshFlags.has(id))
            expr = `${expr}.or(${freshFlags.get(id)}).or(kitWaiting.read())`;
          if (portId === 'trigger' && freshFlags.has(id)) expr = `${expr}.or(kitStart.read())`;
          // A cleared voice starts cold: stateful blocks see silence on their audio inputs (den createInstrument).
          if (
            scope === 'voice' &&
            port.role === 'audio' &&
            d.kind === 'block' &&
            edgesInto(doc, id, portId).length
          )
            expr = `select(clear, f32(0), ${expr})`;
          // den ticks read their arguments several times internally; pass slots, never big expressions.
          const input = materializeInput(expr, port.type, scope);
          if (
            scope === 'voice' &&
            n.type === 'den.samplePlayer' &&
            portId === 'gate' &&
            Number(catalog.config(n).releaseMs) > 0
          )
            samplerGates.set(id, input);
          return input;
        };
        let call: string;
        if (d.kind === 'codebox') {
          const ins = (n.ports?.inputs ?? []).map(p => `${p.id}: ${arg(p.id)}`);
          call = `${holder}.${jsName(id)}.tick({ ${ins.join(', ')} })`;
        } else if (d.kit) {
          const ins = inputsOf().map(p => `${p.id}: ${arg(p.id)}`);
          call = `${holder}.${jsName(id)}.tick({ ${ins.join(', ')} })`;
        } else {
          const args = d.den!.call.args.map(a =>
            typeof a === 'string'
              ? arg(a)
              : `{ ${a.object.map(k => `${k}: ${arg(k)}`).join(', ')} }`,
          );
          call = `${holder}.${jsName(id)}.tick(${args.join(', ')})`;
        }
        const name = jsName(id);
        exprVars.add(name);
        w.push(`const ${name} = ${call};`);
        if (d.kind === 'codebox')
          for (const p of n.ports?.outputs ?? []) bindOutput(id, p.id, `${name}.${p.id}`, scope);
        else if (d.kit)
          for (const p of catalog.outputs(n)) bindOutput(id, p.id, `${name}.${p.id}`, scope);
        else if (typeof d.den!.call.returns === 'string')
          bindOutput(id, d.den!.call.returns, name, scope);
        else {
          const returns = Object.entries(d.den!.call.returns);
          // Fields a mean reads are written to slots once, so the mean does not expand them again.
          const meant = new Set(
            returns.flatMap(([port, field]) =>
              typeof field !== 'string' && uses.get(`${id}.${port}`) ? field : [],
            ),
          );
          const fields = new Map<string, string>();
          const fieldExpr = (field: string) => {
            if (!meant.has(field)) return `${name}.${field}`;
            if (!fields.has(field)) {
              const read = slot('signal', scope);
              w.push(writeOf(read, `${name}.${field}`));
              fields.set(field, read);
            }
            return fields.get(field)!;
          };
          for (const [port, field] of returns)
            bindOutput(
              id,
              port,
              typeof field === 'string'
                ? fieldExpr(field)
                : `${fieldExpr(field[0])}.add(${fieldExpr(field[1])}).mul(0.5)`,
              scope,
            );
        }
        return;
      }
    }
  };

  // History reads at scope start (copied to slots so later writes cannot be observed).
  const readHistories = (scope: Scope) => {
    for (const id of histories[scope]) {
      const read = slot('signal', scope);
      w.push(`at('${id}'); ${writeOf(read, `hist.read(${histRef(id)})`)} // History: last sample`);
      outputs.set(`${id}.out`, { expr: read });
    }
  };
  const writeHistories = (scope: Scope) => {
    for (const id of histories[scope]) {
      const n = node(id);
      w.push(
        `hist.write(${histRef(id)}, ${inputExpr(n, catalog.inputs(n)[0]!, scope)}); // History: store for next sample`,
      );
    }
  };

  // Body of forSample.
  w.indent(() =>
    w.indent(() =>
      w.indent(() => {
        w.push('const reset = panic.read();');
        readHistories('global');
        for (const id of pre) emitNode(id, 'global', 'blocks');
        if (voiceInNode) {
          for (const m of mixes) w.push(`let ${jsName(m)} = f32(0);`);
          w.push('policy.voices.forEach((voice, n) => {');
          w.indent(() => {
            const vid = voiceInNode.id;
            w.push(`at('${vid}'); // Voice In: den createInstrument voice controls`);
            if (voiceInstances.length) w.push('const p = parts[n];');
            w.push('const v = voice.read();');
            w.push(
              'voiceControls.write(n * 3, reset.or(rendered.read().and(live.read().not())).or(v.active.not()).or(cleared.read(n)));',
            );
            w.push('voiceControls.write(n * 3 + 1, v.gate.and(voiceControls.read(n * 3).not()));');
            w.push(
              'voiceControls.write(n * 3 + 2, voice.takeRetrigger().or(deferredRetrigger.read(n)));',
            );
            w.push('const clear = voiceControls.read(n * 3);');
            // Retrigger fade. voiceFade per voice: [position, gain, velocity, level].
            // Position 0 is idle; 1..fadeOut fades the old note out while the new one
            // waits (the voice keeps the old gate, note and velocity); then the voice
            // restarts and fades in over fadeOut+1..fadeOut+fadeIn. Only an audible voice
            // fades (level: a peak follower of what the voice sends to Voice Mix); a start
            // during the fade-in turns back from the current position, to a whole sample so
            // the fade-out still ends on fadeOut. Both fades follow a smoothstep curve, so
            // they add no corner of their own. voiceTake holds first whether this start takes
            // an audible voice, then whether the voice is fading out.
            if (fade)
              for (const line of [
                'voiceFade.write(n * 4, select(voiceFade.read(n * 4).gt(0).and(voiceFade.read(n * 4).lt(fadeOut + fadeIn)), voiceFade.read(n * 4).add(1), f32(0)));',
                'voiceFade.write(n * 4 + 3, select(clear, f32(0), voiceFade.read(n * 4 + 3).mul(fadeDecay)));',
                'voiceTake.write(n, voiceControls.read(n * 3 + 2).and(clear.not()).and(voiceFade.read(n * 4).gt(0).or(voiceFade.read(n * 4 + 3).gt(fadeAudible))));',
                'voiceFade.write(n * 4, select(clear, f32(0), select(voiceTake.read(n), select(voiceFade.read(n * 4).gt(fadeOut), f32(fadeOut + fadeOut * fadeOut / fadeIn).sub(voiceFade.read(n * 4).mul(fadeOut / fadeIn)).floor(), voiceFade.read(n * 4)).max(1), voiceFade.read(n * 4))));',
                'voiceControls.write(n * 3 + 2, voiceControls.read(n * 3 + 2).and(voiceTake.read(n).not()).or(voiceFade.read(n * 4).eq(fadeOut)));',
                'voiceFade.write(n * 4 + 1, select(voiceFade.read(n * 4).gt(fadeOut), voiceFade.read(n * 4).sub(fadeOut).div(fadeIn), f32(1).sub(voiceFade.read(n * 4).div(fadeOut))));',
                'voiceFade.write(n * 4 + 1, voiceFade.read(n * 4 + 1).mul(voiceFade.read(n * 4 + 1)).mul(f32(3).sub(voiceFade.read(n * 4 + 1).mul(2))));',
                'voiceTake.write(n, voiceFade.read(n * 4).gt(0).and(voiceFade.read(n * 4).lt(fadeOut)));',
                'voiceControls.write(n * 3 + 1, select(voiceTake.read(n), voiceGate.read(n), voiceControls.read(n * 3 + 1)));',
                'voiceGate.write(n, voiceControls.read(n * 3 + 1));',
                'voiceNote.write(n, select(voiceTake.read(n), voiceNote.read(n), v.note));',
                'voiceFade.write(n * 4 + 2, select(voiceTake.read(n), voiceFade.read(n * 4 + 2), v.velocity));',
              ])
                w.push(line);
            w.push(
              'const gate = voiceControls.read(n * 3 + 1), trigger = voiceControls.read(n * 3 + 2);',
            );
            w.push('deferredRetrigger.write(n, clear.and(trigger).and(v.active).and(v.gate));');
            const note = fade ? 'voiceNote.read(n)' : 'v.note';
            bindOutput(vid, 'pitch', `tuning.read(${note}.max(0))`, 'voice');
            bindOutput(vid, 'note', `f32(${note})`, 'voice');
            outputs.set(`${vid}.gate`, { expr: 'gate' });
            outputs.set(`${vid}.trigger`, { expr: 'trigger' });
            bindOutput(vid, 'velocity', fade ? 'voiceFade.read(n * 4 + 2)' : 'v.velocity', 'voice');
            readHistories('voice');
            for (const id of voiceOrder) if (id !== vid) emitNode(id, 'voice', 'p');
            let done: string | null = null;
            for (const m of mixes) {
              const mixNode = node(m);
              const [inPort, donePort] = catalog.inputs(mixNode);
              const hasIn = edgesInto(doc, m, 'in').some(e => live(e.from.node));
              w.push(`at('${m}'); // Voice Mix: sum active voices`);
              if (hasIn) {
                const input = materializeInput(
                  inputExpr(mixNode, inPort!, 'voice'),
                  'signal',
                  'voice',
                );
                w.push(
                  `${jsName(m)} = ${jsName(m)}.add(select(v.active.and(clear.not()), ${fade ? `${input}.mul(voiceFade.read(n * 4 + 1))` : input}, f32(0)));`,
                );
                if (fade)
                  w.push(
                    `voiceFade.write(n * 4 + 3, select(clear, f32(0), voiceFade.read(n * 4 + 3).max(${input}.abs())));`,
                  );
              }
              if (!done && edgesInto(doc, m, 'done').some(e => live(e.from.node)))
                done = inputExpr(mixNode, donePort!, 'voice');
            }
            writeHistories('voice');
            if (!done) {
              done = 'gate.not()';
              for (const [id, input] of samplerGates) {
                const name = jsName(id);
                const active = `${name}.left.active.or(${name}.right.active)`;
                if (input === 'gate') {
                  done += `.and(${active}.not())`;
                  continue;
                }
                // A routed gate can close later in this block (e.g. through History).
                // Wait for its first fade only. Holding a separate gate high or
                // opening it again after note-off must never keep the voice alive.
                const previous = slot('gate', 'voice');
                const waiting = slot('gate', 'voice');
                const tail = `${waiting}.and(${active}).and(${previous}.or(${input}.not()))`;
                w.push(writeOf(waiting, `clear.not().and(select(gate, ${input}, ${tail}))`));
                w.push(writeOf(previous, input));
                done += `.and(${waiting}.not().or(${input}))`;
              }
            }
            w.push(`completed.write(n, ${done});`);
            w.push('cleared.write(n, 0);');
          });
          w.push('});');
          for (const m of mixes) {
            exprVars.add(jsName(m));
            outputs.set(`${m}.out`, { expr: jsName(m) });
          }
        }
        for (const id of post) emitNode(id, 'global', 'blocks');
        writeHistories('global');
        if (outNode) {
          w.push('output.ch(0).at(i).write(outL);');
          w.push('output.ch(1).at(i).write(outR);');
          w.push('// Edge-triggered health report (NaN/Inf or runaway level).');
          w.push(
            'const bad = outL.eq(outL).not().or(outR.eq(outR).not()).or(outL.abs().gt(64)).or(outR.abs().gt(64));',
          );
          w.push('health.emitIf(bad.and(healthBad.read().not()), { code: 1 });');
          w.push('healthBad.write(bad);');
        }
        probeNodes.forEach((probe, channel) => {
          w.push(
            `probes.ch(${channel}).at(i).write(${inputExpr(probe, catalog.inputs(probe)[0]!, 'global')});`,
          );
        });
        w.push('panic.write(false);');
        if (freshFlags.size) w.push('kitStart.write(false);');
        for (const asset of assets)
          if (asset.kind === 'left' && asset.node) w.push(`${asset.event}_fresh.write(false);`);
        if (voiceInNode) {
          w.push('rendered.write(true);');
          w.push('live.write(true);');
        }
      }),
    ),
  );

  // ---- Assemble ---------------------------------------------------------------
  const sigSize = Math.max(1, globalF + capacity * voiceF),
    gatSize = Math.max(1, globalB + capacity * voiceB),
    histSize = Math.max(1, histG + capacity * histV);
  const body = w.lines.map(line =>
    line
      .replaceAll(VOICE_F, String(globalF))
      .replaceAll('__VFS__', String(Math.max(1, voiceF)))
      .replaceAll(VOICE_B, String(globalB))
      .replaceAll('__VBS__', String(Math.max(1, voiceB))),
  );
  if (histG + histV || codeboxIds.length) need('@unworklet/core', 'forIndex');
  const out = new Writer();
  out.push(
    `// Generated by den-kit from "${doc.name.replace(/[\r\n]/g, ' ')}". Edit the patch, not this file.`,
  );
  out.push(
    '// Conventions: one AudioParam per unconnected input (`node_port`); signals read more than',
  );
  out.push('// once are written once per sample to transient slots (sig/gat) and read back.');
  out.push("import * as core from '@unworklet/core';");
  if (voiceInNode) {
    need('@denaudio/den/voice-policy', 'voicePolicy');
    need('@unworklet/core', 'i32');
  }
  for (const [module, names] of [...imports].sort(([a], [b]) =>
    a === '@unworklet/core' ? -1 : b === '@unworklet/core' ? 1 : a.localeCompare(b),
  ))
    out.push(`import { ${[...names].sort().join(', ')} } from '${module}';`);
  out.push('');
  out.push("export const trace = { node: '' };");
  out.push('const at = (id: string) => { trace.node = id; };');
  if (boxAudio.size || boxBytes.size) {
    // The asset API codeboxes import: the processor fills these in before it builds the codeboxes.
    out.push('const kitAudio = new Map<string, any>();');
    out.push('const kitBytes = new Map<string, any>();');
    out.push('const assets = {');
    out.indent(() => {
      out.push('audio(path: string) {');
      out.indent(() => {
        out.push('const pair = kitAudio.get(path);');
        out.push(
          "if (!pair) throw new Error(`audio('${path}'): no such audio asset in this work.`);",
        );
        out.push('return {');
        out.indent(() => {
          out.push('length: () => pair[0].length(),');
          out.push('read: (channel: 0 | 1, position: any) => {');
          out.indent(() => {
            out.push(
              'const sample = pair[channel === 1 ? 1 : 0], p = f64(position), n = sample.length();',
            );
            out.push(
              'return select(p.gte(0).and(p.lt(f64(n))), sample.read(p, i32(0), n, false), f32(0));',
            );
          });
          out.push('},');
        });
        out.push('};');
      });
      out.push('},');
      out.push('bytes(path: string) {');
      out.indent(() => {
        out.push('const found = kitBytes.get(path);');
        out.push("if (!found) throw new Error(`bytes('${path}'): no such asset in this work.`);");
        out.push('return {');
        out.indent(() => {
          out.push('length: () => found.length.read(),');
          out.push('at: (index: any) => {');
          out.indent(() => {
            out.push('const i = i32(index);');
            out.push(
              'return select(i.gte(0).and(i.lt(found.length.read())), found.data.read(i), i32(0));',
            );
          });
          out.push('},');
        });
        out.push('};');
      });
      out.push('},');
    });
    out.push('};');
  }
  if (codeboxIds.length) {
    // The core API codeboxes import: what they declare through its `state` adds to `boxResets` how to write
    // its first value back, which is zeros for a buffer.
    out.push('const boxResets: Array<() => void> = [];');
    out.push('const resettable = (chain: any): any =>');
    out.indent(() => {
      out.push('Object.fromEntries(Object.entries<any>(chain).map(([key, member]) => {');
      out.indent(() => {
        out.push("if (typeof member !== 'function') return [key, resettable(member)];");
        out.push(
          "if (key === 'named' || key === 'expose') return [key, (option: any) => resettable(member(option))];",
        );
        out.push('return [key, (first: any) => {');
        out.indent(() => {
          out.push('const slot = member(first);');
          out.push('boxResets.push(() => {');
          out.indent(() => {
            out.push("if (typeof first !== 'object') slot.write(first);");
            out.push(
              'else if (slot.size >= 1) forIndex(Math.floor(slot.size), k => slot.write(k, 0));',
            );
          });
          out.push('});');
          out.push('return slot;');
        });
        out.push('}];');
      });
      out.push('}));');
    });
    out.push('const boxCore = { ...core, state: resettable(core.state) };');
  }
  const topOffset = out.line;
  for (const line of top.lines) out.lines.push(line);
  for (const [id, line] of Object.entries(codeboxLines)) codeboxLines[id] = line + topOffset;
  out.push('');
  out.push('export default defineProcessor(({ sampleRate }) => {');
  out.indent(() => {
    // This body runs again when the processor is compiled, and declares everything anew.
    if (codeboxIds.length) out.push('boxResets.length = 0;');
    if (outNode) out.push("const output = audioOutput({ channels: 2, name: 'main' });");
    if (audioIn) out.push("const input = audioInput({ channels: 2, name: 'main' });");
    if (probeNodes.length)
      out.push(`const probes = audioOutput({ channels: ${probeNodes.length}, name: 'probes' });`);
    out.push(
      "const panic = state.bool(false).expose({ name: 'kit_panic', snapshot: 'transient' });",
    );
    out.push("const health = event<{ code: number }>({ to: 'main', name: 'kitHealth' });");
    out.push(
      "const healthBad = state.bool(false).expose({ name: 'kit_healthBad', snapshot: 'transient' });",
    );
    out.push(
      "event<{ value: number }>({ from: 'main', name: 'kitCheckHealth' }).onReceive(() => healthBad.write(false));",
    );
    out.push(
      `const sig = state.buffer.f32({ size: ${sigSize} }).expose({ name: 'kit_sig', snapshot: 'transient' });`,
    );
    out.push(
      `const gat = state.buffer.bool({ size: ${gatSize} }).expose({ name: 'kit_gate', snapshot: 'transient' });`,
    );
    if (histG + histV)
      out.push(
        `const hist = state.buffer.f32({ size: ${histSize} }).expose({ name: 'kit_history', snapshot: 'transient' });`,
      );
    for (const p of params)
      out.push(
        // A control's min may be above its max; the AudioParam takes the values between them.
        `const ${p.name} = param.f32({ default: ${num(p.default)}, min: ${num(Math.min(p.min, p.max))}, max: ${num(Math.max(p.min, p.max))}, automationRate: 'a-rate' }).named('${p.name}');`,
      );
    if (voiceInNode) {
      const c = voiceInNode.config;
      const policyConfig =
        mode === 'mono'
          ? `{ mode: 'mono', capacity: 1, heldCapacity: ${Number(c.heldCapacity ?? 16)}, legato: ${Boolean(c.legato)} }`
          : `{ mode: 'poly', capacity: ${capacity}, heldCapacity: ${Number(c.heldCapacity ?? 16)} }`;
      out.push(`at('${voiceInNode.id}');`);
      out.push(`const policy = instantiate(voicePolicy, ${policyConfig}, { name: 'kit_voices' });`);
      out.push("const midi = event.midi({ from: 'main', name: 'midi' });");
      out.push("const rendered = state.bool(false).named('kit_rendered');");
      out.push(
        "const live = state.bool(false).expose({ name: 'kit_live', snapshot: 'transient' });",
      );
      out.push(
        "const voiceControls = state.buffer.bool({ size: 3 * policy.capacity }).expose({ name: 'kit_voiceControls', snapshot: 'transient' });",
      );
      out.push(
        "const deferredRetrigger = state.buffer.bool({ size: policy.capacity }).expose({ name: 'kit_deferredRetrigger', snapshot: 'transient' });",
      );
      if (fade) {
        out.push(
          "const voiceFade = state.buffer.f32({ size: 4 * policy.capacity }).expose({ name: 'kit_voiceFade', snapshot: 'transient' });",
        );
        out.push(
          "const voiceNote = state.buffer.i32({ size: policy.capacity }).expose({ name: 'kit_voiceNote', snapshot: 'transient' });",
        );
        out.push(
          "const voiceGate = state.buffer.bool({ size: policy.capacity }).expose({ name: 'kit_voiceGate', snapshot: 'transient' });",
        );
        out.push(
          "const voiceTake = state.buffer.bool({ size: policy.capacity }).expose({ name: 'kit_voiceTake', snapshot: 'transient' });",
        );
        out.push(
          `const fadeOut = Math.max(1, Math.round(${RETRIGGER_FADE.out} * sampleRate)), fadeIn = Math.max(1, Math.round(${RETRIGGER_FADE.in} * sampleRate));`,
        );
        out.push(
          `const fadeDecay = Math.exp(-1 / (${RETRIGGER_FADE.hold} * sampleRate)), fadeAudible = ${RETRIGGER_FADE.audible};`,
        );
      }
      out.push(
        "const completed = state.buffer.bool({ size: policy.capacity }).expose({ name: 'kit_completed', snapshot: 'transient' });",
      );
      out.push(
        "const cleared = state.buffer.bool({ size: policy.capacity }).expose({ name: 'kit_cleared', snapshot: 'transient' });",
      );
      out.push(
        "const tuning = state.buffer.f32({ size: 128 }).expose({ name: 'kit_tuning', snapshot: 'transient' });",
      );
      out.push("midi.onEvent('noteOn', e => policy.noteOn(e.note, e.channel, e.velocity));");
      out.push("midi.onEvent('noteOff', e => policy.noteOff(e.note, e.channel));");
      out.push("midi.onEvent('cc', e => {");
      out.indent(() => {
        out.push(
          'policy.voices.forEach((voice, n) => cleared.write(n, cleared.read(n).or(e.controller.eq(120).and(voice.read().channel.eq(e.channel)))));',
        );
        out.push('policy.allNotesOff(select(e.controller.eq(123), e.channel, i32(-1)));');
        out.push('policy.allSoundOff(select(e.controller.eq(120), e.channel, i32(-1)));');
      });
      out.push('});');
    }
    for (const line of assetLines) out.push(line);
    if (instanceLines.length) {
      out.push('const blocks = {');
      out.indent(() => instanceLines.forEach(line => out.push(line)));
      out.push('};');
    }
    if (voiceInstances.length) {
      out.push('const parts = policy.voices.map((_, n) => ({');
      out.indent(() => voiceInstances.forEach(line => out.push(line)));
      out.push('}));');
    }
    // Below the instances, because it writes to what the codeboxes declared.
    out.push("event<{ value: number }>({ from: 'main', name: 'reset' }).onReceive(() => {");
    out.indent(() => {
      out.push('panic.write(true);');
      if (histG + histV) out.push('forIndex(hist.size, k => hist.write(k, 0));');
      if (codeboxIds.length) out.push('boxResets.forEach(put => put());');
    });
    out.push('});');
    out.push('return { process() {');
    out.indent(() => {
      // The chunks that arrived for this block went into the residents before it: say how many.
      if (assets.some(a => a.kind !== 'bytes')) {
        out.push(
          'kitAssetAck.emitIf(kitAssetChunks.read().gt(0), { chunks: kitAssetChunks.read() });',
        );
        out.push('kitAssetChunks.write(0);');
      }
      if (voiceInNode)
        out.push(
          'for (let note = 0; note < 128; note++) tuning.write(note, 440 * 2 ** ((note - 69) / 12));',
        );
      out.push('forSample(i => {');
    });
    for (const line of body) out.lines.push(line);
    out.indent(() => {
      out.push('});');
      if (voiceInNode)
        out.push('policy.voices.forEach((voice, n) => voice.releaseFinished(completed.read(n)));');
    });
    out.push('} };');
  });
  out.push('});');
  out.push('');
  const source = out.lines.join('\n');
  return {
    source,
    hash: hashString(source),
    params,
    values,
    codeboxes: codeboxLines,
    probes: probeNodes.map((p, channel) => ({ node: p.id, channel })),
    voices: voiceInNode ? { node: voiceInNode.id, capacity, mode } : null,
    audioIn,
    issues: finish(issues),
    ...mapping,
    assets,
  };
}

/**
 * The AudioParam values of `generated` for a patch that differs from the one it
 * was made from only in knob values (no recompile): what the session sends when
 * a knob turns. Parts and copies are expanded again, so a knob that stands for
 * several AudioParams (each use of a part, each copy of a spread) reaches all of them.
 */
export function currentValues(
  doc: PatchDocument,
  catalog: Catalog,
  generated: Pick<Generated, 'params'>,
  options: FlattenOptions = {},
): Record<string, number> {
  const flat = flatten(doc, catalog, options).doc;
  const values: Record<string, number> = {};
  for (const p of generated.params) {
    const value = flat.nodes[p.node]?.values[p.port];
    values[p.name] = value === undefined ? p.default : Number(value);
  }
  return values;
}

/** The AudioParams of `generated` that take a new value at once instead of gliding to it. */
export function steppedParams(generated: Pick<Generated, 'params'>): string[] {
  return generated.params.filter(p => p.stepped).map(p => p.name);
}

/**
 * The asset each slot of `generated` holds now: a sampler's sound as its config
 * says, a codebox's asset by its path ('' for none). Pointing a sampler at
 * another sound changes only this, never the source.
 */
export function currentAssets(
  doc: PatchDocument,
  catalog: Catalog,
  generated: Pick<Generated, 'assets'>,
  options: FlattenOptions = {},
): Array<{ slot: AssetSlot; path: string }> {
  if (!generated.assets.length) return [];
  const flat = flatten(doc, catalog, options).doc;
  return generated.assets.map(slot => {
    if (slot.path !== undefined) return { slot, path: slot.path };
    const value = flat.nodes[slot.node ?? '']?.config[slot.config ?? ''];
    return { slot, path: typeof value === 'string' ? value : '' };
  });
}
