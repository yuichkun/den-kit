// References, not audio goldens: the starters built from modules must reproduce
// den's own engines sample for sample, and Empty its audio input. One difference is
// den-kit's optional fade when a note takes a sounding voice (retrigger.test.ts).
// Percussion plays through that retrigger with the fade turned off.
import { describe, expect, it, beforeAll } from 'vite-plus/test';
import { renderOffline } from '@unworklet/offline';
import {
  audioInput,
  audioOutput,
  bool,
  defineProcessor,
  f32,
  forSample,
  instantiate,
  type CompiledProcessor,
} from '@unworklet/core';
import {
  createInstrument,
  bassConfig,
  bassParameters,
  percussionConfig,
  percussionParameters,
  padConfig,
  padParameters,
} from '@denaudio/den/instrument';
import { delayFx } from '@denaudio/den/delay-fx';
import { chorusSettings, rhythmicDelaySettings } from '@denaudio/den/delay-settings';
import { catalog } from '../../src/sound/blocks/index.ts';
import { generate } from '../../src/sound/codegen.ts';
import { emptyStarter, starter } from '../../src/work/starters.ts';
import { applyIntents } from '../../src/work/ops.ts';
import { PHRASES, phraseEvents } from '../../src/sound/phrases.ts';
import { evaluate } from '../../src/sound/compile/evaluate.ts';
import { loadRegistry } from '../helpers/registry.ts';

let registry: Record<string, unknown>;
beforeAll(async () => {
  registry = await loadRegistry();
});

const params = (values: Record<string, number>) =>
  Object.fromEntries(Object.entries(values).map(([k, v]) => [k, [v]]));

function compare(a: Float32Array, b: Float32Array) {
  expect(a.length).toBe(b.length);
  let max = 0,
    first = -1;
  for (let i = 0; i < a.length; i++) {
    const d = Math.abs(a[i]! - b[i]!);
    if (d > max) max = d;
    if (d > 0 && first < 0) first = i;
  }
  return { max, first };
}

const cases = [
  {
    id: 'bass',
    config: bassConfig,
    parameters: bassParameters,
    phrase: PHRASES.bass,
    quanta: 1200,
  },
  {
    id: 'percussion',
    config: percussionConfig,
    parameters: percussionParameters,
    phrase: PHRASES.percussion,
    quanta: 1400,
    // At quantum 668 a hit retriggers the voice while the previous one still rings.
    fadeOff: true,
  },
  { id: 'pad', config: padConfig, parameters: padParameters, phrase: PHRASES.pad, quanta: 1200 },
] as const;

describe('starter instruments reproduce den createInstrument', () => {
  for (const c of cases as ReadonlyArray<(typeof cases)[number] & { fadeOff?: boolean }>) {
    it(`${c.id}: sample-identical to createInstrument`, async () => {
      let doc = starter(c.id, catalog);
      if (c.fadeOff) {
        const voice = Object.values(doc.nodes).find(n => n.type === 'kit.voiceIn')!;
        doc = applyIntents(
          doc,
          [{ op: 'setConfig', node: voice.id, key: 'fade', value: false }],
          catalog,
        ).doc;
      }
      const generated = generate(doc, catalog);
      expect(generated.issues.filter(i => i.severity === 'error')).toEqual([]);
      const { processor } = evaluate(generated.source, registry);
      const duration = (c.quanta * 128) / 48000;
      const events = phraseEvents(c.phrase, c.quanta);
      const kit = await renderOffline(processor, {
        sampleRate: 48000,
        duration,
        events,
        params: params(generated.values),
      });
      const den = await renderOffline(createInstrument(c.config), {
        sampleRate: 48000,
        duration,
        events,
        params: params(c.parameters),
      });
      const end = c.quanta * 128;
      const k = kit.outputs.main!.map(ch => ch.subarray(0, end)),
        d = den.outputs.main!.map(ch => ch.subarray(0, end));
      let peak = 0;
      for (const s of d[0]!) peak = Math.max(peak, Math.abs(s));
      expect(peak).toBeGreaterThan(0.001);
      for (const ch of [0, 1]) {
        const { max, first } = compare(k[ch]!, d[ch]!);
        expect({ channel: ch, max, first }).toEqual({ channel: ch, max: 0, first: -1 });
      }
      expect(kit.diagnostics.scrubbedSamples).toBe(0);
    });
  }
});

