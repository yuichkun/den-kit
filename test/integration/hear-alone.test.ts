// Listen to one part through the generated processor, with the rest of the work as a reference.
import { beforeAll, describe, expect, it } from 'vite-plus/test';
import { renderOffline } from '@unworklet/offline';
import { supersaw } from '../../src/screen/showcase/supersaw.ts';
import { catalog } from '../../src/sound/blocks/index.ts';
import { generate } from '../../src/sound/codegen.ts';
import { evaluate } from '../../src/sound/compile/evaluate.ts';
import { applyIntents, type Intent } from '../../src/work/ops.ts';
import type { PatchDocument } from '../../src/work/schema.ts';
import { starter, type StarterId } from '../../src/work/starters.ts';
import { loadRegistry } from '../helpers/registry.ts';

const rate = 48000;
const off = 0.3 * rate;
let registry: Record<string, unknown>;
beforeAll(async () => {
  registry = await loadRegistry();
});

function part(id: StarterId, ids: string[], ...edits: Intent[]) {
  return applyIntents(
    starter(id, catalog),
    [...edits, { op: 'makePart', ids, name: 'Tone', node: 'tone1' }],
    catalog,
  ).doc;
}

function midi(type: 'noteOn' | 'noteOff', atSample: number, note = 60) {
  return {
    name: 'midi',
    atSample,
    payload: { type, note, velocity: type === 'noteOn' ? 100 : 0, channel: 0 },
  };
}

async function play(
  doc: PatchDocument,
  alone: boolean,
  events = [midi('noteOn', 0), midi('noteOff', off)],
) {
  const g = generate(doc, catalog, alone ? { solo: ['tone1'] } : {});
  expect(g.issues.filter(i => i.severity === 'error')).toEqual([]);
  const { processor } = evaluate(g.source, registry);
  const {
    outputs,
    diagnostics,
    events: reports,
  } = await renderOffline(processor, {
    sampleRate: rate,
    duration: 3,
    params: Object.fromEntries(Object.entries(g.values).map(([name, value]) => [name, [value]])),
    events,
  });
  expect(diagnostics.scrubbedSamples).toBe(0);
  expect(reports.filter(event => event.name === 'kitHealth')).toEqual([]);
  return outputs.main!;
}

// Time above -80 dBFS after key up. Hearing the part alone bypasses the final gain.
function release(samples: Float32Array) {
  return (samples.findLastIndex(v => Math.abs(v) > 1e-4) - off) / rate;
}

