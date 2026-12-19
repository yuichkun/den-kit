// What usage records say about a work, the sound and the AI in use, worked out from what
// den-kit holds (catalog.ts lists the records). Of a work only counts go into a record: how
// many modules, cables and controls it has and of which kinds, never how they are connected,
// their values or their names.
import type { AI, AIWay } from '../../host/ai.ts';
import { catalog } from '../../sound/blocks/index.ts';
import type { AudioFailure, EngineState } from '../../sound/audio-engine.ts';
import type { Generated } from '../../sound/codegen.ts';
import { ASSETS, isContent, isText } from '../../work/files.ts';
import type { Issue } from '../../work/issues.ts';
import type { PatchDocument } from '../../work/schema.ts';
import { CATEGORY_COUNTS, codeWord, modelWord, moduleWord, type Props } from './catalog.ts';

/** The counts of a work, and how many it has of each module type and each kind of screen element. */
export function workFacts(doc: PatchDocument): {
  state: Props<'work.state'>;
  modules: Props<'work.module'>[];
  elements: Props<'work.element'>[];
} {
  const state: Props<'work.state'> = {
    modules: 0,
    cables: Object.keys(doc.edges).length,
    codeboxes: 0,
    parts: Object.keys(doc.parts).length,
    elements: 0,
    controls: 0,
    assets: 0,
    bytes: 0,
    effect: false,
  };
  const types = new Map<string, number>();
  for (const node of Object.values(doc.nodes)) {
    const def = catalog.find(node.type);
    state.modules!++;
    if (def?.kind === 'codebox') state.codeboxes!++;
    if (def?.kind === 'widget') state.controls!++;
    if (def?.kind === 'audioIn') state.effect = true;
    if (def && def.category !== 'mine') {
      const key = CATEGORY_COUNTS[def.category];
      state[key] = (state[key] ?? 0) + 1;
    }
    const type = moduleWord(node.type);
    types.set(type, (types.get(type) ?? 0) + 1);
  }
  const kinds = new Map<Props<'work.element'>['kind'] & string, number>();
  for (const element of Object.values(doc.ui.elements)) {
    state.elements!++;
    kinds.set(element.kind, (kinds.get(element.kind) ?? 0) + 1);
  }
  for (const [path, file] of Object.entries(doc.files)) {
    if (path.startsWith(ASSETS)) state.assets!++;
    state.bytes! += isContent(file) ? file.bytes : isText(file) ? file.text.length : 0;
  }
  return {
    state,
    modules: [...types].map(([type, n]) => ({ type, n })),
    elements: [...kinds].map(([kind, n]) => ({ kind, n })),
  };
}

/** What `sound.compile` says of a compile that ended, or of a sound that could not be generated. */
export function compileFacts(
  doc: PatchDocument,
  generated: Pick<Generated, 'audioIn'>,
  result: NonNullable<Props<'sound.compile'>['result']>,
  issues: readonly Issue[],
  bytes?: number,
): Props<'sound.compile'> {
  const errors = issues.filter(issue => issue.severity === 'error');
  return {
    result,
    modules: Object.keys(doc.nodes).length,
    bytes,
    effect: generated.audioIn,
    issue: codeWord(errors[0]?.code),
    errors: errors.length,
    warnings: issues.filter(issue => issue.severity === 'warning').length,
  };
}

/** What `work.import` says of a work that was opened from a file: its size, and what was repaired in it. */
export function importFacts(
  doc: PatchDocument,
  bytes: number,
  report: readonly Issue[],
): Props<'work.import'> {
  const codes = new Map<string, number>();
  for (const issue of report) codes.set(issue.code, (codes.get(issue.code) ?? 0) + 1);
  const most = [...codes].sort((a, b) => b[1] - a[1])[0]?.[0];
  return {
    ok: true,
    bytes,
    modules: Object.keys(doc.nodes).length,
    repairs: report.length,
    repair: codeWord(most),
  };
}

/** What `audio.state` says of the sound's state: the rate and latency of the audio that runs, or why none does. */
export function audioFacts(
  state: EngineState,
  ctx: Pick<AudioContext, 'sampleRate' | 'baseLatency' | 'outputLatency'> | null,
  failure: AudioFailure | null,
): Props<'audio.state'> {
  if (state === 'running' && ctx) {
    const latency = (ctx.baseLatency || 0) + (ctx.outputLatency || 0);
    return {
      state,
      rate: ctx.sampleRate,
      ...(Number.isFinite(latency) ? { latency_ms: latency * 1000 } : {}),
    };
  }
  if (!failure) return { state };
  return {
    state,
    reason: failure.why,
    ...(failure.why === 'rate' ? { rate: failure.rate } : {}),
  };
}

/** The way the AI is reached, and the model, effort and speed in use, as records name them. */
export interface AIChoice {
  kind?: AIWay['kind'];
  route?: string;
  model?: string;
  effort?: string;
  speed?: string;
}

/** What is chosen now. */
export async function aiChoice(ai: AI | null): Promise<AIChoice> {
  if (!ai) return {};
  const inUse = async () => {
    const access = 'info' in ai.access ? await ai.access.info().catch(() => null) : null;
    return access?.ways.find(each => each.id === access.using);
  };
  const way = await inUse();
  const info = await ai.settings.info().catch(() => null);
  const settings = info?.settings;
  // The settings are the ones of the way in use when they were read. The person may have chosen another way
  // meanwhile, so the way is read again: the model is named only when the way is the same before and after.
  const same = !!settings && !!way && (await inUse())?.id === way.id;
  return {
    kind: way?.kind,
    route: codeWord(way?.id),
    ...(settings
      ? {
          model: modelWord(same ? way : null, settings.model),
          effort: codeWord(settings.effort),
          speed: codeWord(settings.speed || 'standard'),
        }
      : {}),
  };
}
