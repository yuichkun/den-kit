import { afterEach, expect, it, vi } from 'vite-plus/test';
import { AssetError, AssetStore } from '../../../src/work/asset-store.ts';

const wav = new TextEncoder().encode('RIFF\0\0\0\0WAVE');
const meta = { name: 'a.wav', id: 'assets/a.wav', bytes: wav.length, mime: 'audio/wav' };
const signal = new AbortController().signal;

function audio(...channels: Float32Array[]) {
  return { numberOfChannels: channels.length, getChannelData: (i: number) => channels[i] };
}

function decoder() {
  const decode = vi.fn<() => Promise<ReturnType<typeof audio>>>();
  vi.stubGlobal(
    'OfflineAudioContext',
    class {
      decodeAudioData = decode;
    },
  );
  return decode;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

it('uses the validation decode for the whole file and all paths sharing its contents', async () => {
  const store = new AssetStore();
  const left = new Float32Array(48000 * 90);
  const right = new Float32Array(left.length);
  left[1] = -0.25;
  right[left.length / 2] = 0.125;
  right[left.length - 1] = -0.5;
  left[5] = Infinity;
  right[9] = NaN;
  const decode = decoder().mockResolvedValue(audio(left, right));
  const asset = await store.keep(meta.id, wav);
  expect(asset).toEqual({ ...meta, hash: expect.stringContaining('sha256-') });
  const expected = new Uint8Array(160);
  expected[0] = 128;
  expected[80] = 64;
  expected[159] = 255;
  expect(await store.waveform(asset, signal)).toEqual(expected);
  expect(await store.waveform({ ...asset, id: 'assets/b.wav' }, signal)).toEqual(expected);
  expect(decode).toHaveBeenCalledTimes(1);
});

it('still rejects an unreadable import and skips missing or unsupported files', async () => {
  const store = new AssetStore();
  const decode = decoder().mockRejectedValue(new Error('Invalid sound'));
  await expect(store.keep(meta.id, wav)).rejects.toThrow(AssetError);
  expect(await store.waveform({ ...meta, hash: 'missing' }, signal)).toBeNull();
  expect(
    await store.waveform({ ...meta, id: 'assets/other.aiff', hash: 'other' }, signal),
  ).toBeNull();
  expect(decode).toHaveBeenCalledTimes(1);
});

it('shares queued reads, cancels stale rows and measures a replacement at the same path', async () => {
  const readContent = vi.fn(async () => wav);
  const store = new AssetStore({ readContent, writeContent: async () => {} });
  const decode = decoder();
  let resolve!: (value: ReturnType<typeof audio>) => void;
  const first = new Promise<ReturnType<typeof audio>>(done => {
    resolve = done;
  });
  decode.mockReturnValueOnce(first).mockResolvedValue(audio(Float32Array.of(0)));
  const start = new AbortController();
  const skipped = new AbortController();
  const a = { ...meta, hash: 'first' };
  const pending = store.waveform(a, start.signal);
  await vi.waitFor(() => expect(decode).toHaveBeenCalledOnce());
  const b = store.waveform({ ...meta, hash: 'skipped' }, skipped.signal);
  const same = store.waveform(a, signal);
  const changed = store.waveform({ ...meta, hash: 'second' }, signal);
  skipped.abort();
  start.abort();
  expect(readContent).toHaveBeenCalledOnce();
  resolve(audio(Float32Array.of(-0.1, 0)));
  expect(await pending).toBeNull();
  expect(await b).toBeNull();
  expect(await same).toEqual(new Uint8Array(160).fill(255, 0, 80));
  expect(await changed).toEqual(new Uint8Array(160));
  expect(readContent.mock.calls).toEqual([['first'], ['second']]);
  expect(decode).toHaveBeenCalledTimes(2);
});

it('shares shipped paths and does not fetch outside the app', async () => {
  const store = new AssetStore();
  const fetch = vi.fn(async () => new Response(wav));
  vi.stubGlobal('fetch', fetch);
  decoder().mockResolvedValue(audio(Float32Array.of(1)));
  const peaks = new Uint8Array(160).fill(255);
  expect(await store.waveform({ ...meta, url: 'showcase/a.wav' }, signal)).toEqual(peaks);
  expect(await store.waveform({ ...meta, url: '/showcase/a.wav' }, signal)).toEqual(peaks);
  expect(await store.waveform({ ...meta, url: 'https://example.com/a.wav' }, signal)).toBeNull();
  expect(fetch).toHaveBeenCalledOnce();
});
