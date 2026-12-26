// Read Random directly through Voice Mix. Each time below is a 128-sample MIDI quantum.
import { renderOffline, type RenderOfflineConfig } from '@unworklet/offline';
import { beforeAll, expect, it } from 'vite-plus/test';
import { catalog } from '../../src/sound/blocks/index.ts';
import { generate } from '../../src/sound/codegen.ts';
import { evaluate } from '../../src/sound/compile/evaluate.ts';
import { applyIntents, type Intent } from '../../src/work/ops.ts';
import { parseDocument, serializeDocument } from '../../src/work/persistence.ts';
import { emptyDocument, type PatchDocument } from '../../src/work/schema.ts';
import { loadRegistry } from '../helpers/registry.ts';

let registry: Record<string, unknown>;
beforeAll(async () => {
  registry = await loadRegistry();
});

function instrument(
  mode: 'mono' | 'poly',
  trigger: 'trigger' | 'gate' | 'auto' = 'trigger',
  reset = false,
) {
  const connect = (node: string, port: string, target: string, input: string): Intent => ({
    op: 'connect',
    from: { node, port },
    to: { node: target, port: input },
  });
  const intents: Intent[] = [
    { op: 'addNode', node: { id: 'notes', type: 'kit.voiceIn', config: { mode, capacity: 4 } } },
    { op: 'addNode', node: { id: 'rand', type: 'den.randomModulator', config: { seed: 37 } } },
    { op: 'addNode', node: { id: 'mix', type: 'kit.voiceMix' } },
    { op: 'addNode', node: { id: 'out', type: 'kit.out' } },
    connect('rand', 'out', 'mix', 'in'),
    connect('mix', 'out', 'out', 'left'),
  ];
  if (trigger !== 'auto') intents.push(connect('notes', trigger, 'rand', 'trigger'));
  if (reset)
    intents.push(
      { op: 'addNode', node: { id: 'button', type: 'ui.button' } },
      connect('button', 'out', 'rand', 'reset'),
    );
  return applyIntents(emptyDocument(), intents, catalog).doc;
}

const midi = (at: number, payload: object) => ({
  name: 'midi',
  atSample: at * 128,
  payload: { channel: 0, ...payload },
});
const on = (at: number, note = 60) => midi(at, { type: 'noteOn', note, velocity: 100 });
const off = (at: number, note = 60) => midi(at, { type: 'noteOff', note, velocity: 0 });
const repeats = [on(0), off(2), on(5), off(7), on(10)];

async function play(doc: PatchDocument, options: Partial<RenderOfflineConfig> = {}) {
  const g = generate(doc, catalog);
  expect(g.issues.filter(i => i.severity === 'error')).toEqual([]);
  const { processor } = evaluate(g.source, registry);
  const result = await renderOffline(processor, {
    sampleRate: 48000,
    duration: 0.04,
    events: repeats,
    params: Object.fromEntries(Object.entries(g.values).map(([key, value]) => [key, [value]])),
    ...options,
  });
  expect(result.diagnostics.scrubbedSamples).toBe(0);
  const x = result.outputs.main![0]!;
  return { at: (quantum: number) => x[128 * quantum]!, x, state: result.state };
}

it.each(['mono', 'poly'] as const)(
  'continues the same sequence across rests in %s with or without a trigger cable',
  async mode => {
    const { at, x, state } = await play(instrument(mode));
    expect(at(4)).toBe(0);
    expect(new Set([at(0), at(5), at(10)]).size).toBe(3);
    expect(at(0)).toBe(at(1));
    expect((await play(instrument(mode, 'auto'))).x).toEqual(x);
    expect((await play(instrument(mode), { restore: state })).at(1)).toBe(at(0));
  },
);

it('gives each chord note a distinct value and repeats them after reopening', async () => {
  const doc = instrument('poly');
  const notes = [52, 57, 64, 71];
  const events = [...notes.map(n => on(0, n)), ...notes.map((n, i) => off(2 * i + 1, n))];
  const { at, x } = await play(doc, { events });
  // Release one key at a time. The drop in the sum isolates that voice.
  const values = notes.map((_, i) => (at(i * 2) - at(i * 2 + 2)).toFixed(4));
  expect(new Set(values).size).toBe(notes.length);
  const reopened = parseDocument(serializeDocument(doc), catalog);
  if (!reopened.ok) throw new Error(reopened.error);
  expect((await play(reopened.doc, { events })).x).toEqual(x);
});

it('starts over when All Sound Off silences its voice', async () => {
  const { at } = await play(instrument('mono'), {
    events: [
      on(0),
      off(2),
      on(5),
      midi(6, { type: 'cc', controller: 120, value: 0, channel: 1 }),
      midi(7, { type: 'cc', controller: 120, value: 0 }),
      on(10),
    ],
  });
  expect(at(5)).not.toBe(at(0));
  expect(at(6)).toBe(at(5));
  expect(at(8)).toBe(0);
  expect(at(10)).toBe(at(0));
});

it('resets on a button press between notes', async () => {
  const { at } = await play(instrument('mono', 'trigger', true), {
    params: { button_value: Array.from({ length: 128 * 10 }, (_, i) => Number(i === 128 * 9)) },
  });
  expect(at(5)).not.toBe(at(0));
  expect(at(10)).toBe(at(0));
});

it('still responds to panic with a cable on reset', async () => {
  const { at } = await play(instrument('mono', 'trigger', true), {
    messages: [{ name: 'reset', atQuantum: 9, payload: { value: 1 } }],
  });
  expect(at(5)).not.toBe(at(0));
  expect(at(10)).toBe(at(0));
});

it('advances every sample when a held gate drives trigger', async () => {
  const { x } = await play(instrument('mono', 'gate'));
  expect(new Set(x.subarray(0, 128)).size).toBe(128);
});
