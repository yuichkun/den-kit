// Audio assets reach the sound, with the real den blocks, rendered offline and
// checked against the samples that were sent: a sampler plays the two channels of
// its sound on each note, a sound that arrives while a sampler's gate is on plays from its
// start, a codebox reads an asset's audio and bytes through @den-kit/assets, and
// pointing a sampler at another sound does not change the program.
import { beforeAll, describe, expect, it } from 'vite-plus/test';
import { renderOffline } from '@unworklet/offline';
import { catalog } from '../../src/sound/blocks/index.ts';
import { MIN_ASSET_FRAMES, assetCapacity, audioChunks } from '../../src/sound/assets.ts';
import { currentAssets, generate } from '../../src/sound/codegen.ts';
import { evaluate } from '../../src/sound/compile/evaluate.ts';
import { sha256 } from '../../src/work/files.ts';
import { applyIntents, type Intent } from '../../src/work/ops.ts';
import { makeSaveRecord, readSaveRecord, serializeDocument } from '../../src/work/persistence.ts';
import { emptyDocument, type PatchDocument } from '../../src/work/schema.ts';
import { loadRegistry } from '../helpers/registry.ts';

let registry: Record<string, unknown>;
beforeAll(async () => {
  registry = await loadRegistry();
});

const wire = (a: string, b: string): Intent => ({
  op: 'connect',
  from: { node: a.split('.')[0]!, port: a.split('.')[1]! },
  to: { node: b.split('.')[0]!, port: b.split('.')[1]! },
});
async function asset(path: string, mime: string): Promise<Intent> {
  const bytes = new TextEncoder().encode(path);
  return {
    op: 'addAsset',
    asset: { id: path, name: path.slice(7), mime, bytes: bytes.length, hash: await sha256(bytes) },
  };
}
const params = (values: Record<string, number>) =>
  Object.fromEntries(Object.entries(values).map(([k, v]) => [k, [v]]));
/** Samples that never cross zero, so the first one played is easy to find. */
const ramp = (n: number, from: number, to: number) =>
  new Float32Array(n).map((_, i) => from + ((to - from) * i) / n);

async function work(intents: Intent[]): Promise<PatchDocument> {
  return applyIntents(
    emptyDocument('t', 't'),
    [
      await asset('assets/tone.wav', 'audio/wav'),
      await asset('assets/other.wav', 'audio/wav'),
      await asset('assets/table.bin', 'application/octet-stream'),
      ...intents,
    ],
    catalog,
  ).doc;
}

