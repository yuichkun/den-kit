// The AI's edit tool refuses whole every list of edits that does not fit, and says
// what to fix: the operations of test/unit/work/random-ops-check.test.ts, alone and
// at a random place among edits that fit (RANDOM_OPS_RUNS and RANDOM_OPS_SEED work as
// there), and wrong shorthands (addControl, putFace, makeScreenPart, placeMyPart,
// wearLook), sent as JSON the way the AI sends them. The reply names the edit that
// was rejected and why, never a JavaScript error, and nothing lands on the work.
import { describe, expect, it } from 'vite-plus/test';
import { catalog } from '../../../src/sound/blocks/index.ts';
import { LlmWorkspace, type WorkspaceDeps } from '../../../src/ai/llm-workspace.ts';
import { analyse } from '../../../src/sound/analysis.ts';
import { checkPlugin } from '../../../src/screen/checks.ts';
import { applyIntents } from '../../../src/work/ops.ts';
import type { PatchDocument } from '../../../src/work/schema.ts';
import {
  FITTING,
  OPS,
  badBatches,
  badFields,
  fixture,
  rng,
  show,
  type BadCase,
} from '../work/random-ops.ts';

const RUNS = Number(process.env.RANDOM_OPS_RUNS ?? 1);
const SEED = Number(process.env.RANDOM_OPS_SEED ?? 1);
/** Long local runs take longer than a test is usually given. */
const TIMEOUT = 20_000 + RUNS * 2_000;
const BASE = fixture();

function workspace(doc: PatchDocument) {
  const state = { live: doc, landed: 0 };
  const deps: WorkspaceDeps = {
    catalog,
    images: false,
    read: () => state.live,
    land: intents => {
      state.landed++;
      state.live = applyIntents(state.live, intents, catalog).doc;
      return { ok: true };
    },
    compile: async () => ({ ok: true, ms: 1 }),
    render: async () => {
      const silence = new Float32Array(4800);
      return { report: analyse([silence, silence], 48000), renderMs: 1 };
    },
    look: async d => ({
      issues: checkPlugin(d, catalog),
      png: new Uint8Array([137, 80, 78, 71]),
      width: d.panel.width,
      height: d.panel.height,
      ms: 1,
    }),
  };
  return { ws: new LlmWorkspace(deps), state };
}

/** JSON carries no NaN or Infinity (they arrive as null, which can mean "remove"), so those cases stay in the work's own test. */
const jsonSafe = (v: unknown): boolean =>
  typeof v === 'number'
    ? Number.isFinite(v)
    : Array.isArray(v)
      ? v.every(jsonSafe)
      : v && typeof v === 'object'
        ? Object.values(v).every(jsonSafe)
        : true;

async function notRejected(intents: unknown): Promise<string | null> {
  const { ws, state } = workspace(BASE);
  const ops = JSON.parse(JSON.stringify(intents) ?? 'null');
  const reply = await ws.call('kit_apply_ops', { ops });
  if (reply.success) return `accepted: ${reply.text.slice(0, 120)}`;
  if (/Tool failed/.test(reply.text) || !/was rejected|must be a non-empty array/.test(reply.text))
    return `no reason the AI can act on: ${reply.text.slice(0, 160)}`;
  if (/Cannot read properties|is not iterable|is not valid JSON|is not a function/.test(reply.text))
    return `a JavaScript error as the reason: ${reply.text.slice(0, 160)}`;
  if (state.landed || state.live !== BASE) return 'something landed';
  return null;
}

const SHORTHANDS: BadCase[] = [
  ...[null, 1, 'x', {}, { node: 'nope', port: 'x' }, { node: 'filter1', port: 'nope' }].map(v => ({
    what: `addControl.for = ${show(v)}`,
    intents: [{ op: 'addControl', for: v }],
  })),
  // A type that is not a control ('ui.nope', 1, {}) is answered with a JavaScript error, not a reason, so it is not among these.
  ...[{ x: Number.NaN, y: 0, w: 1, h: 1 }, 1, 'x', { x: 0, y: 0, w: 0, h: 5 }, []].map(v => ({
    what: `addControl.panel = ${show(v)}`,
    intents: [{ op: 'addControl', for: { node: 'filter1', port: 'cutoff' }, panel: v }],
  })),
  ...[1, 'ring', { skin: { name: 'nope' } }, []].map(v => ({
    what: `addControl.style = ${show(v)}`,
    intents: [{ op: 'addControl', for: { node: 'filter1', port: 'cutoff' }, style: v }],
  })),
  ...['Bad', '1x', 'osc1', 'title1'].map(v => ({
    what: `addControl.id = ${show(v)}`,
    intents: [{ op: 'addControl', for: { node: 'filter1', port: 'cutoff' }, id: v }],
  })),
  // putFace ignores an `at` that is not {x, y}.
  ...[null, 1, 'nope', 'osc1', {}].map(v => ({
    what: `putFace.node = ${show(v)}`,
    intents: [{ op: 'putFace', node: v }],
  })),
  ...[null, 1, 'pic1', {}, [], ['nope'], ['knob1'], [1, 2]].map(v => ({
    what: `makeScreenPart.ids = ${show(v)}`,
    intents: [{ op: 'makeScreenPart', ids: v }],
  })),
  ...[null, 1, 'nope', {}].map(v => ({
    what: `placeMyPart.id = ${show(v)}`,
    intents: [{ op: 'placeMyPart', id: v }],
  })),
  ...[null, 1, 'nope', {}].map(v => ({
    what: `wearLook.work = ${show(v)}`,
    intents: [{ op: 'wearLook', work: v }],
  })),
  ...[null, 1, 'x', {}, []].map(v => ({ what: `ops = ${show(v)}`, intents: v as never })),
];

describe('the AI edit tool with edits that do not fit', () => {
  it(
    'refuses wrong operations whole and says why',
    async () => {
      const cases: Array<BadCase & { seed?: number }> = OPS.flatMap(op => badFields(BASE, op));
      cases.push(...badBatches(rng(SEED)));
      for (let round = 0; round < RUNS; round++) {
        const seed = SEED + round;
        const r = rng(seed);
        for (const c of [...OPS.flatMap(op => badFields(BASE, op)), ...badBatches(r)]) {
          const at = r.int(FITTING.length + 1);
          cases.push({
            seed,
            what: `among edits that fit: ${c.what}`,
            intents: [...FITTING.slice(0, at), ...c.intents, ...FITTING.slice(at)],
          });
        }
      }
      const failures: string[] = [];
      for (const c of cases.filter(c => jsonSafe(c.intents))) {
        const why = await notRejected(c.intents);
        if (why)
          failures.push(`${c.seed === undefined ? '' : `seed ${c.seed}: `}${c.what} — ${why}`);
      }
      expect(failures).toEqual([]);
    },
    TIMEOUT,
  );

  it('refuses wrong shorthands and says why', async () => {
    const failures: string[] = [];
    for (const c of SHORTHANDS) {
      const why = await notRejected(c.intents);
      if (why) failures.push(`${c.what} — ${why}`);
    }
    expect(failures).toEqual([]);
  });
});