describe('starter delays reproduce a direct delayFx processor', () => {
  for (const [id, settings] of [
    ['chorus', chorusSettings],
    ['rhythmic', rhythmicDelaySettings],
  ] as const) {
    it(`${id}: sample-identical`, async () => {
      const generated = generate(starter(id, catalog), catalog);
      const { processor } = evaluate(generated.source, registry);
      const s = settings.parameters;
      const reference = defineProcessor(({ sampleRate }) => {
        const input = audioInput({ name: 'main', channels: 2 });
        const output = audioOutput({ name: 'main', channels: 2 });
        const fx = instantiate(delayFx, { sampleRate, ...settings.config }, { name: 'fx' });
        return {
          process() {
            forSample(i => {
              const wet = fx.tick(input.ch(0).at(i), input.ch(1).at(i), {
                timeLeftSeconds: f32(s.timeLeftSeconds),
                timeRightSeconds: f32(s.timeRightSeconds),
                sync: bool(s.sync),
                bpm: f32(s.bpm),
                beatsLeft: f32(s.beatsLeft),
                beatsRight: f32(s.beatsRight),
                feedback: f32(s.feedback),
                cutoffHz: f32(s.cutoffHz),
                mix: f32(s.mix),
                rateHz: f32(s.rateHz),
                depthSeconds: f32(s.depthSeconds),
                bypass: bool(s.bypass),
                reset: bool(false),
              });
              output.ch(0).at(i).write(wet.left);
              output.ch(1).at(i).write(wet.right);
            });
          },
        };
      }) as CompiledProcessor<unknown>;
      const frames = 48000;
      const left = new Float32Array(frames),
        right = new Float32Array(frames);
      let seed = 1234567;
      for (let i = 0; i < frames; i++) {
        seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
        left[i] = (seed / 2 ** 32 - 0.5) * (i < 24000 ? 0.5 : 0);
        right[i] = Math.sin(i * 0.02) * 0.3;
      }
      const inputs = { main: [left, right] };
      const kit = await renderOffline(processor, {
        sampleRate: 48000,
        duration: 1,
        inputs,
        params: params(generated.values),
      });
      const ref = await renderOffline(reference, { sampleRate: 48000, duration: 1, inputs });
      for (const ch of [0, 1])
        expect({ ch, ...compare(kit.outputs.main![ch]!, ref.outputs.main![ch]!) }).toEqual({
          ch,
          max: 0,
          first: -1,
        });
    });
  }
});

describe('Empty passes its audio input through', () => {
  it('left to left and right to right, sample for sample, at full level and unclipped', async () => {
    const generated = generate(emptyStarter(catalog), catalog);
    const { processor } = evaluate(generated.source, registry);
    const frames = 48000;
    const left = new Float32Array(frames),
      right = new Float32Array(frames);
    let seed = 7654321;
    for (let i = 0; i < frames; i++) {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      // Up to 1.5 in the second half, where a clipper would act.
      left[i] = (seed / 2 ** 32 - 0.5) * (i < 24000 ? 0.5 : 3);
      right[i] = Math.sin(i * 0.031) * 0.8;
    }
    const kit = await renderOffline(processor, {
      sampleRate: 48000,
      duration: 1,
      inputs: { main: [left, right] },
      params: params(generated.values),
    });
    const [outLeft, outRight] = kit.outputs.main!;
    expect(compare(outLeft!, left)).toEqual({ max: 0, first: -1 });
    expect(compare(outRight!, right)).toEqual({ max: 0, first: -1 });
  });
});
