// A cable bypasses the parameter. Int still rounds each sample and Float passes it through.
import { expect, it } from 'vite-plus/test';
import { renderOffline } from '@unworklet/offline';
import { catalog } from '../../src/sound/blocks/index.ts';
import { generate } from '../../src/sound/codegen.ts';
import { evaluate } from '../../src/sound/compile/evaluate.ts';
import { applyIntents } from '../../src/work/ops.ts';
import { emptyDocument } from '../../src/work/schema.ts';
import { loadRegistry } from '../helpers/registry.ts';

it('rounds a cable to the nearest integer, taking ties towards positive infinity', async () => {
  const { doc } = applyIntents(
    emptyDocument(),
    [
      { op: 'addNode', node: { id: 'audio', type: 'kit.audioIn' } },
      { op: 'addNode', node: { id: 'whole', type: 'kit.value', config: { integer: true } } },
      { op: 'addNode', node: { id: 'real', type: 'kit.value' } },
      { op: 'addNode', node: { id: 'out1', type: 'kit.out' } },
      {
        op: 'connect',
        from: { node: 'audio', port: 'left' },
        to: { node: 'whole', port: 'value' },
      },
      { op: 'connect', from: { node: 'audio', port: 'left' }, to: { node: 'real', port: 'value' } },
      { op: 'connect', from: { node: 'whole', port: 'out' }, to: { node: 'out1', port: 'left' } },
      { op: 'connect', from: { node: 'real', port: 'out' }, to: { node: 'out1', port: 'right' } },
    ],
    catalog,
  );
  const { processor } = evaluate(generate(doc, catalog).source, await loadRegistry());
  const input = new Float32Array(128);
  input.set([-1.6, -1.5, -0.5, 0.35, 0.5, 1.5]);
  const result = await renderOffline(processor, {
    sampleRate: 48000,
    duration: input.length / 48000,
    inputs: { main: [input, input] },
  });
  const [whole, real] = result.outputs.main!;
  expect(Array.from(whole!.slice(0, 6))).toEqual([-2, -1, 0, 0, 1, 2]);
  expect(real).toEqual(input);
});