describe('voice release when hearing a part alone', () => {
  const bass = ['osc1', 'filter1', 'aenv1', 'vca1', 'fenv1', 'fdepth1', 'cut1', 'vel1'];
  const pad = [...bass, 'pdepth1', 'pmod1', 'lfo1', 'flfo1', 'fsum1', 'trem1'];
  it.each([
    { name: 'Pad', doc: part('pad', pad), seconds: 2.4 },
    { name: 'Bass', doc: part('bass', bass), seconds: 0.12 },
    {
      name: 'longer release',
      doc: part('bass', bass, { op: 'setValue', node: 'aenv1', port: 'release', value: 1 }),
      seconds: 1,
    },
    { name: 'amp envelope outside', doc: part('bass', ['osc1', 'filter1', 'vca1']), seconds: 0.12 },
    { name: 'Voice Mix inside', doc: part('bass', [...bass, 'mix1']), seconds: 0.12 },
    {
      name: 'Scope on the mix',
      doc: part(
        'bass',
        bass,
        { op: 'addNode', node: { id: 'scope1', type: 'ui.scope' } },
        { op: 'connect', from: { node: 'mix1', port: 'out' }, to: { node: 'scope1', port: 'in' } },
      ),
      seconds: 0.12,
    },
  ])('$name rings as long as the full work', async ({ doc, seconds }) => {
    const [full] = await play(doc, false);
    const [alone] = await play(doc, true);
    expect(release(full!)).toBeCloseTo(seconds, 1);
    expect(Math.abs(release(alone!) - release(full!))).toBeLessThan(seconds * 0.05);
  });

  it('keeps a dry oscillator active until done, ignoring a disconnected mix', async () => {
    const doc = part(
      'bass',
      ['osc1'],
      { op: 'addNode', node: { id: 'idle', type: 'kit.voiceMix' } },
      { op: 'addNode', node: { id: 'other', type: 'den.envelope', values: { release: 2 } } },
      { op: 'connect', from: { node: 'other', port: 'done' }, to: { node: 'idle', port: 'done' } },
    );
    const [alone] = await play(doc, true);
    expect(release(alone!)).toBeCloseTo(0.12, 2);
  });

  it('uses the same completion gates as the work with two audible mixes', async () => {
    const doc = part(
      'bass',
      ['osc1'],
      {
        op: 'connect',
        from: { node: 'osc1', port: 'out' },
        to: { node: 'mix1', port: 'in' },
        replace: true,
      },
      { op: 'addNode', node: { id: 'mix2', type: 'kit.voiceMix' } },
      { op: 'addNode', node: { id: 'other', type: 'den.envelope', values: { release: 0.4 } } },
      { op: 'connect', from: { node: 'other', port: 'level' }, to: { node: 'mix2', port: 'in' } },
      { op: 'connect', from: { node: 'other', port: 'done' }, to: { node: 'mix2', port: 'done' } },
      { op: 'connect', from: { node: 'mix2', port: 'out' }, to: { node: 'out1', port: 'right' } },
    );
    const [full] = await play(doc, false);
    const [alone] = await play(doc, true);
    expect(release(full!)).toBeGreaterThan(0.1);
    expect(release(alone!)).toBeCloseTo(release(full!), 3);
  });

  it('does not fade an unheard layer before retriggering a silent voice', async () => {
    const drums = [...bass, 'penv1', 'pdepth1', 'pmod1'];
    const doc = part(
      'percussion',
      drums,
      { op: 'addNode', node: { id: 'other', type: 'kit.voiceMix' } },
      {
        op: 'connect',
        from: { node: 'voice1', port: 'velocity' },
        to: { node: 'other', port: 'in' },
      },
      { op: 'connect', from: { node: 'aenv1', port: 'done' }, to: { node: 'other', port: 'done' } },
      { op: 'connect', from: { node: 'other', port: 'out' }, to: { node: 'out1', port: 'right' } },
    );
    const next = 188 * 128;
    const [alone] = await play(doc, true, [midi('noteOn', 0), midi('noteOn', next, 65)]);
    expect(alone!.slice(next - 128, next).every(v => v === 0)).toBe(true);
    expect(alone!.slice(next, next + 48).some(v => Math.abs(v) > 1e-4)).toBe(true);
  });

  it('ends at note-off when no mix has a done cable', async () => {
    const doc = part('bass', bass, { op: 'disconnectInput', to: { node: 'mix1', port: 'done' } });
    const [alone] = await play(doc, true);
    expect(release(alone!)).toBeCloseTo(0, 2);
  });
});

