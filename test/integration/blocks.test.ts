// Every catalog node compiles in a minimal patch, globally and (where allowed)
// per voice, and renders finite audio. Guards descriptor drift from den signatures.
import { beforeAll, describe, expect, it } from 'vite-plus/test';
import { renderOffline } from '@unworklet/offline';
import { compile } from '@unworklet/core';
import { catalog } from '../../src/sound/blocks/index.ts';
import { generate } from '../../src/sound/codegen.ts';
import { applyIntents, type Intent } from '../../src/work/ops.ts';
import { emptyDocument } from '../../src/work/schema.ts';
import { CODEBOX_TEMPLATE } from '../../src/work/codebox-template.ts';
import { evaluate } from '../../src/sound/compile/evaluate.ts';
import { loadRegistry } from '../helpers/registry.ts';

let registry: Record<string, unknown>;
beforeAll(async () => {
  registry = await loadRegistry();
});
const params = (values: Record<string, number>) =>
  Object.fromEntries(Object.entries(values).map(([k, v]) => [k, [v]]));
const wire = (a: string, b: string): Intent => ({
  op: 'connect',
  from: { node: a.split('.')[0]!, port: a.split('.')[1]! },
  to: { node: b.split('.')[0]!, port: b.split('.')[1]! },
});
/** A MIDI message to the patch at the start of a render quantum. */
const midi = (quantum: number, payload: object) => ({
  name: 'midi',
  atSample: quantum * 128,
  payload: { channel: 0, ...payload },
});

const testable = catalog
  .list()
  .filter(
    d =>
      !['voiceIn', 'voiceMix', 'out', 'audioIn', 'comment', 'part', 'partIn', 'partOut'].includes(
        d.kind,
      ) && !['ui.keyboard'].includes(d.type),
  );

function patchFor(type: string, voice: boolean) {
  const def = catalog.get(type);
  const intents: Intent[] = [
    { op: 'addNode', node: { id: 'src1', type: 'kit.audioIn' } },
    { op: 'addNode', node: { id: 'out1', type: 'kit.out' } },
  ];
  const extra = def.kind === 'codebox' ? { code: CODEBOX_TEMPLATE } : {};
  intents.push({ op: 'addNode', node: { id: 'dut1', type, ...extra } });
  if (voice)
    intents.push(
      {
        op: 'addNode',
        node: {
          id: 'voice1',
          type: 'kit.voiceIn',
          config: { mode: 'poly', capacity: 2, heldCapacity: 4 },
        },
      },
      { op: 'addNode', node: { id: 'mix1', type: 'kit.voiceMix' } },
      { op: 'addNode', node: { id: 'vel1', type: 'kit.mul' } },
    );
  const tmp = applyIntents(emptyDocument(), intents, catalog).doc;
  const ins = catalog.inputs(tmp.nodes.dut1!).filter(p => !p.hidden);
  const outs = catalog.outputs(tmp.nodes.dut1!);
  const audio =
    ins.find(p => p.role === 'audio' && p.type === 'signal') ??
    ins.find(p => p.type === 'signal' && p.role === 'control' && !p.unit);
  if (voice) {
    intents.push(wire('voice1.velocity', 'vel1.a'));
    const signalIn = ins.find(p => p.type === 'signal');
    const sig = outs.find(p => p.type === 'signal');
    if (audio) intents.push(wire('vel1.out', `dut1.${audio.id}`));
    else if (signalIn) intents.push(wire('voice1.pitch', `dut1.${signalIn.id}`));
    if (sig && (audio || signalIn))
      intents.push(wire(`dut1.${sig.id}`, 'mix1.in'), wire('mix1.out', 'out1.left'));
    else if (sig)
      intents.push(
        { op: 'addNode', node: { id: 'vca1', type: 'kit.mul' } },
        wire(`dut1.${sig.id}`, 'vca1.a'),
        wire('voice1.velocity', 'vca1.b'),
        wire('vca1.out', 'mix1.in'),
        wire('mix1.out', 'out1.left'),
      );
  } else {
    if (audio) intents.push(wire('src1.left', `dut1.${audio.id}`));
    const sig = outs.find(p => p.type === 'signal');
    if (sig) intents.push(wire(`dut1.${sig.id}`, 'out1.left'));
    else if (outs.length) {
      intents.push(
        { op: 'addNode', node: { id: 'conv1', type: 'kit.gain' } },
        wire(`dut1.${outs[0]!.id}`, 'conv1.in'),
        wire('conv1.out', 'out1.left'),
      );
    } else if (type === 'ui.scope' || type === 'ui.meter')
      intents.push(wire('src1.left', 'dut1.in'), wire('src1.left', 'out1.left'));
  }
  return applyIntents(emptyDocument(type, 't'), intents, catalog).doc;
}

