// A scripted synthesizer model for browser checks. Each decision is based on the
// editor's request or tool result. All sound and patch changes happen in the page.
import { setTimeout as pause } from 'node:timers/promises';
import type { JsonObject } from '@earendil-works/pi-ai';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { RuntimeHost } from '../../bridge/pi/host.ts';
import { ConversationEngine } from '../../bridge/pi/engine.ts';
import { nightScreen, correctLayout, photoScreen } from './screen-design.ts';
import { codeRequests } from './code-requests.ts';
import { musicProvider } from './music-provider.ts';

function connect(from: string, output: string, to: string, input: string, replace = false) {
  return {
    op: 'connect',
    from: { node: from, port: output },
    to: { node: to, port: input },
    replace,
  };
}
const layer: JsonObject[] = [
  {
    op: 'addNode',
    node: { id: 'core2', type: 'kit.part', part: 'core', values: { resonance: 4 } },
  },
  { op: 'addNode', node: { id: 'layer1', type: 'kit.add', label: 'Layers' } },
  connect('voice1', 'pitch', 'core2', 'frequency'),
  connect('cut1', 'out', 'core2', 'cutoff'),
  connect('core1', 'out', 'layer1', 'a'),
  connect('core2', 'out', 'layer1', 'b'),
  connect('layer1', 'out', 'vca1', 'a', true),
  { op: 'updatePart', part: 'core', doc: 'The oscillator through the filter.' },
];
const wobble: JsonObject[] = [
  { op: 'addNode', node: { id: 'lfo2', type: 'den.lfo', label: 'Wobble', values: { rate: 5 } } },
  { op: 'addNode', node: { id: 'wob1', type: 'kit.mul', values: { b: 1.5 } } },
  { op: 'addNode', node: { id: 'sum2', type: 'kit.add' } },
  connect('lfo2', 'out', 'wob1', 'a'),
  connect('fdepth1', 'out', 'sum2', 'a'),
  connect('wob1', 'out', 'sum2', 'b'),
  connect('sum2', 'out', 'cut1', 'octaves', true),
];
const cutoff = (value: number) => ({ op: 'setValue', node: 'cut1', port: 'hz', value });
const level = { op: 'setValue', node: 'gain1', port: 'gain', value: 0.2 };
const stack: JsonObject[] = [
  {
    op: 'addNode',
    node: {
      id: 'detune1',
      type: 'kit.pitchMod',
      label: 'Detune',
      count: 7,
      spread: { semitones: { kind: 'range', amount: 0.15 } },
    },
  },
  { op: 'setCount', node: 'osc1', count: 7 },
  { op: 'setConfig', node: 'osc1', key: 'waveform', value: 'saw' },
  connect('voice1', 'pitch', 'detune1', 'hz'),
  connect('detune1', 'out', 'osc1', 'frequency', true),
];
class InstrumentHost extends RuntimeHost {
  steers = 0;
  override steer(...args: Parameters<RuntimeHost['steer']>) {
    this.steers++;
    return super.steer(...args);
  }
}
export async function instrumentSession() {
  const directory = await mkdtemp(join(tmpdir(), 'kit-synth-session-'));
  let modelCalls = 0;
  const requests: string[] = [];
  const inputs: Array<Array<{ type: string; text?: string; mime?: string; length?: number }>> = [];
  const errors: string[] = [];
  const toolResults: { name: string; text: string; error: boolean }[] = [];
  const pictures: string[][] = [];
  const looks: { text: string; types: string[]; mime?: string; prefix?: string }[] = [];
  const spectra: { types: string[]; mime: string; prefix: string }[] = [];
  const host = new InstrumentHost({
    initial: {
      using: 'ollama',
      enabled: {
        ollama: {
          catalog: [{ id: 'studio', name: 'Studio', images: true, contextWindow: 32000 }],
          settings: { model: 'studio', effort: '', speed: '' },
        },
      },
    },
    engine: () =>
      new ConversationEngine(directory, () =>
        musicProvider(async (_model, context, options) => {
          modelCalls++;
          const person = context.messages.findLast(m => m.role === 'user');
          const text =
            typeof person?.content === 'string'
              ? person.content
              : (person?.content.flatMap(c => (c.type === 'text' ? [c.text] : [])).join('\n') ??
                '');
          const last = context.messages.at(-1);
          const phrase = text.split('\n').at(-1);
          const outputs = context.messages
            .slice(context.messages.findLastIndex(m => m.role === 'user') + 1)
            .filter(m => m.role === 'toolResult');
          const call = (
            name: string,
            args: JsonObject = {},
            id = 'music-' + context.messages.length,
          ) => [
            {
              type: 'toolCall' as const,
              id,
              name,
              arguments: args,
            },
          ];
          const say = (answer: string) => [{ type: 'text' as const, text: answer }];
          const steps = codeRequests.get(phrase ?? '');
          if (steps) {
            if (last?.role === 'user') requests.push(text);
            if (last?.role === 'toolResult') {
              const answer = last.content
                .flatMap(c => (c.type === 'text' ? [c.text] : []))
                .join('');
              toolResults.push({ name: last.toolName, text: answer, error: last.isError });
              const step = steps[outputs.length - 1]!;
              if (
                last.toolName !== step.name ||
                last.isError !== !!step.error ||
                (step.expect && !step.expect.test(answer))
              ) {
                errors.push(`Unexpected reply from ${last.toolName}: ${answer.slice(-1000)}`);
                return say(errors.at(-1)!);
              }
            }
            const next = steps[outputs.length];
            return next ? call(next.name, next.args) : say('Done.');
          }
          if (last?.role === 'user') {
            requests.push(text);
            const parts =
              typeof person?.content === 'string'
                ? [{ type: 'text' as const, text: person.content }]
                : (person?.content ?? []);
            const input = parts.map(p =>
              p.type === 'text'
                ? { type: p.type, text: p.text }
                : { type: p.type, mime: p.mimeType, length: p.data.length },
            );
            inputs.push(input);
            if (phrase?.startsWith('sketch test') || phrase === 'Do what my sketch shows.') {
              await pause(600, undefined, { signal: options?.signal });
              const images = input.filter(i => i.type === 'image');
              const marks = text.split('\n').filter(l => /^[①-⑳]/.test(l));
              return say(
                'pictures ' +
                  images.length +
                  ' [' +
                  images.map(i => i.mime + ' ' + i.length).join(', ') +
                  ']; ' +
                  marks.length +
                  ' marks: ' +
                  marks.join(' | '),
              );
            }
            if (phrase === 'longer release' || phrase === 'more')
              return call('kit_apply_ops', {
                ops: [
                  {
                    op: 'setValue',
                    node: 'aenv1',
                    port: 'release',
                    value: phrase === 'more' ? 1.2 : 0.6,
                  },
                ],
              });
            if (phrase === 'more resonance')
              return call('kit_apply_ops', {
                ops: [{ op: 'setValue', node: 'filter1', port: 'resonance', value: 3 }],
              });
            if (phrase === 'build a bass')
              return call('kit_apply_ops', {
                ops: [
                  { op: 'addNode', node: { id: 'bassVoice', type: 'kit.voiceIn' } },
                  { op: 'addNode', node: { id: 'bassOsc', type: 'den.oscillator' } },
                  { op: 'addNode', node: { id: 'bassMix', type: 'kit.voiceMix' } },
                  { op: 'addNode', node: { id: 'bassOut', type: 'kit.out' } },
                  connect('bassVoice', 'pitch', 'bassOsc', 'frequency'),
                  connect('bassOsc', 'out', 'bassMix', 'in'),
                  connect('bassMix', 'out', 'bassOut', 'left'),
                ],
              });
            if (phrase === 'acid team please')
              return ['Sound', 'Screen'].map(name => ({
                type: 'toolCall' as const,
                id: 'section-' + name,
                name: 'den_kit_section',
                arguments: { name: name.toLowerCase(), task: 'Shape the ' + name + ' section.' },
              }));
            if (phrase === 'Shape the Sound section.')
              return call('kit_claim_scope', { name: 'Sound', scope: { sound: 'all' } });
            if (phrase === 'Shape the Screen section.')
              return call('kit_claim_scope', { name: 'Screen', scope: { screen: 'all' } });
            if (phrase === 'make a photo screen')
              return call('kit_apply_ops', { ops: photoScreen });
            if (phrase === 'design the screen') return call('kit_get_plugin');
            if (phrase === 'make the accent red' || phrase === 'make it a little darker')
              return call('kit_apply_ops', {
                ops: [
                  {
                    op: 'setLook',
                    look: {
                      tokens:
                        phrase === 'make the accent red'
                          ? { accent: '#ff4d4d' }
                          : { bg: '#050506' },
                    },
                  },
                ],
              });
            if (phrase === 'silent model') {
              await pause(1600, undefined, { signal: options?.signal });
              return say('The instrument is ready.');
            }
            if (phrase === 'slow please' || phrase === 'slow down please') {
              await pause(2200, undefined, { signal: options?.signal });
              return call('kit_apply_ops', { ops: [cutoff(1500)] });
            }
            if (phrase === 'brighter') return call('kit_apply_ops', { ops: [cutoff(2400)] });
            if (phrase === 'add delay and open the filter')
              return call('kit_apply_ops', {
                ops: [
                  { op: 'addNode', node: { id: 'echo2', type: 'den.delayFx' } },
                  cutoff(1500),
                  level,
                ],
              });
            if (phrase === 'open the filter, then raise the level')
              return call('kit_apply_ops', { ops: [cutoff(1500)] });

            if (/what do you see[^\n]*\?$/i.test(text)) return call('kit_look', { as: 'seen' });
            return call('kit_get_patch');
          }
          if (last?.role !== 'toolResult') return say('Ready.');
          const result = last.content.flatMap(c => (c.type === 'text' ? [c.text] : [])).join('');
          if (last.isError) {
            errors.push(result);
            return say('The edit could not finish.');
          }
          if (phrase?.startsWith('Shape the ') && phrase.endsWith(' section.')) {
            if (last.toolName === 'kit_claim_scope') {
              const ops: JsonObject[] = phrase.includes('Sound')
                ? [
                    { op: 'setValue', node: 'filter1', port: 'resonance', value: 3 },
                    {
                      op: 'addNode',
                      node: { type: 'den.lfo', id: 'lfo2', label: 'Acid modulation' },
                    },
                  ]
                : [
                    {
                      op: 'setLook',
                      look: { tokens: { bg: '#000000', fg: '#39ff14', accent: '#39ff14' } },
                    },
                    {
                      op: 'addElement',
                      element: {
                        kind: 'text',
                        text: 'ACID',
                        rect: { x: 40, y: 24, w: 300, h: 56 },
                        textStyle: { size: 40, color: 'accent' },
                      },
                    },
                  ];
              return call('kit_apply_ops', { ops });
            }
            await pause(1800, undefined, { signal: options?.signal });
            return say('Finished my section.');
          }
          if (phrase === 'acid team please') {
            // The parent checks the combined instrument after both sections land.
            if (last.toolName === 'den_kit_section')
              return [
                ...call('kit_look', {}, 'section-layout'),
                ...call('kit_listen', { phrase: 'bass', seconds: 1.5 }, 'section-sound'),
              ];
            if (
              (last.toolName === 'kit_look' || last.toolName === 'kit_listen') &&
              ['kit_look', 'kit_listen'].every(name =>
                outputs.some(o => o.toolName === name && !o.isError),
              )
            )
              return call('kit_finish', { summary: 'Built an acid bass and a neon screen' });
          }
          if (last.toolName === 'kit_look') {
            const image = last.content.find(c => c.type === 'image');
            looks.push({
              text: result,
              types: last.content.map(c => c.type),
              mime: image?.mimeType,
              prefix: image?.data.slice(0, 16),
            });
          }
          if (phrase === 'design the screen') {
            if (last.toolName === 'kit_get_plugin' && result.includes('Look tokens:'))
              return call('kit_ui_reference', { topic: 'skins', control: 'knob' });
            if (last.toolName === 'kit_ui_reference')
              return call('kit_apply_ops', { ops: nightScreen });
            if (last.toolName === 'kit_apply_ops') return call('kit_look');
            if (last.toolName === 'kit_look') {
              const fixes = correctLayout(result);
              if (fixes.length && outputs.length < 6) return call('kit_apply_ops', { ops: fixes });
              // Wiring the three knobs changed the sound graph too.
              if (result.includes('found nothing to fix'))
                return call('kit_listen', { phrase: 'bass', seconds: 1.5 });
            }
            if (last.toolName === 'kit_listen')
              return call('kit_finish', {
                summary:
                  'Built a night-drive screen (fixed ' +
                  correctLayout(looks.at(-2)?.text ?? '').length +
                  ' issues found by the checks)',
              });
            return say('Finished the screen.');
          }
          if (phrase === 'make a photo screen' && last.toolName === 'kit_apply_ops')
            return call('kit_look');
          if (
            (phrase === 'make the accent red' || phrase === 'make it a little darker') &&
            last.toolName === 'kit_apply_ops'
          )
            return call('kit_look');
          if (
            (phrase === 'make the accent red' || phrase === 'make it a little darker') &&
            last.toolName === 'kit_look'
          )
            return call('kit_finish', {
              summary: phrase === 'make the accent red' ? 'accent colour → red' : 'darker screen',
            });
          if (last.toolName === 'kit_look') {
            const types = last.content.map(c => c.type);
            pictures.push(types);
            return say(
              (types.includes('image') ? 'picture: ' : 'no picture: ') + result.slice(0, 400),
            );
          }
          if (
            phrase === 'add delay and open the filter' ||
            phrase === 'open the filter, then raise the level'
          ) {
            if (outputs.length === 1) {
              await pause(1100, undefined, { signal: options?.signal });
              if (phrase === 'open the filter, then raise the level')
                return call('kit_apply_ops', { ops: [level] });
            }
            return say('Opened the filter.');
          }
          if (phrase === 'slow please' || phrase === 'brighter') return say('Changed the cutoff.');
          if (phrase === 'wobble the cutoff') {
            if (last.toolName === 'kit_get_patch') return call('kit_apply_ops', { ops: wobble });
            if (last.toolName === 'kit_apply_ops')
              return call('kit_listen', { phrase: 'bass', seconds: 2 });
            if (last.toolName === 'kit_listen') {
              const image = last.content.find(c => c.type === 'image');
              if (image && result.includes('peak'))
                spectra.push({
                  types: last.content.map(c => c.type),
                  mime: image.mimeType,
                  prefix: image.data.slice(0, 16),
                });
              return call('kit_finish', {
                summary: 'Added an LFO that wobbles the cutoff (checked by listening).',
              });
            }
            return say('Done.');
          }
          const parts = text.endsWith('make the sound core a part and layer another instance');
          const supersaw = text.endsWith('make it a supersaw');
          if (!parts && !supersaw)
            return say('An oscillator goes through a filter and an amplitude envelope.');
          if (outputs.length === 1) {
            if (!result.includes('"osc1"')) {
              errors.push('Missing oscillator');
              return say('No oscillator.');
            }
            return call('kit_apply_ops', {
              ops: parts
                ? [{ op: 'makePart', ids: ['osc1', 'filter1'], name: 'Core', id: 'core' }]
                : stack,
            });
          }
          if (parts && outputs.length === 2) return call('kit_apply_ops', { ops: layer });
          if (supersaw && outputs.length === 2) return call('kit_get_patch');
          if (outputs.length === 3) {
            if (supersaw && !result.includes('×7')) errors.push('Stack missing in patch');
            return call('kit_listen', { phrase: 'bass', seconds: 1.5 });
          }
          if (last.toolName === 'kit_listen') {
            if (/"silent"\s*:\s*true/.test(result)) errors.push('The instrument is silent');
            return call('kit_finish', {
              summary: parts
                ? 'Made a Core part and layered another instance'
                : 'Layered seven saw waves and slightly detuned each one',
            });
          }
          return say('Done.');
        }),
      ),
    secret: async () => undefined,
    enable: async () => ({
      catalog: [{ id: 'studio', name: 'Studio', images: true, contextWindow: 32000 }],
    }),
    usage: async () => {},
    save: () => {},
  });
  return {
    host,
    calls: () => modelCalls,
    requests,
    toolResults,
    inputs,
    errors,
    pictures,
    looks,
    spectra,
    close: () => rm(directory, { recursive: true, force: true }),
  };
}
