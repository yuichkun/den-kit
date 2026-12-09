// Every operation that does not fit the work is refused as a whole (principle 3):
// every type with each of its fields gone wrong (an id nothing has, a value of
// another type, out of range, NaN or Infinity, huge text and lists), alone and at a
// random place among edits that fit, and lists that go wrong only together (a cable
// to itself, round a loop or across a part's edge, a module used after it is
// removed, the same new id twice). Each must be refused with a reason, leave the
// work and its history as they were, and never throw. The places come from fixed
// seeds; RANDOM_OPS_RUNS=<n> tries n rounds of places and RANDOM_OPS_SEED another
// start, and a failure names the seed that made it.
import { describe, expect, it } from 'vite-plus/test';
import { catalog } from '../../../src/sound/blocks/index.ts';
import { History, commit } from '../../../src/work/history.ts';
import { OpError, type Intent } from '../../../src/work/ops.ts';
import type { PatchDocument } from '../../../src/work/schema.ts';
import {
  FITTING,
  OPS,
  SPECS,
  badBatches,
  badFields,
  fixture,
  rng,
  type BadCase,
  type Rng,
} from './random-ops.ts';

const RUNS = Number(process.env.RANDOM_OPS_RUNS ?? 4);
const SEED = Number(process.env.RANDOM_OPS_SEED ?? 1);
/** Long local runs take longer than a test is usually given. */
const TIMEOUT = 20_000 + RUNS * 500;
/** A JavaScript error passed on as the reason. */
const JS_ERROR =
  /Cannot read properties|is not iterable|is not valid JSON|is not a function|is not defined|Maximum call stack/;

const BASE = fixture();

/** A history with a step to undo and a step to redo, at the fixture. */
function history(): { doc: PatchDocument; history: History } {
  const h = new History();
  const a = commit(h, BASE, [{ op: 'setName', name: 'A' }], catalog);
  if (!a.ok) throw a.error;
  const b = commit(h, a.doc, [{ op: 'setName', name: 'B' }], catalog);
  if (!b.ok) throw b.error;
  const undone = h.undo(b.doc);
  if (!undone || 'error' in undone) throw new Error('could not set up the history');
  return { doc: undone.doc, history: h };
}

/** Why committing these intents was not a clean refusal; null when it was. */
function notRefused(intents: unknown[]): string | null {
  const { doc, history: h } = history();
  const before = JSON.stringify(doc);
  const steps = [h.size, h.canUndo, h.canRedo];
  let result;
  try {
    result = commit(h, doc, intents as Intent[], catalog);
  } catch (error) {
    return `threw ${String(error)}`;
  }
  if (result.ok) return `accepted: ${JSON.stringify(result.ops).slice(0, 160)}`;
  const { error } = result;
  if (!(error instanceof OpError)) return 'refused without an OpError';
  if (!error.message || error.code === 'internal' || JS_ERROR.test(error.message))
    return `refused without a reason: (${error.code}) ${error.message.slice(0, 160)}`;
  if (JSON.stringify(doc) !== before) return 'the work changed';
  if (JSON.stringify([h.size, h.canUndo, h.canRedo]) !== JSON.stringify(steps))
    return 'the history changed';
  return null;
}

/** Some of the fitting edits, in a random order, with `bad` at a random place among them. */
function among(r: Rng, bad: unknown[]): unknown[] {
  const fitting = FITTING.filter(() => r.next() < 0.7).sort(() => r.next() - 0.5);
  const at = r.int(fitting.length + 1);
  return [...fitting.slice(0, at), ...bad, ...fitting.slice(at)];
}

type Case = BadCase & { seed?: number };
const failures = (cases: Case[]) =>
  cases.flatMap(c => {
    const why = notRefused(c.intents);
    return why ? [`${c.seed === undefined ? '' : `seed ${c.seed}: `}${c.what} — ${why}`] : [];
  });

describe('operations that do not fit', () => {
  it.each(OPS)(
    '%s: each wrong field is refused whole, alone and among edits that fit',
    op => {
      const cases: Case[] = badFields(BASE, op);
      for (let round = 0; round < RUNS; round++) {
        const seed = SEED + round * 1009 + OPS.indexOf(op);
        const r = rng(seed);
        for (const c of badFields(BASE, op))
          cases.push({
            seed,
            what: `among edits that fit: ${c.what}`,
            intents: among(r, c.intents),
          });
      }
      expect(failures(cases)).toEqual([]);
    },
    TIMEOUT,
  );

  it(
    'lists that go wrong only together are refused whole',
    () => {
      const cases: Case[] = badBatches(rng(SEED));
      for (let round = 0; round < RUNS * 4; round++) {
        const seed = SEED + round;
        const r = rng(seed);
        for (const c of badBatches(r))
          cases.push({
            seed,
            what: `among edits that fit: ${c.what}`,
            intents: among(r, c.intents),
          });
      }
      expect(failures(cases)).toEqual([]);
    },
    TIMEOUT,
  );

  it('each operation changes the work when no field is wrong', () => {
    // Otherwise every case of a type would be refused for the wrong reason.
    for (const op of OPS) {
      const { doc, history: h } = history();
      const result = commit(h, doc, [SPECS[op].ok(doc)], catalog);
      expect(result.ok && result.ops.length > 0, op).toBe(true);
    }
    const { doc, history: h } = history();
    expect(commit(h, doc, FITTING, catalog).ok).toBe(true);
  });
});