describe('every block compiles and renders finite audio', () => {
  for (const def of testable) {
    for (const voice of [false, true]) {
      if (voice && (def.scope === 'global' || def.kind === 'widget')) continue;
      it(`${def.type}${voice ? ' (per voice)' : ''}`, async () => {
        const doc = patchFor(def.type, voice);
        const g = generate(doc, catalog);
        expect(g.issues.filter(i => i.severity === 'error')).toEqual([]);
        expect(g.source).not.toBe('');
        const { processor } = evaluate(g.source, registry);
        const frames = 4800;
        const noise = new Float32Array(frames).map((_, i) => Math.sin(i * 0.05) * 0.5);
        const events = voice
          ? [
              {
                name: 'midi',
                atSample: 0,
                payload: { type: 'noteOn', note: 60, velocity: 100, channel: 0 },
              },
              {
                name: 'midi',
                atSample: 2400,
                payload: { type: 'noteOff', note: 60, velocity: 0, channel: 0 },
              },
            ]
          : [];
        const result = await renderOffline(processor, {
          sampleRate: 48000,
          duration: frames / 48000,
          inputs: g.audioIn ? { main: [noise, noise] } : undefined,
          params: params(g.values),
          events,
        });
        const out = result.outputs.main!;
        for (const ch of out) for (const s of ch) expect(Number.isFinite(s)).toBe(true);
        expect(result.diagnostics.scrubbedSamples).toBe(0);
        if (g.probes.length) expect(result.outputs.probes).toBeDefined();
      });
    }
  }
});