describe('a sampler plays an audio asset', () => {
  async function samplerWork(port = 'out') {
    return work([
      {
        op: 'addNode',
        node: {
          id: 'voice1',
          type: 'kit.voiceIn',
          config: { mode: 'poly', capacity: 2, heldCapacity: 4 },
        },
      },
      {
        op: 'addNode',
        node: { id: 'sampler1', type: 'den.samplePlayer', config: { sound: 'assets/tone.wav' } },
      },
      { op: 'addNode', node: { id: 'vca1', type: 'kit.mul' } },
      { op: 'addNode', node: { id: 'mix1', type: 'kit.voiceMix' } },
      { op: 'addNode', node: { id: 'out1', type: 'kit.out' } },
      wire(`sampler1.${port}`, 'vca1.a'),
      wire('voice1.velocity', 'vca1.b'),
      wire('vca1.out', 'mix1.in'),
      wire('mix1.out', 'out1.left'),
    ]);
  }

  it('each note plays the samples it was sent, from the start', async () => {
    const doc = await samplerWork();
    const g = generate(doc, catalog);
    expect(g.issues.filter(i => i.severity === 'error')).toEqual([]);
    expect(currentAssets(doc, catalog, g)).toEqual([
      {
        slot: {
          event: 'kitAsset0',
          kind: 'left',
          node: 'sampler1',
          config: 'sound',
          capacity: MIN_ASSET_FRAMES,
        },
        path: 'assets/tone.wav',
      },
      {
        slot: {
          event: 'kitAsset1',
          kind: 'right',
          node: 'sampler1',
          config: 'sound',
          capacity: MIN_ASSET_FRAMES,
        },
        path: 'assets/tone.wav',
      },
    ]);
    const sound = ramp(4000, 0.25, 0.75);
    const { processor } = evaluate(g.source, registry);
    const result = await renderOffline(processor, {
      sampleRate: 48000,
      duration: 0.12,
      params: params(g.values),
      messages: [
        { name: 'kitAsset0', payload: { data: sound, offset: 0 }, atQuantum: 0 },
        { name: 'kitAsset1', payload: { data: sound, offset: 0 }, atQuantum: 0 },
      ],
      events: [
        {
          name: 'midi',
          atSample: 512,
          payload: { type: 'noteOn', note: 60, velocity: 127, channel: 0 },
        },
      ],
    });
    const out = result.outputs.main![0]!;
    const start = out.findIndex(s => Math.abs(s) > 1e-6);
    expect(start).toBeGreaterThanOrEqual(512);
    expect(start).toBeLessThan(512 + 4);
    for (let k = 0; k < 4000; k++) expect(out[start + k]).toBeCloseTo(sound[k]!, 5);
    // One-shot: after the sound it is silent.
    expect(out[start + 4100]).toBe(0);
  });

  const off = 1024;
  async function released(sampleRate: number, extra: Intent[], patch?: PatchDocument) {
    // A steady sound isolates the fade on the left. Velocity on the right
    // stays high until Voice Mix frees the voice at a render block boundary.
    const data = new Float32Array(4096).fill(0.5);
    const doc = applyIntents(
      patch ?? (await samplerWork()),
      [
        { op: 'addNode', node: { id: 'monitor', type: 'kit.voiceMix' } },
        wire('voice1.velocity', 'monitor.in'),
        wire('monitor.out', 'out1.right'),
        ...extra,
      ],
      catalog,
    ).doc;
    const g = generate(doc, catalog);
    expect(g.issues.filter(i => i.severity === 'error')).toEqual([]);
    const { processor } = evaluate(g.source, registry);
    const result = await renderOffline(processor, {
      sampleRate,
      duration: 0.05,
      params: params(g.values),
      messages: [
        { name: 'kitAsset0', payload: { data, offset: 0 }, atQuantum: 0 },
        { name: 'kitAsset1', payload: { data, offset: 0 }, atQuantum: 0 },
      ],
      events: [
        {
          name: 'midi',
          atSample: 0,
          payload: { type: 'noteOn', note: 60, velocity: 127, channel: 0 },
        },
        {
          name: 'midi',
          atSample: off,
          payload: { type: 'noteOff', note: 60, velocity: 0, channel: 0 },
        },
      ],
    });
    const out = result.outputs.main![0]!;
    const voice = result.outputs.main![1]!;
    expect(out[off - 1]).toBe(0.5);
    expect(voice[off - 1]).toBe(1);
    return { out, voice, issues: g.issues };
  }

  it('fades over the full release on note-off and frees the voice, including when looping', async () => {
    for (const [sampleRate, ms] of [
      [48000, undefined],
      [44100, 10],
      [48000, 0],
    ] as const) {
      const { out, voice } = await released(
        sampleRate,
        ms === undefined
          ? []
          : [
              { op: 'setConfig', node: 'sampler1', key: 'releaseMs', value: ms },
              { op: 'setConfig', node: 'sampler1', key: 'loop', value: true },
              wire('voice1.gate', 'sampler1.gate'),
            ],
      );
      const frames = Math.round(((ms ?? 5) * sampleRate) / 1000);
      for (let k = 0; k < frames; k++)
        expect(out[off + k]).toBeCloseTo(0.5 * (1 - (k + 1) / frames), 6);
      expect(out.subarray(off + frames).every(s => s === 0)).toBe(true);
      expect(voice[off + frames + 128]).toBe(0);
    }
  });

  it('finishes the same fade through a Value as through a direct note gate', async () => {
    const direct = await released(48000, [wire('voice1.gate', 'sampler1.gate')]);
    const through = await released(48000, [
      { op: 'addNode', node: { id: 'pass', type: 'kit.value' } },
      wire('voice1.gate', 'pass.value'),
      wire('pass.out', 'sampler1.gate'),
    ]);
    expect(through.out[off + 160]).toBeGreaterThan(0);
    expect(through.out).toEqual(direct.out);
    expect(through.voice).toEqual(direct.voice);
  });

  it('waits for a gate delayed by one sample through History', async () => {
    const { out, voice } = await released(48000, [
      { op: 'addNode', node: { id: 'history', type: 'kit.history' } },
      wire('voice1.gate', 'history.in'),
      wire('history.out', 'sampler1.gate'),
    ]);
    expect(out[off]).toBe(0.5);
    for (let k = 1; k <= 240; k++) expect(out[off + k]).toBeCloseTo(0.5 * (1 - k / 240), 6);
    expect(voice[off + 384]).toBe(0);
  });

  it('keeps an immediate stop in a saved Sampler with no release setting', async () => {
    const saved = JSON.parse(serializeDocument(await samplerWork()));
    delete saved.nodes.sampler1.config.releaseMs;
    const restored = readSaveRecord(makeSaveRecord(saved), catalog);
    if (!restored.ok) throw Error(restored.error);
    expect(restored.doc.nodes.sampler1!.config).not.toHaveProperty('releaseMs');
    const { out, voice } = await released(48000, [], restored.doc);
    expect(out.subarray(off).every(s => s === 0)).toBe(true);
    expect(voice[off + 128]).toBe(0);
    expect(restored.doc.nodes.sampler1!.config).not.toHaveProperty('releaseMs');
  });

  it('respects a wired done and never holds the voice open for a separately gated loop', async () => {
    const wired = await released(48000, [wire('voice1.velocity', 'mix1.done')]);
    expect(wired.voice[off + 128]).toBe(0);
    // The second Voice Mix on the monitor shares the first one's completion signal.
    expect(wired.issues.some(issue => issue.code === 'mix-done-default')).toBe(false);
    const held = await released(48000, [
      { op: 'setConfig', node: 'sampler1', key: 'loop', value: true },
      { op: 'addNode', node: { id: 'hold', type: 'ui.toggle', values: { value: true } } },
      wire('hold.out', 'sampler1.gate'),
    ]);
    expect(held.voice[off + 128]).toBe(0);
    // Even a cable from Voice In can stay high after note-off.
    const latched = await released(48000, [
      { op: 'setConfig', node: 'sampler1', key: 'loop', value: true },
      { op: 'addNode', node: { id: 'bias', type: 'kit.add', values: { b: 1 } } },
      wire('voice1.gate', 'bias.a'),
      wire('bias.out', 'sampler1.gate'),
    ]);
    expect(latched.voice[off + 128]).toBe(0);
  });

  it('left and right play the two channels of the sound, and out their mean', async () => {
    const left = ramp(4000, 0.25, 0.75);
    const right = ramp(4000, 0.2, 0.1);
    const played = async (port: string) => {
      const g = generate(await samplerWork(port), catalog);
      expect(g.issues.filter(i => i.severity === 'error')).toEqual([]);
      const { processor } = evaluate(g.source, registry);
      const result = await renderOffline(processor, {
        sampleRate: 48000,
        duration: 0.1,
        params: params(g.values),
        messages: [
          { name: 'kitAsset0', payload: { data: left, offset: 0 }, atQuantum: 0 },
          { name: 'kitAsset1', payload: { data: right, offset: 0 }, atQuantum: 0 },
        ],
        events: [
          {
            name: 'midi',
            atSample: 0,
            payload: { type: 'noteOn', note: 60, velocity: 127, channel: 0 },
          },
        ],
      });
      const out = result.outputs.main![0]!;
      const start = out.findIndex(s => Math.abs(s) > 1e-6);
      return out.slice(start, start + 4000);
    };
    const [l, r, mean] = [await played('left'), await played('right'), await played('out')];
    for (let k = 0; k < 4000; k++) {
      expect(l[k]).toBeCloseTo(left[k]!, 5);
      expect(r[k]).toBeCloseTo(right[k]!, 5);
      expect(mean[k]).toBeCloseTo((left[k]! + right[k]!) / 2, 5);
    }
  });

  it('without samples it is silent, and pointing it at another sound does not change the program', async () => {
    const doc = await samplerWork();
    const g = generate(doc, catalog);
    const { processor } = evaluate(g.source, registry);
    const result = await renderOffline(processor, {
      sampleRate: 48000,
      duration: 0.05,
      params: params(g.values),
      events: [
        {
          name: 'midi',
          atSample: 0,
          payload: { type: 'noteOn', note: 60, velocity: 127, channel: 0 },
        },
      ],
    });
    expect(result.outputs.main![0]!.every(s => s === 0)).toBe(true);
    const other = applyIntents(
      doc,
      [{ op: 'setConfig', node: 'sampler1', key: 'sound', value: 'assets/other.wav' }],
      catalog,
    ).doc;
    const g2 = generate(other, catalog);
    expect(g2.hash).toBe(g.hash);
    expect(currentAssets(other, catalog, g2)[0]!.path).toBe('assets/other.wav');
  });

  it('keeps one-shots out of effects until the shared start, including a reverse sound', async () => {
    const doc = await work([
      { op: 'addNode', node: { id: 'out1', type: 'kit.out' } },
      ...['kitWaiting', 'kitStart'].flatMap((id, i): Intent[] => [
        {
          op: 'addNode',
          node: {
            id,
            type: 'den.samplePlayer',
            config: { sound: 'assets/tone.wav', loop: false },
            values: { gate: true, rate: i ? -1 : 1 },
          },
        },
        wire(id + '.out', i ? 'out1.right' : 'out1.left'),
      ]),
    ]);
    const g = generate(doc, catalog);
    const { processor } = evaluate(g.source, registry);
    const sound = ramp(48000, 0.01, 0.02);
    const chunks = audioChunks(
      { numberOfChannels: 1, length: sound.length, getChannelData: () => sound },
      'left',
      MIN_ASSET_FRAMES,
    );
    const start = 50;
    const result = await renderOffline(processor, {
      sampleRate: 48000,
      duration: 1.2,
      params: params(g.values),
      messages: [
        { name: 'kitStartSamplers', payload: { value: 0 }, atQuantum: 0 },
        ...chunks.flatMap((payload, k) =>
          g.assets.map(slot => ({ name: slot.event, payload, atQuantum: 1 + 10 * k })),
        ),
        { name: 'kitStartSamplers', payload: { value: 1 }, atQuantum: start },
      ],
    });
    for (const [i, channel] of result.outputs.main!.entries()) {
      // Even a muted node can leave a second copy of a burst in a downstream delay.
      expect(channel.subarray(0, start * 128).every(v => v === 0)).toBe(true);
      const heard = channel.subarray(start * 128);
      expect(sound.every((sample, k) => heard[i ? sound.length - 1 - k : k] === sample)).toBe(true);
      expect(heard.subarray(sound.length).every(v => v === 0)).toBe(true);
    }
  });

  it('restarts only the Samplers replacing a shared sound, from the end of the complete file', async () => {
    const doc = await work([
      { op: 'addNode', node: { id: 'out1', type: 'kit.out' } },
      { op: 'addNode', node: { id: 'sum1', type: 'kit.add' } },
      ...['a', 'b'].flatMap((side): Intent[] => [
        {
          op: 'addNode',
          node: {
            id: 'reverse' + side,
            type: 'den.samplePlayer',
            config: { sound: 'assets/tone.wav', loop: false },
            values: { gate: true, rate: -1 },
          },
        },
        wire('reverse' + side + '.out', 'sum1.' + side),
      ]),
      {
        op: 'addNode',
        node: {
          id: 'reference',
          type: 'den.samplePlayer',
          config: { sound: 'assets/other.wav', loop: true },
          values: { gate: true },
        },
      },
      wire('sum1.out', 'out1.left'),
      wire('reference.out', 'out1.right'),
    ]);
    const g = generate(doc, catalog);
    const { processor } = evaluate(g.source, registry);
    const loop = ramp(9600, 0.01, 0.02);
    const sound = new Float32Array(48000);
    sound.set(ramp(48000 - 32768, 0.01, 0.025), 32768);
    const chunks = audioChunks(
      { numberOfChannels: 1, length: sound.length, getChannelData: () => sound },
      'left',
      MIN_ASSET_FRAMES,
    );
    const reverse = g.assets.filter(slot => slot.node !== 'reference');
    expect(reverse).toHaveLength(4);
    const start = 20;
    const result = await renderOffline(processor, {
      sampleRate: 48000,
      duration: 1.1,
      params: params(g.values),
      messages: [
        ...g.assets.map(({ event, node }) => ({
          name: event,
          payload: { data: node === 'reference' ? loop : new Float32Array(1), offset: 0, batch: 0 },
          atQuantum: 0,
        })),
        // A superseded read has already sent part of its file.
        ...reverse.map(({ event }) => ({
          name: event,
          payload: { ...chunks[0]!, batch: -1 },
          atQuantum: 2,
        })),
        ...chunks.flatMap((chunk, k) =>
          reverse.map(({ event }, i) => ({
            name: event,
            payload: { ...chunk, batch: k === chunks.length - 1 ? 2 : -1 },
            atQuantum: 4 + 4 * k + i,
          })),
        ),
        { name: 'kitAssetsReady', payload: { batch: 1 }, atQuantum: 10 },
        { name: 'kitAssetsReady', payload: { batch: 1 }, atQuantum: 17 },
        { name: 'kitAssetsReady', payload: { batch: 2 }, atQuantum: start },
      ],
    });
    const [left, right] = result.outputs.main!;
    expect(left!.subarray(0, start * 128).every(v => v === 0)).toBe(true);
    expect(sound.every((v, i) => left![start * 128 + sound.length - i - 1] === v * 2)).toBe(true);
    const first = right!.findIndex(v => v !== 0);
    expect(first).toBeLessThan(4);
    expect(right!.subarray(first).every((v, i) => v === loop[i % loop.length])).toBe(true);
  });

  it('a sound that arrives while its gate is on plays from its start', async () => {
    const doc = await work([
      {
        op: 'addNode',
        node: {
          id: 'sampler1',
          type: 'den.samplePlayer',
          config: { sound: 'assets/tone.wav' },
          values: { gate: true },
        },
      },
      { op: 'addNode', node: { id: 'out1', type: 'kit.out' } },
      wire('sampler1.out', 'out1.left'),
    ]);
    const g = generate(doc, catalog);
    expect(g.issues.filter(i => i.severity === 'error')).toEqual([]);
    expect(g.values.sampler1_gate).toBe(1);
    const first = ramp(2000, 0.25, 0.75);
    const second = ramp(2000, -0.3, -0.6);
    const { processor } = evaluate(g.source, registry);
    // The gate is on from the start; the sound arrives later, as when a work opens, then another one replaces it.
    const result = await renderOffline(processor, {
      sampleRate: 48000,
      duration: 0.15,
      params: params(g.values),
      messages: [
        { name: 'kitAsset0', payload: { data: first, offset: 0 }, atQuantum: 4 },
        { name: 'kitAsset1', payload: { data: first, offset: 0 }, atQuantum: 4 },
        { name: 'kitAsset0', payload: { data: second, offset: 0 }, atQuantum: 30 },
        { name: 'kitAsset1', payload: { data: second, offset: 0 }, atQuantum: 30 },
        { name: 'kitStartSamplers', payload: { value: 1 }, atQuantum: 50 },
      ],
    });
    const out = result.outputs.main![0]!;
    const start = out.findIndex(s => Math.abs(s) > 1e-6);
    expect(start).toBeGreaterThanOrEqual(4 * 128);
    expect(start).toBeLessThan(4 * 128 + 4);
    for (let k = 0; k < 2000; k++) expect(out[start + k]).toBeCloseTo(first[k]!, 5);
    const again = out.findIndex((s, i) => i >= 30 * 128 && s < -1e-6);
    expect(again).toBeLessThan(30 * 128 + 4);
    for (let k = 0; k < 2000; k++) expect(out[again + k]).toBeCloseTo(second[k]!, 5);
    // The shared trigger starts on the very first sample of the block, just like a rising gate.
    for (let k = 0; k < 800; k++) expect(out[50 * 128 + k]).toBeCloseTo(second[k]!, 5);
  });
});

