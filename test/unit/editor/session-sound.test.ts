// The sound of a version that could not start: the session says so where a patch that does not
// compile says it, until that version's sound starts, also when the same compiled sound is loaded
// again without a compile (audio started again, or a host's audio ran again).
import { describe, expect, it } from 'vite-plus/test';
import { KitSession } from '../../../src/editor/session.ts';
import { catalog } from '../../../src/sound/blocks/index.ts';
import type { AudioEngine } from '../../../src/sound/audio-engine.ts';
import type { WorkerLike } from '../../../src/sound/compile/compile-client.ts';
import type { Artifact } from '../../../src/sound/compile/protocol.ts';
import { starter } from '../../../src/work/starters.ts';

/** Every compile succeeds at once. */
function compiler(): WorkerLike {
  const worker: WorkerLike = {
    onmessage: null,
    onerror: null,
    postMessage(request) {
      const result = {
        hash: request.hash,
        meta: {},
        moduleSource: '',
        wasm: new ArrayBuffer(0),
        processorName: '',
        sampleRate: 48000,
        compileMs: 1200,
      } as unknown as Artifact;
      queueMicrotask(() => worker.onmessage?.({ data: { id: request.id, result } }));
    },
    terminate() {},
  };
  return worker;
}

/** An engine that runs, and cannot make the first `failures` sounds it is given. */
function engine(failures: number) {
  const fake = {
    running: true,
    currentHash: null as string | null,
    heldNotes: [] as number[],
    probeAnalysers: [],
    outAnalyser: null,
    start: async () => true,
    async load(artifact: Artifact) {
      if (failures-- > 0) throw new Error('No room for another processor.');
      fake.currentHash = artifact.hash;
    },
    setParam() {},
    setAssets() {},
    setTestSignal() {},
    unload() {},
  };
  return fake;
}

describe('a sound that could not start', () => {
  it('never reads a channel from another patch while its output still plays', () => {
    const sound = { ...engine(0), currentHash: 'other', probeAnalysers: [{}], outAnalyser: {} };
    const session = new KitSession({ storage: null, engine: sound as unknown as AudioEngine });
    expect(session.analyser(0)).toBeNull();
    expect(session.analyser('output')).toBe(sound.outAnalyser);
    sound.currentHash = session.generated.value.hash;
    expect(session.analyser(0)).toBe(sound.probeAnalysers[0]);
    expect(session.analyser(1)).toBeNull();
  });

  it('shows as an error until that version starts, also when its compiled sound is loaded again', async () => {
    const sound = engine(1);
    const session = new KitSession({
      storage: null,
      createWorker: () => compiler() as unknown as Worker,
      engine: sound as unknown as AudioEngine,
    });
    session.replace(starter('bass', catalog), 'Bass', false);
    await session.compileNow();
    expect(session.compile.value).toEqual({
      is: 'error',
      message: expect.stringMatching(/could not start.*No room for another processor/),
    });
    // Audio starts again: the compiled sound is loaded as it is, and it starts this time.
    expect(await session.enableAudio()).toBe(true);
    expect(sound.currentHash).toBe(session.generated.value.hash);
    expect(session.compile.value).toEqual({ is: 'ok' });
  });
});
