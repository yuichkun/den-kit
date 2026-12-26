import { expect, it } from 'vite-plus/test';
import { catalog } from '../../../src/sound/blocks/index.ts';
import { makeSaveRecord, parseDocument, readSaveRecord } from '../../../src/work/persistence.ts';
import { emptyDocument, type ConfigValue, type PatchNode } from '../../../src/work/schema.ts';

function mixer(channels?: ConfigValue): PatchNode {
  return {
    id: 'mix1',
    type: 'kit.mix',
    pos: { x: 0, y: 0 },
    config: channels === undefined ? {} : { channels },
    values: {},
  };
}

it.each([undefined, 2, 3, 4, 5, 6, 7, 8])('keeps a Mixer saved with channels = %s', channels => {
  const mix1 = mixer(channels);
  const read = parseDocument({ ...emptyDocument(), nodes: { mix1 } }, catalog, 'import');
  if (!read.ok) throw new Error(read.error);
  expect(read.report).toEqual([]);
  expect(read.doc.nodes.mix1).toEqual(mix1);
  expect(catalog.inputs(read.doc.nodes.mix1!)).toHaveLength(2 * (channels ?? 4));
});

it('repairs an oversized Mixer before reading its cables, levels and published controls', () => {
  const nodes = {
    mix1: { ...mixer(100_000), values: { level8: 0.5, level9: 1 } },
    osc1: { type: 'den.oscillator' },
    knob1: { type: 'ui.knob', binding: { node: 'mix1', port: 'level8' } },
  };
  const cable = { from: { node: 'osc1', port: 'out' }, to: { node: 'mix1', port: 'in8' } };
  const edges = { e1: cable, e2: { ...cable, to: { node: 'mix1', port: 'in9' } } };
  const read = parseDocument({ ...emptyDocument(), nodes, edges }, catalog, 'import');
  if (!read.ok) throw new Error(read.error);
  const mix = read.doc.nodes.mix1!;
  expect(catalog.inputs(mix).length).toBe(16);
  expect(mix.config.channels).toBe(8);
  expect(mix.values).toEqual({ level8: 0.5 });
  expect(read.doc.nodes.knob1!.binding).toEqual(nodes.knob1.binding);
  expect(Object.values(read.doc.edges)).toMatchObject([cable]);
  expect(read.report.map(i => i.code)).toEqual([
    'repaired-config',
    'dropped-value',
    'dropped-edge',
  ]);
  expect(read.report[0]).toMatchObject({
    severity: 'warning',
    node: 'mix1',
    message: expect.stringMatching(/channels.*8/),
  });
  expect(readSaveRecord(makeSaveRecord(read.doc), catalog)).toEqual({ ...read, report: [] });
});

it.each([
  [0, 2],
  [-100, 2],
  [3.75, 3],
  [9, 8],
  ['100000', 8],
  ['invalid', 4],
] as const)('bounds Mixer ports and sound together for channels = %s', (channels, count) => {
  const mix = mixer(channels);
  const ports = catalog.inputs(mix);
  expect(ports.length).toBe(2 * count);
  const inputs = Object.fromEntries(ports.map(p => [p.id, p.id]));
  const emit = catalog.get(mix.type).prim!;
  expect(emit(inputs, mix, { sampleRate: '48000' })).toEqual(
    emit(inputs, mixer(count), { sampleRate: '48000' }),
  );

  const saved = makeSaveRecord({ ...emptyDocument(), nodes: { mix1: mix } });
  const read = readSaveRecord(saved, catalog);
  if (!read.ok) throw new Error(read.error);
  expect(read.doc.nodes.mix1!.config.channels).toBe(count);
  expect(read.report).toMatchObject([{ code: 'repaired-config', node: 'mix1' }]);
});