describe('a sound longer than the least a resident holds', () => {
  it('goes in chunks, plays to its end, and the processor says how many chunks arrived', async () => {
    const doc = await work([
      {
        op: 'addNode',
        node: {
          id: 'sampler1',
          type: 'den.samplePlayer',
          config: { sound: 'assets/tone.wav' },
          values: { gate: true },
        },
      },
      { op: 'addNode', node: { id: 'out1', type: 'kit.out' } },
      wire('sampler1.out', 'out1.left'),
    ]);
    const frames = 100_000;
    const g = generate(doc, catalog, { assetFrames: () => frames });
    const capacity = g.assets[0]!.capacity!;
    expect(capacity).toBe(assetCapacity(frames));
    expect(capacity).toBeGreaterThan(MIN_ASSET_FRAMES);
    const sound = ramp(frames, 0.1, 0.9);
    const chunks = audioChunks(
      { numberOfChannels: 1, length: frames, getChannelData: () => sound },
      'left',
      capacity,
    );
    // Both channels' chunks, as many to a quantum as the page has on their way at once.
    const messages = chunks.flatMap((payload, k) =>
      ['kitAsset0', 'kitAsset1'].map(name => ({ name, payload, atQuantum: Math.floor(k / 4) })),
    );
    const { processor } = evaluate(g.source, registry);
    const result = await renderOffline(processor, {
      sampleRate: 48000,
      duration: 2.2,
      params: params(g.values),
      messages,
    });
    const out = result.outputs.main![0]!;
    const start = out.findIndex(s => Math.abs(s) > 1e-6);
    expect(start).toBeLessThan(4);
    for (const k of [0, MIN_ASSET_FRAMES - 1, MIN_ASSET_FRAMES, 90_000, frames - 1])
      expect(out[start + k]).toBeCloseTo(sound[k]!, 5);
    expect(out[start + frames + 10]).toBe(0);
    const acked = result.events
      .filter(e => e.name === 'kitAssetAck')
      .reduce((n, e) => n + (e.payload as { chunks: number }).chunks, 0);
    expect(acked).toBe(messages.length);
  });
});

