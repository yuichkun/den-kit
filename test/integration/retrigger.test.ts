// A note that takes a voice that is still sounding (a mono retrigger, a stolen poly
// voice) must not cut the old sound to zero in one sample, and must still start as
// sharply as before. Measured on the rendered sound: the largest step between samples
// (and the second difference, for smooth tones) around the moment the voice is taken,
// against the same measure while the voice plays undisturbed.
import { beforeAll, describe, expect, it } from 'vite-plus/test';
import { renderOffline } from '@unworklet/offline';
import { catalog } from '../../src/sound/blocks/index.ts';
import { generate, RETRIGGER_FADE } from '../../src/sound/codegen.ts';
import { evaluate } from '../../src/sound/compile/evaluate.ts';
import { WORKS } from '../../src/screen/showcase/index.ts';
import { applyIntents, type Intent } from '../../src/work/ops.ts';
import { emptyDocument, type PatchDocument } from '../../src/work/schema.ts';
import { starter } from '../../src/work/starters.ts';
import { loadRegistry } from '../helpers/registry.ts';

let registry: Record<string, unknown>;
beforeAll(async () => {
  registry = await loadRegistry();
});

const SR = 48000;
/** MIDI is applied at render-quantum boundaries: the sample where an event at `t` s acts. */
const quantum = (t: number) => Math.floor(Math.round(t * SR) / 128) * 128;
const midi = (t: number, type: 'noteOn' | 'noteOff', note: number, velocity = 100) => ({
  name: 'midi',
  atSample: Math.round(t * SR),
  payload: { type, note, velocity: type === 'noteOn' ? velocity : 0, channel: 0 },
});

async function render(doc: PatchDocument, events: ReturnType<typeof midi>[], seconds: number) {
  const g = generate(doc, catalog);
  expect(g.issues.filter(i => i.severity === 'error')).toEqual([]);
  const { processor } = evaluate(g.source, registry);
  const result = await renderOffline(processor, {
    sampleRate: SR,
    duration: seconds,
    events,
    params: Object.fromEntries(Object.entries(g.values).map(([k, v]) => [k, [v]])),
  });
  expect(result.diagnostics.scrubbedSamples).toBe(0);
  return result.outputs.main![0]!;
}

const edit = (doc: PatchDocument, intents: Intent[]) => applyIntents(doc, intents, catalog).doc;
const values = (list: Array<[string, string, number]>): Intent[] =>
  list.map(([node, port, value]) => ({ op: 'setValue', node, port, value }));

/** Largest |x[i] - x[i-1]| and |x[i] - 2x[i-1] + x[i-2]| for i in [from, to). */
function steps(x: Float32Array, from: number, to: number) {
  let first = 0,
    second = 0;
  for (let i = Math.max(2, from); i < to; i++) {
    first = Math.max(first, Math.abs(x[i]! - x[i - 1]!));
    second = Math.max(second, Math.abs(x[i]! - 2 * x[i - 1]! + x[i - 2]!));
  }
  return { first, second };
}
/** Samples from `from` until |x| first reaches `fraction` of the peak in the next 30 ms. */
function rise(x: Float32Array, from: number, fraction = 0.9) {
  let peak = 0;
  for (let i = from; i < from + 0.03 * SR; i++) peak = Math.max(peak, Math.abs(x[i]!));
  for (let i = from; i < from + 0.03 * SR; i++)
    if (Math.abs(x[i]!) >= fraction * peak) return i - from;
  return Infinity;
}
const fadeOut = Math.round(RETRIGGER_FADE.out * SR);
/** From just before the voice is taken until the new note has restarted and faded in. */
const around = (at: number) =>
  [at - 64, at + fadeOut + Math.round(RETRIGGER_FADE.in * SR) + 256] as const;
/** The steps of the old note before, and of the new note after, the voice is taken (100 ms each). */
function playing(x: Float32Array, at: number) {
  const before = steps(x, at - 4800, at),
    after = steps(x, around(at)[1], around(at)[1] + 4800);
  return {
    first: Math.max(before.first, after.first),
    second: Math.max(before.second, after.second),
  };
}

