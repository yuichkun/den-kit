// The compile status the toolbar shows: a compile still on its way when the work changed to one with nothing to
// compile never writes its progress over what the toolbar says now.
import { describe, expect, it } from 'vite-plus/test';
import { KitSession } from '../../../src/editor/session.ts';
import { emptyDocument } from '../../../src/work/schema.ts';

interface FakeWorker {
  posted: Array<{ id: number }>;
  postMessage(message: { id: number }): void;
  terminate(): void;
  onmessage: ((event: { data: unknown }) => void) | null;
  onerror: null;
  onmessageerror: null;
}

describe('the compile status', () => {
  it('a compile still running when the work has nothing to compile leaves its status and message alone', async () => {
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
    void k.compileNow();
    expect(k.compileStatus.value).toBe('compiling');
    const job = worker!.posted[0]!.id;
    k.replace(emptyDocument('Empty'), 'New patch');
    await k.compileNow();
    expect(k.compileStatus.value).toBe('empty');
    const message = k.compileMessage.value;
    // The earlier compile goes on in the worker and reports a phase.
    worker!.onmessage!({ data: { id: job, phase: 'Linking' } });
    expect(k.compileStatus.value).toBe('empty');
    expect(k.compileMessage.value).toBe(message);
  });
});
