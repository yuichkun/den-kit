import { afterEach, expect, it, vi } from 'vite-plus/test';
import { AssetStore } from '../../../src/work/asset-store.ts';
import { soundDuration } from '../../../src/sound/duration.ts';

const readers = new Set<Metadata>();
class Metadata {
  src = '';
  preload = '';
  duration = 2.5;
  onloadedmetadata: (() => void) | null = null;
  onerror: (() => void) | null = null;
  constructor() {
    readers.add(this);
  }
  removeAttribute(name: string) {
    if (name === 'src') this.src = '';
  }
  load() {
    expect(this.src).toBe('');
    expect(this.onloadedmetadata).toBeNull();
    readers.delete(this);
  }
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  readers.clear();
});

it('shares metadata, limits concurrent reads and releases audio for a large list', async () => {
  vi.stubGlobal('Audio', Metadata);
  const sounds = Array.from({ length: 100 }, (_, i) => soundDuration('blob:' + i));
  expect(soundDuration('blob:0')).toBe(sounds[0]);
  expect(readers.size).toBe(2);
  let count = 0;
  while (readers.size && count < sounds.length) {
    expect(readers.size).toBeLessThanOrEqual(2);
    const reader = [...readers][0]!;
    expect(reader.preload).toBe('metadata');
    reader.onloadedmetadata!();
    count++;
  }
  expect(count).toBe(sounds.length);
  expect(readers.size).toBe(0);
  expect(await Promise.all(sounds)).toEqual(Array.from({ length: 100 }, () => 2.5));
  expect(await soundDuration('blob:0')).toBe(2.5);
  expect(readers.size).toBe(0);
});

it('releases failed and stalled reads and retries when a file becomes readable', async () => {
  vi.useFakeTimers();
  vi.stubGlobal('Audio', Metadata);
  const bad = soundDuration('blob:broken');
  const stalled = soundDuration('blob:stalled');
  const unknown = soundDuration('blob:unknown');
  [...readers][0]!.onerror!();
  const reader = [...readers].find(r => r.src === 'blob:unknown')!;
  reader.duration = Infinity;
  reader.onloadedmetadata!();
  await vi.runAllTimersAsync();
  expect(await Promise.all([bad, stalled, unknown])).toEqual([null, null, null]);
  expect(readers.size).toBe(0);
  const retry = soundDuration('blob:broken');
  [...readers][0]!.onloadedmetadata!();
  expect(await retry).toBe(2.5);
});

it('skips queued URLs released by Undo without blocking the next read', async () => {
  vi.stubGlobal('Audio', Metadata);
  const live = new Set(['blob:undo']);
  const one = soundDuration('blob:first');
  const two = soundDuration('blob:second');
  const undo = soundDuration('blob:undo', { holdUrl: url => (live.has(url) ? () => {} : null) });
  const next = soundDuration('blob:redo');
  live.clear();
  [...readers][0]!.onloadedmetadata!();
  expect(await undo).toBeNull();
  expect([...readers].map(r => r.src)).toEqual(['blob:second', 'blob:redo']);
  for (const reader of readers) reader.onloadedmetadata!();
  expect(await Promise.all([one, two, next])).toEqual([2.5, 2.5, 2.5]);
});

it('keeps an active metadata read alive through Undo and releases it on completion', async () => {
  vi.stubGlobal('Audio', Metadata);
  const bytes = Uint8Array.of(1, 2, 3);
  const store = new AssetStore({ readContent: async () => bytes, writeContent: async () => {} });
  const hash = await store.put(bytes);
  store.use([hash]);
  const asset = {
    id: 'assets/one.wav',
    name: 'one.wav',
    hash,
    bytes: bytes.length,
    mime: 'audio/wav',
  };
  const url = (await store.url(asset))!;
  const result = soundDuration(url, store);
  store.use([]);
  await Promise.resolve();
  expect(store.shows(url)).toBe(false);
  expect(store.holdUrl(url)).toBeNull();
  expect((await fetch(url)).ok).toBe(true);
  store.use([hash]);
  const restored = (await store.url(asset))!;
  expect(restored).not.toBe(url);
  [...readers][0]!.onloadedmetadata!();
  expect(await result).toBe(2.5);
  await expect(fetch(url)).rejects.toThrow();
  expect((await fetch(restored)).ok).toBe(true);
  store.use([]);
});