describe('sound outputs when hearing a part alone', () => {
  const vibrato = ['lfo1', 'pdepth1', 'pmod1', 'osc1'];
  const filter = ['lfo1', 'flfo1', 'fenv1', 'fdepth1', 'fsum1', 'cut1', 'filter1'];
  const notes = [0, 0.4, 0.8].flatMap(t => [
    midi('noteOn', t * rate),
    midi('noteOff', t * rate + off),
  ]);

  it.each([
    { name: 'oscillator with a shared LFO', doc: part('pad', vibrato) },
    { name: 'filter with a shared LFO', doc: part('pad', filter) },
    { name: 'filter next to an envelope', doc: part('bass', ['osc1', 'filter1', 'aenv1']) },
    { name: 'VCA', doc: part('bass', ['osc1', 'filter1', 'vca1']) },
  ])('plays the $name on both channels', async ({ doc }) => {
    const [left, right] = await play(doc, true, notes);
    expect(left!.every((v, i) => v === right![i])).toBe(true);
    const held = left!.subarray(0.9 * rate, 1.08 * rate);
    expect(Math.abs(held.reduce((sum, v) => sum + v, 0) / held.length)).toBeLessThan(0.02);
    expect(Math.sqrt(held.reduce((sum, v) => sum + v * v, 0) / held.length)).toBeGreaterThan(0.05);
  });

  it('hears a bipolar pulse made from a gate, but never the gate itself', async () => {
    const pulse = (node: string) =>
      part(
        'bass',
        [node],
        { op: 'addNode', node: { id: 'compare', type: 'kit.compare' } },
        {
          op: 'addNode',
          node: { id: 'wave', type: 'kit.scale', values: { scale: 2, offset: -1 } },
        },
        { op: 'connect', from: { node: 'osc1', port: 'out' }, to: { node: 'compare', port: 'a' } },
        { op: 'connect', from: { node: 'compare', port: 'out' }, to: { node: 'wave', port: 'in' } },
        {
          op: 'connect',
          from: { node: 'wave', port: 'out' },
          to: { node: 'filter1', port: 'input' },
          replace: true,
        },
      );
    const gate = generate(pulse('compare'), catalog, { solo: ['tone1'] });
    expect(gate.issues.some(i => i.code === 'solo-silent')).toBe(true);
    const [left, right] = await play(pulse('wave'), true);
    const held = left!.subarray(rate * 0.1, rate * 0.2);
    expect(held.includes(1)).toBe(true);
    expect(held.includes(-1)).toBe(true);
    expect(held.every(v => Math.abs(v) === 1)).toBe(true);
    expect(left!.every((v, i) => v === right![i])).toBe(true);
  });

  it('hears an oscillator through Sample & Hold but not a sampled LFO', async () => {
    const held = (source: string) =>
      part(
        'pad',
        ['hold'],
        { op: 'addNode', node: { id: 'hold', type: 'den.sampleAndHold' } },
        {
          op: 'addNode',
          node: { id: 'clock', type: 'den.oscillator', values: { frequency: 6000 } },
        },
        { op: 'addNode', node: { id: 'pulse', type: 'kit.compare' } },
        { op: 'connect', from: { node: 'clock', port: 'out' }, to: { node: 'pulse', port: 'a' } },
        {
          op: 'connect',
          from: { node: 'pulse', port: 'out' },
          to: { node: 'hold', port: 'trigger' },
        },
        { op: 'connect', from: { node: source, port: 'out' }, to: { node: 'hold', port: 'input' } },
        {
          op: 'connect',
          from: { node: 'hold', port: 'out' },
          to: { node: 'filter1', port: 'input' },
          replace: true,
        },
      );
    const warns = (node: string) =>
      generate(held(node), catalog, { solo: ['tone1'] }).issues.some(i => i.code === 'solo-silent');
    expect(warns('lfo1')).toBe(true);
    expect(warns('osc1')).toBe(false);
    const [left, right] = await play(held('osc1'), true);
    expect(left!.some(v => Math.abs(v) > 0.5)).toBe(true);
    expect(left!.every((v, i) => v === right![i])).toBe(true);
  });

  it('keeps both channels silent when only the LFO is running', async () => {
    const audio = await play(part('pad', vibrato), true, []);
    for (const channel of audio) expect(channel.every(v => v === 0)).toBe(true);
  });

  it('keeps both sides of Septet in order after skipping a cutoff output', async () => {
    const work = supersaw(catalog);
    const group = (ids: string[]) =>
      applyIntents(work, [{ op: 'makePart', ids, name: 'Pair', node: 'tone1' }], catalog).doc;
    const pair = ['vcal1', 'vcar1'];
    const [left, right] = await play(group(['cut1', ...pair]), true);
    const [l, r] = await play(group(pair), true);
    expect(left!.some((v, i) => Math.abs(v - right![i]!) > 0.01)).toBe(true);
    expect(left!.every((v, i) => v === l![i])).toBe(true);
    expect(right!.every((v, i) => v === r![i])).toBe(true);
  });

  it('warns for a cutoff control and leaves the work playing', async () => {
    const doc = part('bass', ['fenv1', 'fdepth1', 'cut1']);
    const solo = generate(doc, catalog, { solo: ['tone1'] });
    expect(solo.issues.some(i => i.code === 'solo-silent')).toBe(true);
    expect(solo.source).toBe(generate(doc, catalog).source);
    await play(doc, true, notes);
  });
});
