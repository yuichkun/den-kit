// Listen to one part through the generated processor, with the rest of the work as a reference.
import { beforeAll, describe, expect, it } from 'vite-plus/test';
import { renderOffline } from '@unworklet/offline';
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
  const { outputs, diagnostics } = await renderOffline(processor, {
    sampleRate: rate,
    duration: 3,
    params: Object.fromEntries(Object.entries(g.values).map(([name, value]) => [name, [value]])),
    events,
  });
  expect(diagnostics.scrubbedSamples).toBe(0);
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
