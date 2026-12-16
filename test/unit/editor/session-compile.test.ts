// The state of the compile: a compile that finishes after the work changed to one with nothing to compile
// never writes over the state the work has now.
import { describe, expect, it } from 'vite-plus/test';
import { KitSession } from '../../../src/editor/session.ts';
import type { Artifact } from '../../../src/sound/compile/protocol.ts';
import { emptyDocument } from '../../../src/work/schema.ts';

interface FakeWorker {
  posted: Array<{ id: number; hash: string }>;
  postMessage(message: { id: number; hash: string }): void;
  terminate(): void;
  onmessage: ((event: { data: unknown }) => void) | null;
  onerror: null;
  onmessageerror: null;
}

describe('the state of the compile', () => {
  it('a compile that finishes when the work has nothing to compile leaves the state alone', async () => {
    let worker: FakeWorker | undefined;
    const k = new KitSession({
      storage: null,
      createWorker: () => {
        const w: FakeWorker = {
          posted: [],
          postMessage(message) {
            w.posted.push(message);
          },
          terminate() {},
          onmessage: null,
          onerror: null,
          onmessageerror: null,
        };
        worker = w;
        return w as never;
      },
      engine: { setParam() {}, setAssets() {}, unload() {}, running: false } as never,
    });
    k.loadStarter('bass');
    const first = k.compileNow();
    expect(k.compile.value).toEqual({ is: 'compiling' });
    const job = worker!.posted[0]!;
    k.replace(emptyDocument('Empty'), 'New patch');
    await k.compileNow();
    expect(k.compile.value).toEqual({ is: 'empty' });
    // The earlier compile goes on in the worker and finishes.
    const result = {
      hash: job.hash,
      meta: {},
      moduleSource: '',
      wasm: new ArrayBuffer(0),
      processorName: '',
      sampleRate: 48000,
      compileMs: 1,
    } as unknown as Artifact;
    worker!.onmessage!({ data: { id: job.id, result } });
    await first;
    expect(k.compile.value).toEqual({ is: 'empty' });
  });
});