describe('runtime semantics', () => {
  it.each([
    { left: 0.04, right: 0.16, done: 'both' },
    { left: 0.16, right: 0.04, done: 'both' },
    { left: 0.04, right: 0.16, done: 'right' },
    { left: 0.16, right: 0.04, done: 'right' },
  ])(
    'Voice Mix waits for every connected done (releases $left and $right, wired on $done)',
    async ({ left, right, done }) => {
      const intents: Intent[] = [
        { op: 'addNode', node: { id: 'voice1', type: 'kit.voiceIn', config: { capacity: 1 } } },
        { op: 'addNode', node: { id: 'out1', type: 'kit.out' } },
        // The note number stays on the scope until the voice is freed, even at zero volume.
        { op: 'addNode', node: { id: 'monitor', type: 'kit.voiceMix' } },
        { op: 'addNode', node: { id: 'scope1', type: 'ui.scope' } },
        wire('voice1.note', 'monitor.in'),
        wire('monitor.out', 'scope1.in'),
      ];
      for (const [side, release] of Object.entries({ left, right })) {
        const mix = side === 'left' ? 'mix1' : 'mix2';
        const values = { attack: 0, decay: 0, sustain: 1, release };
        intents.push(
          { op: 'addNode', node: { id: side, type: 'den.envelope', values } },
          { op: 'addNode', node: { id: mix, type: 'kit.voiceMix' } },
          wire(`${side}.level`, `${mix}.in`),
          wire(`${mix}.out`, `out1.${side}`),
        );
        if (done === 'both' || done === side) intents.push(wire(`${side}.done`, `${mix}.done`));
      }
      const g = generate(applyIntents(emptyDocument(), intents, catalog).doc, catalog);
      expect(g.issues.filter(i => i.severity !== 'info')).toEqual([]);
      const { processor } = evaluate(g.source, registry);
      const sampleRate = 48000;
      const keyUp = 12;
      const nextNote = 96;
      const { outputs } = await renderOffline(processor, {
        sampleRate,
        duration: 0.3,
        params: params(g.values),
        events: [
          midi(0, { type: 'noteOn', note: 60, velocity: 100 }),
          midi(keyUp, { type: 'noteOff', note: 60, velocity: 0 }),
          midi(nextNote, { type: 'noteOn', note: 64, velocity: 100 }),
        ],
      });
      const off = keyUp * 128;
      const last = off + (done === 'both' ? Math.max(left, right) : right) * sampleRate;
      for (const [channel, release] of [left, right].entries()) {
        const level = outputs.main![channel]!;
        const end = Math.min(off + release * sampleRate, last);
        expect(level[end - 2]).toBeGreaterThan(0);
        expect(level[end]).toBe(0);
      }
      const note = outputs.probes![0]!;
      expect(note[last - 1]).toBe(60);
      expect(note[last + 128]).toBe(0);
      expect(note[(nextNote + 1) * 128]).toBe(64);
    },
  );
  it.each([
    { wiring: 'left only', bothInputs: false },
    { wiring: 'the same signal on both inputs', bothInputs: true },
  ])('Ping-Pong Delay echoes with $wiring', async ({ bothInputs }) => {
    const doc = applyIntents(
      emptyDocument(),
      [
        { op: 'addNode', node: { id: 'in1', type: 'kit.audioIn' } },
        {
          op: 'addNode',
          node: {
            id: 'delay1',
            type: 'den.pingPongDelay',
            values: { timeSeconds: 0.3, feedback: 0.5, mix: 1 },
          },
        },
        { op: 'addNode', node: { id: 'out1', type: 'kit.out' } },
        wire('in1.left', 'delay1.left'),
        ...(bothInputs ? [wire('in1.left', 'delay1.right')] : []),
        wire('delay1.left', 'out1.left'),
        wire('delay1.right', 'out1.right'),
      ],
      catalog,
    ).doc;
    const g = generate(doc, catalog);
    const { processor } = evaluate(g.source, registry);
    const sampleRate = 48000;
    const impulse = new Float32Array(sampleRate);
    impulse[0] = 1;
    const result = await renderOffline(processor, {
      sampleRate,
      duration: 1,
      inputs: { main: [impulse, new Float32Array(sampleRate)] },
      params: params(g.values),
    });
    const [left, right] = result.outputs.main!;
    const first = 0.3 * sampleRate;
    const second = first * 2;
    expect(left!.findIndex(s => Math.abs(s) > 0.001)).toBe(first);
    expect(right!.findIndex(s => Math.abs(s) > 0.001)).toBe(bothInputs ? first : second);
    expect(left![first]).toBeCloseTo(1);
    expect(left![second]).toBeCloseTo(bothInputs ? 0.5 : 0);
    expect(right![second]).toBeCloseTo(0.5);
    if (bothInputs) expect(left!.every((s, i) => s === right![i])).toBe(true);
  });
  it('History is exactly a one-sample delay', async () => {
    const doc = applyIntents(
      emptyDocument(),
      [
        { op: 'addNode', node: { id: 'in1', type: 'kit.audioIn' } },
        { op: 'addNode', node: { id: 'h1', type: 'kit.history' } },
        { op: 'addNode', node: { id: 'out1', type: 'kit.out' } },
        wire('in1.left', 'h1.in'),
        wire('h1.out', 'out1.left'),
        wire('in1.left', 'out1.right'),
      ],
      catalog,
    ).doc;
    const g = generate(doc, catalog);
    const { processor } = evaluate(g.source, registry);
    const ramp = new Float32Array(256).map((_, i) => (i + 1) / 256);
    const r = await renderOffline(processor, {
      sampleRate: 48000,
      duration: 256 / 48000,
      inputs: { main: [ramp, ramp] },
    });
    const [l, rr] = r.outputs.main!;
    expect(l![0]).toBe(0);
    for (let i = 1; i < 256; i++) expect(l![i]).toBe(rr![i - 1]);
  });
  it('a runaway feedback loop raises one kitHealth event, and sounds again after a reset once its gain is lower', async () => {
    const doc = applyIntents(
      emptyDocument(),
      [
        { op: 'addNode', node: { id: 'in1', type: 'kit.audioIn' } },
        { op: 'addNode', node: { id: 'h1', type: 'kit.history' } },
        { op: 'addNode', node: { id: 'add1', type: 'kit.add' } },
        { op: 'addNode', node: { id: 'g1', type: 'kit.gain' } },
        { op: 'addNode', node: { id: 'out1', type: 'kit.out' } },
        wire('in1.left', 'add1.a'),
        wire('h1.out', 'g1.in'),
        wire('g1.out', 'add1.b'),
        wire('add1.out', 'h1.in'),
        wire('add1.out', 'out1.left'),
      ],
      catalog,
    ).doc;
    const g = generate(doc, catalog);
    const { processor } = evaluate(g.source, registry);
    const reset = 2 * 128;
    const impulses = new Float32Array(4 * 128);
    impulses[0] = impulses[reset + 4] = 1;
    const r = await renderOffline(processor, {
      sampleRate: 48000,
      duration: impulses.length / 48000,
      inputs: { main: [impulses, impulses] },
      params: {
        ...params(g.values),
        g1_gain: Array.from(impulses, (_, i) => (i < reset ? 2 : 0.5)),
      },
      messages: [{ name: 'reset', atQuantum: 2, payload: { value: 1 } }],
    });
    const health = r.events.filter(e => e.name === 'kitHealth');
    expect(health.length).toBe(1);
    expect(health[0]!.atSample).toBeLessThan(10);
    expect([...r.outputs.main![0]!.subarray(reset, reset + 8)]).toEqual([
      0, 0, 0, 0, 1, 0.5, 0.25, 0.125,
    ]);
  });
  it('a reset puts History and codebox state back to their first values, globally and in a voice', async () => {
    // Counts in every kind of state a codebox can declare, each from a first value of its own, and gives the sum.
    const code = `import { bool, defineSubgraph, f32, i64, instantiate, select, state } from '@unworklet/core';
const counter = defineSubgraph(() => {
  const n = state.f32(0.5);
  return { next: () => { n.write(n.read().add(1)); return n.read(); } };
});
export default defineSubgraph(({ sampleRate }) => {
  const inner = instantiate(counter, {}, { name: 'inner' });
  const double = state.named('double').f64(-0.25);
  const whole = state.expose({ name: 'whole', snapshot: 'transient' }).i32(3);
  const long = state.i64(4n);
  const first = state.bool(true).named('first');
  const line = state.buffer.f32({ size: 0.0001 * sampleRate });
  const bytes = state.buffer.named('bytes').u8({ size: 2 });
  return {
    tick() {
      double.write(double.read().add(1));
      whole.write(whole.read().add(1));
      long.write(long.read().add(i64(1n)));
      line.write(3, line.read(3).add(1));
      bytes.write(1, bytes.read(1).add(1));
      const counts = [f32(double.read()), f32(whole.read()), f32(long.read()), line.read(3), f32(bytes.read(1))];
      const out = counts.reduce((sum, n) => sum.add(n), inner.next()).add(select(first.read(), f32(1000), f32(0)));
      first.write(bool(false));
      return { out };
    },
  };
});`;
    const ports = {
      inputs: [{ id: 'gate', type: 'gate' as const }],
      outputs: [{ id: 'out', type: 'signal' as const }],
    };
    // Each codebox goes through a loop that adds up what it gives: on the left once, on the right in a voice.
    const summed = (n: number): Intent[] => [
      { op: 'addNode', node: { id: `box${n}`, type: 'kit.codebox', ports, code } },
      { op: 'addNode', node: { id: `sum${n}`, type: 'kit.add' } },
      { op: 'addNode', node: { id: `h${n}`, type: 'kit.history' } },
      wire(`box${n}.out`, `sum${n}.a`),
      wire(`h${n}.out`, `sum${n}.b`),
      wire(`sum${n}.out`, `h${n}.in`),
    ];
    const doc = applyIntents(
      emptyDocument(),
      [
        { op: 'addNode', node: { id: 'voice1', type: 'kit.voiceIn', config: { capacity: 1 } } },
        { op: 'addNode', node: { id: 'mix1', type: 'kit.voiceMix' } },
        { op: 'addNode', node: { id: 'out1', type: 'kit.out' } },
        ...summed(1),
        ...summed(2),
        wire('sum1.out', 'out1.left'),
        wire('voice1.gate', 'box2.gate'),
        wire('sum2.out', 'mix1.in'),
        wire('mix1.out', 'out1.right'),
      ],
      catalog,
    ).doc;
    const g = generate(doc, catalog);
    expect(g.issues.filter(i => i.severity === 'error')).toEqual([]);
    const { processor } = evaluate(g.source, registry);
    const press = (quantum: number) => midi(quantum, { type: 'noteOn', note: 60, velocity: 100 });
    const r = await renderOffline(processor, {
      sampleRate: 48000,
      duration: (10 * 128) / 48000,
      params: params(g.values),
      events: [press(1), midi(5, { type: 'cc', controller: 120, value: 0 }), press(6)],
      messages: [{ name: 'reset', atQuantum: 5, payload: { value: 1 } }],
    });
    // The sample of the reset itself is silent.
    const from = (quantum: number) =>
      r.outputs.main!.map(channel => [...channel.subarray(quantum * 128 + 1, (quantum + 4) * 128)]);
    const [left, right] = from(0);
    expect(Math.min(...left!)).toBeGreaterThan(0);
    expect(Math.max(...right!)).toBeGreaterThan(0);
    expect(from(5)).toEqual(from(0));
  });
  it.each([
    { type: 'den.filter', input: 'input' },
    { type: 'den.pitchGlide', input: 'target' },
  ])('a reset starts $type over also when its reset input has a cable', async ({ type, input }) => {
    const doc = applyIntents(
      emptyDocument(),
      [
        { op: 'addNode', node: { id: 'in1', type: 'kit.audioIn' } },
        { op: 'addNode', node: { id: 'off1', type: 'kit.compare' } },
        { op: 'addNode', node: { id: 'block1', type } },
        { op: 'addNode', node: { id: 'out1', type: 'kit.out' } },
        wire('in1.left', `block1.${input}`),
        wire('off1.out', 'block1.reset'),
        wire('block1.out', 'out1.left'),
      ],
      catalog,
    ).doc;
    const g = generate(doc, catalog);
    const { processor } = evaluate(g.source, registry);
    // A ramp, then NaN, then the same ramp from the reset on.
    const signal = Float32Array.from({ length: 3 * 128 }, (_, i) => 100 + (i % 128));
    signal.fill(NaN, 128, 256);
    const r = await renderOffline(processor, {
      sampleRate: 48000,
      duration: signal.length / 48000,
      inputs: { main: [signal, signal] },
      params: params(g.values),
      messages: [{ name: 'reset', atQuantum: 2, payload: { value: 1 } }],
    });
    // The sample of the reset itself is silent.
    const ramp = (quantum: number) => [
      ...r.outputs.main![0]!.subarray(quantum * 128 + 1, (quantum + 1) * 128),
    ];
    expect(Math.max(...ramp(0))).toBeGreaterThan(0);
    expect(ramp(2)).toEqual(ramp(0));
  });
  it('⌘. silences the notes before it and keeps the note after it, all in one audio block', async () => {
    // A voice gives its note's number from the trigger on, whatever its gate does, so the output says which notes
    // sound.
    const code = `import { bool, defineSubgraph, f32, select, state } from '@unworklet/core';
export default defineSubgraph(() => {
  const struck = state.f32(0).named('struck');
  return {
    tick({ hit, note }) {
      struck.write(select(hit, note, struck.read()));
      return { out: struck.read(), done: bool(false) };
    },
  };
});`;
    const ports = {
      inputs: [
        { id: 'hit', type: 'gate' as const },
        { id: 'note', type: 'signal' as const },
      ],
      outputs: [
        { id: 'out', type: 'signal' as const },
        { id: 'done', type: 'gate' as const },
      ],
    };
    const doc = applyIntents(
      emptyDocument(),
      [
        { op: 'addNode', node: { id: 'voice1', type: 'kit.voiceIn', config: { capacity: 4 } } },
        { op: 'addNode', node: { id: 'box1', type: 'kit.codebox', ports, code } },
        { op: 'addNode', node: { id: 'mix1', type: 'kit.voiceMix' } },
        { op: 'addNode', node: { id: 'out1', type: 'kit.out' } },
        wire('voice1.trigger', 'box1.hit'),
        wire('voice1.note', 'box1.note'),
        wire('box1.out', 'mix1.in'),
        wire('box1.done', 'mix1.done'),
        wire('mix1.out', 'out1.left'),
      ],
      catalog,
    ).doc;
    const g = generate(doc, catalog);
    expect(g.issues.filter(i => i.severity === 'error')).toEqual([]);
    const { processor } = evaluate(g.source, registry);
    const press = (quantum: number, note: number) =>
      midi(quantum, { type: 'noteOn', note, velocity: 100 });
    const release = (quantum: number, note: number) =>
      midi(quantum, { type: 'noteOff', note, velocity: 0 });
    const r = await renderOffline(processor, {
      sampleRate: 48000,
      duration: (16 * 128) / 48000,
      params: params(g.values),
      events: [
        press(2, 10),
        press(8, 20),
        // What the audio engine sends to stop: the note-offs, All Sound Off and the reset.
        release(8, 10),
        release(8, 20),
        midi(8, { type: 'cc', controller: 120, value: 0 }),
        press(8, 30),
      ],
      messages: [{ name: 'reset', atQuantum: 8, payload: { value: 1 } }],
    });
    const sounding = (from: number, to: number) => [
      ...new Set(r.outputs.main![0]!.subarray(from * 128, to * 128)),
    ];
    expect(sounding(2, 8)).toEqual([10]);
    expect(sounding(8, 16)).toEqual([0, 30]);
  });
  it('Musical LFO in free mode runs at its rate whatever beatsPerCycle holds', async () => {
    const doc = applyIntents(
      emptyDocument(),
      [
        {
          op: 'addNode',
          node: {
            id: 'lfo1',
            type: 'den.musicalLfo',
            config: { mode: 'tempo', waveform: 'square', beatsPerCycle: '4' },
            values: { rate: 10 },
          },
        },
        { op: 'addNode', node: { id: 'out1', type: 'kit.out' } },
        wire('lfo1.value', 'out1.left'),
        { op: 'setConfig', node: 'lfo1', key: 'mode', value: 'free' },
      ],
      catalog,
    ).doc;
    const g = generate(doc, catalog);
    const { processor } = evaluate(g.source, registry);
    const r = await renderOffline(processor, {
      sampleRate: 48000,
      duration: 1,
      params: params(g.values),
    });
    const out = r.outputs.main![0]!;
    let rises = 0;
    for (let i = 1; i < out.length; i++) if (out[i - 1]! < 0 && out[i]! >= 0) rises++;
    // 10 Hz: a rise every 0.1 s after the first half cycle.
    expect(rises).toBe(9);
  });
  it('a codebox can import the whole core API under any name, also core', async () => {
    const code = `import * as core from '@unworklet/core';
export default core.defineSubgraph(() => ({ tick: () => ({ out: core.f32(0.5) }) }));`;
    const doc = applyIntents(
      emptyDocument(),
      [
        { op: 'addNode', node: { id: 'box1', type: 'kit.codebox', code } },
        { op: 'addNode', node: { id: 'out1', type: 'kit.out' } },
        wire('box1.out', 'out1.left'),
      ],
      catalog,
    ).doc;
    const { processor } = evaluate(generate(doc, catalog).source, registry);
    const r = await renderOffline(processor, { sampleRate: 48000, duration: 128 / 48000 });
    expect(r.outputs.main![0]![0]).toBe(0.5);
  });
  it('codebox capture errors point at the codebox node', async () => {
    const code =
      "import { defineSubgraph } from '@unworklet/core';\nexport default defineSubgraph(() => { throw new Error('boom in box'); });";
    const doc = applyIntents(
      emptyDocument(),
      [
        { op: 'addNode', node: { id: 'in1', type: 'kit.audioIn' } },
        { op: 'addNode', node: { id: 'box1', type: 'kit.codebox', code } },
        { op: 'addNode', node: { id: 'out1', type: 'kit.out' } },
        wire('in1.left', 'box1.in'),
        wire('box1.out', 'out1.left'),
      ],
      catalog,
    ).doc;
    const g = generate(doc, catalog);
    let error: unknown;
    try {
      evaluate(g.source, registry);
    } catch (e) {
      error = e;
    }
    expect(error).toMatchObject({
      name: 'EvaluationError',
      node: 'box1',
      message: expect.stringContaining('boom in box'),
    });
  });
  it('codebox syntax errors report a line inside the codebox', () => {
    const code =
      "import { defineSubgraph } from '@unworklet/core';\nexport default defineSubgraph(() => ({\n  tick(i) { return { out: i.in.mul( } }\n}));";
    const doc = applyIntents(
      emptyDocument(),
      [
        { op: 'addNode', node: { id: 'in1', type: 'kit.audioIn' } },
        { op: 'addNode', node: { id: 'box1', type: 'kit.codebox', code } },
        { op: 'addNode', node: { id: 'out1', type: 'kit.out' } },
        wire('in1.left', 'box1.in'),
        wire('box1.out', 'out1.left'),
      ],
      catalog,
    ).doc;
    const g = generate(doc, catalog);
    let line = 0;
    try {
      evaluate(g.source, registry);
    } catch (e) {
      line = (e as { line: number }).line;
    }
    expect(line - g.codeboxes.box1! + 1).toBe(3);
  });
  it('compile timing stays in the seconds range for the starters', async () => {
    const { starter, STARTERS } = await import('../../src/work/starters.ts');
    for (const id of STARTERS) {
      const g = generate(starter(id, catalog), catalog);
      const t0 = performance.now();
      const compiled = await compile(evaluate(g.source, registry).processor, { sampleRate: 48000 });
      const ms = performance.now() - t0;
      console.log(
        `compile ${id}: ${ms.toFixed(0)} ms, wasm ${(compiled.wasm.byteLength / 1024).toFixed(0)} KB`,
      );
      expect(ms).toBeLessThan(15000);
      // Regression guard for DAG expansion (pad was 6 MB before den-block inputs were materialized).
      expect(compiled.wasm.byteLength).toBeLessThan(1_000_000);
    }
  });
});
