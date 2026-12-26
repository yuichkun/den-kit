// A file the AI imports from a URL is named by the name it gives, or else by the
// URL's last part: escapes in it read as UTF-8 where they are, and stay as written
// where they are not (a name in Shift_JIS, a bare %), instead of failing the import.
import { describe, expect, it, vi } from 'vite-plus/test';
import { KitSession } from '../../../src/editor/session.ts';
import type { Fetch, Host } from '../../../src/host/index.ts';

/** A WAV's first bytes: enough for the file to be taken as a sound. */
const WAV = new Uint8Array([...new TextEncoder().encode('RIFF\0\0\0\0WAVE'), 0]);
const session = (get: Fetch['get'] = async url => ({ bytes: WAV, type: 'audio/wav', url })) =>
  new KitSession({
    storage: null,
    createWorker: () =>
      ({
        postMessage() {},
        terminate() {},
        onmessage: null,
        onerror: null,
        onmessageerror: null,
      }) as never,
    engine: { setParam() {}, setAssets() {}, unload() {}, running: false } as never,
    host: {
      fetch: { get },
    } as unknown as Host,
  });

describe('a file imported from a URL', () => {
  it('passes the requested redirect limit to the host for each import', async () => {
    const get = vi.fn<Fetch['get']>(async url => ({ bytes: WAV, type: 'audio/wav', url }));
    const k = session(get);
    const url = 'https://sounds.example/rain.wav';
    await k.importFromUrl(url, undefined, 'same-origin');
    await k.importFromUrl(url);
    expect(get.mock.calls.map(call => call[2])).toEqual(['same-origin', undefined]);
  });

  it('takes the name given, whatever the URL holds', async () => {
    const k = session();
    const { asset } = await k.importFromUrl('https://example.com/%83L%83b%83N.wav', 'kick.wav');
    expect(asset.id).toBe('assets/kick.wav');
  });

  it('without a name, reads the URL as written where its escapes are not UTF-8', async () => {
    const k = session();
    const sjis = await k.importFromUrl('https://example.com/%83L%83b%83N.wav');
    const percent = await k.importFromUrl('https://example.com/100%.wav');
    for (const { asset } of [sjis, percent]) expect(asset.id).toMatch(/^assets\/[\w .@+-]+\.wav$/);
    expect(percent.asset.id).toBe('assets/100.wav');
  });

  it('without a name, reads UTF-8 escapes as the characters they are', async () => {
    const k = session();
    const { asset } = await k.importFromUrl(
      'https://example.com/kick%20%E3%82%AD%E3%83%83%E3%82%AF.wav',
    );
    expect(asset.id).toBe('assets/kick.wav');
  });
});