describe('a codebox reads assets through @den-kit/assets', () => {
  const code = `import { defineSubgraph, f32, i32, state, type Node } from '@unworklet/core';
import { audio, bytes } from '@den-kit/assets';

export default defineSubgraph((config: { sampleRate: number }) => {
  const tone = audio('assets/tone.wav');
  const table = bytes('assets/table.bin');
  const position = state.f64(0).named('position');
  return {
    tick(i: { in: Node<'f32'> }) {
      const p = position.read();
      position.write(p.add(1));
      return { out: tone.read(1, p).add(f32(table.at(i32(1))).mul(0.001)) };
    },
  };
});
`;

  it('reads the channel of the audio and the bytes it was sent', async () => {
    const doc = await work([
      { op: 'addNode', node: { id: 'box1', type: 'kit.codebox', code } },
      { op: 'addNode', node: { id: 'out1', type: 'kit.out' } },
      wire('box1.out', 'out1.left'),
    ]);
    const g = generate(doc, catalog);
    expect(g.issues.filter(i => i.severity === 'error')).toEqual([]);
    expect(g.assets).toEqual([
      { event: 'kitAsset0', kind: 'left', path: 'assets/tone.wav', capacity: MIN_ASSET_FRAMES },
      { event: 'kitAsset1', kind: 'right', path: 'assets/tone.wav', capacity: MIN_ASSET_FRAMES },
      { event: 'kitAsset2', kind: 'bytes', path: 'assets/table.bin' },
    ]);
    const left = ramp(2000, -0.5, -0.25);
    const right = ramp(2000, 0.25, 0.5);
    const table = new Uint8Array([9, 200, 7]);
    const { processor } = evaluate(g.source, registry);
    const result = await renderOffline(processor, {
      sampleRate: 48000,
      duration: 0.05,
      params: params(g.values),
      messages: [
        { name: 'kitAsset0', payload: { data: left, offset: 0 }, atQuantum: 0 },
        { name: 'kitAsset1', payload: { data: right, offset: 0 }, atQuantum: 0 },
        { name: 'kitAsset2', payload: { data: table, length: table.length }, atQuantum: 0 },
      ],
    });
    const out = result.outputs.main![0]!;
    for (let k = 0; k < 2000; k++) expect(out[k]).toBeCloseTo(right[k]! + 0.2, 5);
    // Past the end of the sound it reads 0, and the byte is still there.
    expect(out[2100]).toBeCloseTo(0.2, 5);
  });
});
