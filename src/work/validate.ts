// Semantic validation of a whole patch. Ops already refuse most bad edits; this
// catches what can only be judged globally (scope, missing output, duplicates
// after import) and produces messages that both people and AI can act on.
import { checkConfigValue, checkPortValue, type Catalog } from './catalog.ts';
import { assetReadLines } from './codebox-assets.ts';
import { COST_LIMITS, estimateCost, formatCpu, type Cost } from './cost.ts';
import { delayTimingIssue } from './delay-timing.ts';
import type { Issue } from './issues.ts';
import { flatten, mapAnalysis, mapIssue, type FlattenOptions, type Flattened } from './parts.ts';
import { analyze, type Analysis } from './scope.ts';
import type { PatchDocument, PortRef } from './schema.ts';

export const LIMITS = { voices: 16, heldNotes: 128 } as const;

export interface Validation {
  issues: Issue[];
  /** On the patch as drawn (a part counts as one node). */
  analysis: Analysis;
  /** The patch with its parts expanded, and how its ids map back. */
  flat: Flattened;
  /** The analysis of the expanded patch (what code generation uses). */
  flatAnalysis: Analysis;
  /** What the patch costs to run (estimated from what it expands into). */
  cost: Cost;
}

/** Check a patch. Parts are expanded first; what is found inside them is reported on the part (with the path inside). */
export function validate(
  doc: PatchDocument,
  catalog: Catalog,
  options: FlattenOptions = {},
): Validation {
  const flat = flatten(doc, catalog, options);
  const { issues, analysis } = validateGraph(flat, catalog);
  // How big a patch may be is a matter of weight (what it expands into), not of how many boxes are drawn.
  const cost = estimateCost(flat.doc, catalog, analysis, flat.origin);
  const weight = weightIssues(doc, cost);
  if (!flat.expanded)
    return { issues: [...issues, ...weight], analysis, flat, flatAnalysis: analysis, cost };
  const seen = new Set<string>();
  const mapped = [...flat.issues, ...issues.map(i => mapIssue(i, flat))].filter(i => {
    const key = `${i.severity}|${i.code}|${i.node ?? ''}|${i.port ?? ''}|${i.message}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  return {
    issues: [...mapped, ...weight],
    analysis: mapAnalysis(analysis, flat),
    flat,
    flatAnalysis: analysis,
    cost,
  };
}

/** Too big to build (an error), or likely to stutter (a warning), with what weighs most. */
function weightIssues(doc: PatchDocument, cost: Cost): Issue[] {
  const top = Object.entries(cost.byNode)
    .filter(([id]) => doc.nodes[id] && doc.nodes[id]!.inside === undefined)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 3)
    .filter(([, cpu]) => cpu >= 0.01)
    .map(
      ([id, cpu]) =>
        `${id}${(doc.nodes[id]!.count ?? 1) > 1 ? ` ×${doc.nodes[id]!.count}` : ''} ${formatCpu(cpu).replace(' CPU', '')}`,
    );
  const most = top.length ? ` Most of it: ${top.join(', ')}.` : '';
  if (cost.kB > COST_LIMITS.maxKB)
    return [
      {
        severity: 'error',
        code: 'too-big',
        message: `With its parts and copies expanded the program would be about ${Math.round(cost.kB)} kB; the limit in this PoC is ${COST_LIMITS.maxKB} kB (bigger takes too long to build and cannot run in time).${most} Use fewer copies, fewer voices or smaller parts.`,
      },
    ];
  if (cost.cpu > COST_LIMITS.warnCpu)
    return [
      {
        severity: 'warning',
        code: 'heavy',
        message: `Estimated ${formatCpu(cost.cpu)} of one core, so it may stutter.${most} (Measured on a cloud machine; a recent Mac is usually faster.) Fewer copies, fewer voices or smaller parts make it lighter.`,
      },
    ];
  return [];
}

/** For a path the work lacks, the asset it most likely means (case, a missing "assets/", another folder), as a sentence. */
function nearAsset(path: string, doc: PatchDocument): string {
  const assets = Object.keys(doc.files)
    .filter(p => p.startsWith('assets/'))
    .sort();
  const full = (path.startsWith('assets/') ? path : `assets/${path}`).toLowerCase();
  const name = (p: string) => p.slice(p.lastIndexOf('/') + 1).toLowerCase();
  const near =
    assets.find(p => p.toLowerCase() === full) ?? assets.find(p => name(p) === name(full));
  return near ? ` Did you mean "${near}"?` : '';
}

function validateGraph(
  { doc, soloDone }: Flattened,
  catalog: Catalog,
): { issues: Issue[]; analysis: Analysis } {
  const issues: Issue[] = [];
  const nodes = Object.values(doc.nodes).sort((a, b) => a.id.localeCompare(b.id));

  const counts = new Map<string, number>();
  for (const node of nodes) {
    const def = catalog.find(node.type);
    if (!def) {
      issues.push({
        severity: 'error',
        code: 'unknown-type',
        node: node.id,
        message: `Unknown node type "${node.type}" (missing block). It is kept but cannot be compiled.`,
      });
      continue;
    }
    counts.set(node.type, (counts.get(node.type) ?? 0) + 1);
    for (const c of def.config) {
      if (!Object.hasOwn(node.config, c.id)) continue;
      const value = node.config[c.id];
      const reason = checkConfigValue(c, value);
      if (reason)
        issues.push({ severity: 'error', code: 'bad-config', node: node.id, message: reason });
      else if (c.kind === 'asset' && typeof value === 'string' && value && !doc.files[value])
        issues.push({
          severity: 'warning',
          code: 'missing-asset',
          node: node.id,
          message: `${node.id}'s ${c.id} is "${value}", which is not in the work, so it plays nothing.${nearAsset(value, doc)}`,
        });
    }
    if (def.kind === 'codebox')
      for (const [path, line] of assetReadLines(node.code ?? ''))
        if (!doc.files[path])
          issues.push({
            severity: 'warning',
            code: 'missing-asset',
            node: node.id,
            line,
            message: `${node.id} reads "${path}", which is not in the work, so it reads nothing.${nearAsset(path, doc)}`,
          });
    for (const port of catalog.inputs(node)) {
      if (!Object.hasOwn(node.values, port.id)) continue;
      const reason = checkPortValue(port, node.values[port.id]);
      if (reason)
        issues.push({
          severity: 'error',
          code: 'bad-value',
          node: node.id,
          port: port.id,
          message: reason,
        });
    }
    if (def.kind === 'codebox' && !(node.code ?? '').trim())
      issues.push({
        severity: 'error',
        code: 'codebox-empty',
        node: node.id,
        message: 'Codebox has no code yet.',
      });
    if (node.type === 'kit.voiceIn') {
      // The voices the sound runs (codegen): mono always one, whatever capacity is kept from poly.
      const capacity = node.config.mode === 'mono' ? 1 : Number(node.config.capacity ?? 4),
        held = Number(node.config.heldCapacity ?? 16);
      if (held < capacity)
        issues.push({
          severity: 'error',
          code: 'bad-config',
          node: node.id,
          message: 'heldCapacity must be at least capacity.',
        });
    }
  }
  for (const def of catalog.list())
    if (def.singleton && (counts.get(def.type) ?? 0) > 1)
      issues.push({
        severity: 'error',
        code: 'duplicate-singleton',
        message: `Only one ${def.title} is allowed per patch.`,
      });

  const drivers = new Map<string, PortRef>();
  for (const edge of Object.values(doc.edges).sort((a, b) => a.id.localeCompare(b.id))) {
    const from = doc.nodes[edge.from.node],
      to = doc.nodes[edge.to.node];
    if (!from || !to) {
      issues.push({
        severity: 'error',
        code: 'dangling-edge',
        edge: edge.id,
        message: `Cable ${edge.id} refers to a missing node.`,
      });
      continue;
    }
    if (catalog.has(from.type) && !catalog.output(from, edge.from.port))
      issues.push({
        severity: 'error',
        code: 'unknown-port',
        edge: edge.id,
        node: from.id,
        port: edge.from.port,
        message: `${from.id} has no output "${edge.from.port}".`,
      });
    if (catalog.has(to.type) && !catalog.input(to, edge.to.port))
      issues.push({
        severity: 'error',
        code: 'unknown-port',
        edge: edge.id,
        node: to.id,
        port: edge.to.port,
        message: `${to.id} has no input "${edge.to.port}".`,
      });
    const key = `${edge.to.node}.${edge.to.port}`;
    if (drivers.has(key))
      issues.push({
        severity: 'error',
        code: 'multiple-drivers',
        edge: edge.id,
        node: to.id,
        port: edge.to.port,
        message: `${key} has more than one cable; use a Mix or Add node.`,
      });
    drivers.set(key, edge.from);
  }

  const analysis = analyze(doc, catalog, soloDone?.values());
  issues.push(...analysis.issues);

  const outs = nodes.filter(n => n.type === 'kit.out');
  if (!outs.length && nodes.some(n => catalog.find(n.type)?.kind !== 'comment'))
    issues.push({
      severity: 'warning',
      code: 'no-output',
      message: 'Nothing is connected to an Out node, so the patch is silent.',
    });
  for (const out of outs)
    if (!Object.values(doc.edges).some(e => e.to.node === out.id))
      issues.push({
        severity: 'warning',
        code: 'out-unconnected',
        node: out.id,
        message: 'Out has no input.',
      });
  const mixes = nodes.filter(n => n.type === 'kit.voiceMix');
  // Live Voice Mix modules share one voice lifetime.
  const explicitDone =
    soloDone?.size || mixes.some(mix => analysis.live.has(mix.id) && drivers.has(`${mix.id}.done`));
  for (const mix of mixes) {
    if (!Object.values(doc.edges).some(e => e.to.node === mix.id && e.to.port === 'in'))
      issues.push({
        severity: 'warning',
        code: 'mix-unconnected',
        node: mix.id,
        port: 'in',
        message: 'Voice Mix has no input.',
      });
    if (!explicitDone && analysis.live.has(mix.id))
      issues.push({
        severity: 'info',
        code: 'mix-done-default',
        node: mix.id,
        port: 'done',
        message:
          'With "done" unconnected, voices end at note-off after any Samplers gated by the note finish releasing. Connect the amp envelope\'s done to let its release ring.',
      });
  }
  for (const node of nodes) {
    const def = catalog.find(node.type);
    if (def?.kind === 'block') {
      const timing = delayTimingIssue(node, doc, catalog, drivers);
      if (timing) issues.push(timing);
    }
    if (!def || def.kind === 'comment' || def.kind === 'widget' || analysis.live.has(node.id))
      continue;
    issues.push({
      severity: 'info',
      code: 'not-live',
      node: node.id,
      message: `${node.id} does not reach an output and is skipped.`,
    });
  }
  return { issues, analysis };
}
