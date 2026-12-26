// Steady inputs make the gain on both outputs measurable once the detector settles.
import { renderOffline } from '@unworklet/offline';
import { beforeAll, expect, it } from 'vite-plus/test';
import { catalog } from '../../src/sound/blocks/index.ts';
import { generate } from '../../src/sound/codegen.ts';
import { evaluate } from '../../src/sound/compile/evaluate.ts';
import { applyIntents, type Intent } from '../../src/work/ops.ts';
import { emptyDocument } from '../../src/work/schema.ts';
import { loadRegistry } from '../helpers/registry.ts';

let registry: Record<string, unknown>;
beforeAll(async () => {
  registry = await loadRegistry();
});

async function levels(
  operation: string,
  left: number,
  right?: number,
  sidechain: { sidechainLeft?: number; sidechainRight?: number } = {},
) {
  const intents: Intent[] = [
    { op: 'addNode', node: { id: 'in1', type: 'kit.audioIn' } },
    { op: 'addNode', node: { id: 'dyn1', type: 'den.dynamics', config: { operation } } },
    { op: 'addNode', node: { id: 'out1', type: 'kit.out' } },
  ];
  for (const port of ['left', 'right']) {
    if (port === 'left' || right !== undefined)
      intents.push({ op: 'connect', from: { node: 'in1', port }, to: { node: 'dyn1', port } });
    intents.push({ op: 'connect', from: { node: 'dyn1', port }, to: { node: 'out1', port } });
  }
  for (const [port, value] of Object.entries(sidechain)) {
    intents.push(
      { op: 'addNode', node: { id: port, type: 'kit.value', values: { value } } },
      { op: 'connect', from: { node: port, port: 'out' }, to: { node: 'dyn1', port } },
    );
  }
  const { doc } = applyIntents(emptyDocument(), intents, catalog);
  const g = generate(doc, catalog);
  const { processor } = evaluate(g.source, registry);
  const frames = 128 * 100;
  const signal = (value: number) => new Float32Array(frames).fill(value);
  const result = await renderOffline(processor, {
    sampleRate: 48000,
    duration: frames / 48000,
    inputs: { main: [signal(left), signal(right ?? 0)] },
    params: Object.fromEntries(Object.entries(g.values).map(([k, v]) => [k, [v]])),
  });
  return result.outputs.main!.map(channel => channel[frames - 1]);
}

// At full scale the default 4:1 ratio removes three quarters of the 18 dB above threshold.
const compressed = 10 ** (-13.5 / 20);
it.each([
  { operation: 'compressor', gain: compressed },
  { operation: 'gate', gain: 1 },
  { operation: 'expander', gain: 1 },
  { operation: 'duck', gain: 0.001 },
])('$operation detects either side with no sidechain', async ({ operation, gain }) => {
  const [left, silentRight] = await levels(operation, 1, 0);
  const [silentLeft, right] = await levels(operation, 0, 1);
  expect(left).toBeCloseTo(gain, 5);
  expect(right).toBeCloseTo(left, 5);
  expect([silentLeft, silentRight]).toEqual([0, 0]);
});

it('links both gains to the louder channel and duplicates a mono input', async () => {
  const [quiet, loud] = await levels('compressor', 0.1, 1);
  expect(loud).toBeCloseTo(compressed, 5);
  expect(quiet).toBeCloseTo(loud * 0.1, 5);
  const [left, right] = await levels('compressor', 1);
  expect(left).toBeCloseTo(compressed, 5);
  expect(right).toBe(left);
});

it.each(['sidechainLeft', 'sidechainRight'])(
  'a single cable to %s takes over detection',
  async port => {
    expect(await levels('compressor', 1, 0.5, { [port]: 0 })).toEqual([1, 0.5]);
    const [left] = await levels('compressor', 0.1, 0, { [port]: 1 });
    expect(left).toBeCloseTo(0.1 * compressed, 5);
  },
);

it.each([
  { sidechainLeft: 0, sidechainRight: 1 },
  { sidechainLeft: 1, sidechainRight: 0 },
])('detects the louder of SC L ($sidechainLeft) and SC R ($sidechainRight)', async sidechain => {
  const [left] = await levels('compressor', 0.1, 0, sidechain);
  expect(left).toBeCloseTo(0.1 * compressed, 5);
});