describe('a note that takes a sounding voice', () => {
  it('mono retrigger (Percussion as it comes): no cut to zero, the same attack', async () => {
    const t = 0.07;
    const x = await render(
      starter('percussion', catalog),
      [
        midi(0.01, 'noteOn', 48),
        midi(t, 'noteOff', 48),
        midi(t, 'noteOn', 48),
        midi(0.3, 'noteOff', 48),
      ],
      0.4,
    );
    const at = quantum(t);
    const playing = steps(x, quantum(0.01) + 64, at);
    const taken = steps(x, ...around(at));
    // Without the fade the old note fell from 0.06 to 0 in one sample (7x the playing step).
    expect(Math.abs(x[at - 1]!)).toBeGreaterThan(0.03);
    expect(taken.first).toBeLessThanOrEqual(playing.first * 1.25);
    // The new hit restarts after the fade-out and rises as fast as the first hit did.
    const first = rise(x, quantum(0.01));
    const again = rise(x, at + fadeOut);
    expect(again).toBeLessThanOrEqual(first + Math.round(RETRIGGER_FADE.in * SR));
  });

  it('a quiet voice is taken at once, sample for sample as before', async () => {
    // The hit has died away (below the audible level) by the time it is played again.
    const doc = starter('percussion', catalog);
    const x = await render(
      doc,
      [
        midi(0.01, 'noteOn', 48),
        midi(0.03, 'noteOff', 48),
        midi(1.2, 'noteOn', 48),
        midi(1.3, 'noteOff', 48),
      ],
      1.4,
    );
    expect(rise(x, quantum(1.2))).toBe(rise(x, quantum(0.01)));
  });

  it('mono, legato off (Bass): holding one note and playing another', async () => {
    const doc = edit(starter('bass', catalog), [
      { op: 'setConfig', node: 'voice1', key: 'legato', value: false },
      { op: 'setConfig', node: 'osc1', key: 'waveform', value: 'sine' },
    ]);
    const t = 0.5;
    const x = await render(
      doc,
      [
        midi(0.01, 'noteOn', 48),
        midi(t, 'noteOn', 55),
        midi(0.8, 'noteOff', 55),
        midi(0.8, 'noteOff', 48),
      ],
      1,
    );
    const at = quantum(t);
    const taken = steps(x, ...around(at));
    // Without the fade: 0.044, 40 times the playing step.
    expect(taken.first).toBeLessThanOrEqual(playing(x, at).first * 1.25);
  });

  it.each([
    { name: 'Bass', patch: () => starter('bass', catalog), soft: 40, hard: 112 },
    {
      name: 'Contour',
      patch: () => WORKS.find(w => w.id === 'acid')!.build(catalog),
      soft: 1,
      hard: 2,
    },
  ])(
    '$name: a legato change in velocity is smooth in both directions',
    async ({ patch, soft, hard }) => {
      const events = [
        midi(0.01, 'noteOn', 40, soft),
        midi(0.5, 'noteOn', 47, hard),
        midi(0.8, 'noteOff', 47),
      ];
      const doc = patch();
      const x = await render(doc, events, 1);
      const direct = await render(
        edit(doc, [{ op: 'setConfig', node: 'voice1', key: 'fade', value: false }]),
        events,
        1,
      );
      for (const at of [quantum(0.5), quantum(0.8)]) {
        const normal = playing(x, at).first;
        expect(normal).toBeGreaterThan(0);
        expect(steps(x, ...around(at)).first).toBeLessThanOrEqual(normal * 1.25);
        // With fade off the new velocity applies at once. The ramp reaches that same level.
        const end = around(at)[1];
        expect(x.subarray(at, end)).not.toEqual(direct.subarray(at, end));
        expect(x.subarray(end, end + 128)).toEqual(direct.subarray(end, end + 128));
      }
    },
  );

  it('poly, a fifth note on four voices (Pad): the stolen voice fades instead of cutting', async () => {
    const doc = edit(starter('pad', catalog), [
      { op: 'setConfig', node: 'osc1', key: 'waveform', value: 'sine' },
      ...values([
        ['pdepth1', 'b', 0],
        ['trem1', 'depth', 0],
        ['cut1', 'hz', 15000],
        ['gain1', 'gain', 0.2],
        ['aenv1', 'attack', 0.3],
      ]),
    ]);
    const t = 1.5;
    const x = await render(
      doc,
      [...[57, 60, 64, 67].map(n => midi(0.01, 'noteOn', n)), midi(t, 'noteOn', 72)],
      2,
    );
    const at = quantum(t);
    const taken = steps(x, ...around(at));
    // Without the fade: steps of 0.037 and second differences 30 to 140 times the playing ones.
    expect(taken.first).toBeLessThanOrEqual(playing(x, at).first * 1.25);
    expect(taken.second).toBeLessThanOrEqual(playing(x, at).second * 4);
  });

  it('drums on four voices (Shape Drums): fast hits take ringing voices without a cut', async () => {
    const toy = WORKS.find(w => w.id === 'toy')!.build(catalog);
    const notes = [48, 50, 52, 55, 57, 60, 62, 64, 48, 50, 52, 55];
    const times = notes.map((_, k) => 0.05 + k * 0.025);
    const x = await render(
      toy,
      notes.flatMap((n, k) => [midi(times[k]!, 'noteOn', n), midi(times[k]! + 0.2, 'noteOff', n)]),
      1,
    );
    // The first four hits start on free voices; from the fifth on, each takes a ringing one.
    // Overlapping drums add up, so the steps grow a little as more ring; without the fade
    // the cuts made steps of up to 0.18, six times those of the first hits.
    const free = steps(x, quantum(times[0]!), quantum(times[4]!)).first;
    for (let k = 4; k < notes.length; k++)
      expect(steps(x, ...around(quantum(times[k]!))).first).toBeLessThan(free * 2.5);
  });

  it('a note during the fade-in still restarts the voice, at every sample rate', async () => {
    // Voice In's trigger pulses, counted by a History loop and sent out through Voice Mix.
    const connect = (a: string, b: string): Intent => ({
      op: 'connect',
      from: { node: a.split('.')[0]!, port: a.split('.')[1]! },
      to: { node: b.split('.')[0]!, port: b.split('.')[1]! },
    });
    const counter = edit(emptyDocument('t', 't'), [
      {
        op: 'addNode',
        node: {
          id: 'voice1',
          type: 'kit.voiceIn',
          config: { mode: 'mono', capacity: 1, legato: false },
        },
      },
      { op: 'addNode', node: { id: 'hist1', type: 'kit.history' } },
      { op: 'addNode', node: { id: 'sum1', type: 'kit.add' } },
      { op: 'addNode', node: { id: 'mix1', type: 'kit.voiceMix' } },
      { op: 'addNode', node: { id: 'out1', type: 'kit.out' } },
      connect('voice1.trigger', 'sum1.a'),
      connect('hist1.out', 'sum1.b'),
      connect('sum1.out', 'hist1.in'),
      connect('sum1.out', 'mix1.in'),
      connect('mix1.out', 'out1.left'),
    ]);
    const g = generate(counter, catalog);
    expect(g.issues.filter(i => i.severity === 'error')).toEqual([]);
    const { processor } = evaluate(g.source, registry);
    for (const rate of [44100, 48000, 96000, 176400, 192000]) {
      // A note, a retrigger, and a third note 3 quanta later: inside the fade-in at every rate.
      const at = (q: number, type: 'noteOn' | 'noteOff') => ({
        name: 'midi',
        atSample: q * 128,
        payload: { type, note: 48, velocity: 100, channel: 0 },
      });
      const fadeIn = Math.round(RETRIGGER_FADE.in * rate),
        out = Math.round(RETRIGGER_FADE.out * rate);
      const third = Math.ceil((out + 1) / 128);
      expect(third * 128).toBeLessThan(out + fadeIn);
      const result = await renderOffline(processor, {
        sampleRate: rate,
        duration: 0.2,
        events: [
          at(1, 'noteOn'),
          at(10, 'noteOff'),
          at(10, 'noteOn'),
          at(10 + third, 'noteOff'),
          at(10 + third, 'noteOn'),
        ],
        params: Object.fromEntries(Object.entries(g.values).map(([k, v]) => [k, [v]])),
      });
      const x = result.outputs.main![0]!;
      expect({ rate, triggers: Math.round(x[x.length - 1]!) }).toEqual({ rate, triggers: 3 });
    }
  });
});
