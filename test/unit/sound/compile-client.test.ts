import { describe, expect, it } from 'vite-plus/test';
import {
  CompileClient,
  CompileFailure,
  onDrawnPatch,
  type WorkerLike,
} from '../../../src/sound/compile/compile-client.ts';
import type { Generated } from '../../../src/sound/codegen.ts';
import type { CompileRequest } from '../../../src/sound/compile/protocol.ts';
import type { Issue } from '../../../src/work/issues.ts';

class FakeWorker implements WorkerLike {
  onmessage: WorkerLike['onmessage'] = null;
  onerror: WorkerLike['onerror'] = null;
  onmessageerror: WorkerLike['onmessageerror'] = null;
  received: CompileRequest[] = [];
  terminated = false;
  postMessage(m: CompileRequest) {
    this.received.push(m);
  }
  terminate() {
    this.terminated = true;
  }
  ready(id = this.received.at(-1)!.id) {
    this.onmessage?.({ data: { id, phase: 'compiling' } });
  }
  succeed(i = this.received.length - 1, hash = this.received[i]!.hash) {
    const r = this.received[i]!;
    this.onmessage?.({
      data: {
        id: r.id,
        result: {
          hash,
          meta: {} as never,
          moduleSource: '',
          wasm: new ArrayBuffer(1),
          processorName: `p-${r.hash}`,
          sampleRate: 48000,
          compileMs: 1,
        },
      },
    });
  }
  fail(message: string, issues: Issue[] = [{ severity: 'error', code: 'x', message }]) {
    const r = this.received.at(-1)!;
    this.onmessage?.({ data: { id: r.id, error: { message, issues } } });
  }
}
const gen = (hash: string): Generated => ({
  source: `// ${hash}`,
  hash,
  params: [],
  values: {},
  codeboxes: {},
  probes: [],
  voices: null,
  audioIn: false,
  issues: [],
  origin: {},
  nodes: [],
  boxes: {},
  assets: [],
});
const inputs = { nodes: [], codeboxes: [] };

function setup(timeoutMs?: number) {
  const workers: FakeWorker[] = [];
  const timers: Array<{ fn: () => void; ms: number; cleared: boolean }> = [];
  const client = new CompileClient({
    timeoutMs,
    createWorker: () => {
      const w = new FakeWorker();
      workers.push(w);
      return w;
    },
    setTimer: (fn, ms) => {
      const t = { fn, ms, cleared: false };
      timers.push(t);
      return t;
    },
    clearTimer: t => {
      (t as { cleared: boolean }).cleared = true;
    },
  });
  return { client, workers, timers };
}

describe('compile client', () => {
  it('rejects a reply for a different hash and compiles the queued patch on a fresh worker', async () => {
    const { client, workers } = setup();
    const first = client.compile(gen('a'), inputs);
    const queued = client.compile(gen('b'), inputs);
    workers[0]!.succeed(0, 'b');
    await expect(first).rejects.toMatchObject({ kind: 'crashed' });
    expect(workers[0]!.terminated).toBe(true);
    expect(client.cached('a')).toBeUndefined();
    expect(client.cached('b')).toBeUndefined();
    expect(workers[1]!.received[0]!.hash).toBe('b');
    workers[1]!.succeed();
    expect((await queued).hash).toBe('b');
    expect(client.stats).toMatchObject({ completed: 1, failed: 1, cacheHits: 0 });
  });

  it('disposal clears cached sounds and prevents a late prime', async () => {
    const { client, workers } = setup();
    const compiled = client.compile(gen('a'), inputs);
    workers[0]!.succeed();
    const artifact = await compiled;
    expect(client.cached('a')).toBe(artifact);
    client.dispose();
    client.prime(artifact);
    expect(client.cached('a')).toBeUndefined();
  });

  it('gives the first compile its full deadline after loading, and starts the next one at once', async () => {
    const { client, workers, timers } = setup();
    const first = client.compile(gen('a'), inputs);
    const worker = workers[0]!;
    expect(timers.map(t => t.ms)).toEqual([120_000]);
    worker.ready(0); // wrong request
    expect(timers[0]!.cleared).toBe(false);
    worker.ready();
    expect(timers[0]!.cleared).toBe(true);
    expect(timers.map(t => t.ms)).toEqual([120_000, 20_000]);
    timers[0]!.fn(); // a late loading timeout cannot cancel compilation
    worker.ready(); // a second signal cannot extend it
    expect(timers).toHaveLength(2);
    expect(timers[1]!.cleared).toBe(false);
    worker.succeed();
    expect((await first).hash).toBe('a');
    expect(timers[1]!.cleared).toBe(true);
    const next = client.compile(gen('b'), inputs);
    expect(timers.map(t => t.ms)).toEqual([120_000, 20_000, 20_000]);
    timers[1]!.fn();
    worker.succeed();
    expect((await next).hash).toBe('b');
    expect(client.stats).toMatchObject({ workersCreated: 1, timeouts: 0, completed: 2 });
  });

  it('a loading timeout blames no codebox and retries the queued edit on a fresh worker', async () => {
    const { client, workers, timers } = setup(4000);
    const first = client.compile({ ...gen('a'), codeboxes: { box1: 10 } }, inputs);
    const queued = client.compile(gen('b'), inputs);
    timers[0]!.fn();
    await expect(first).rejects.toMatchObject({
      kind: 'timeout',
      issues: [],
      message: expect.stringMatching(/Loading the sound compiler/),
    });
    expect(workers[0]!.terminated).toBe(true);
    expect(workers[1]!.received[0]!.hash).toBe('b');
    workers[0]!.ready(workers[1]!.received[0]!.id);
    expect(timers.map(t => t.ms)).toEqual([120_000, 120_000]);
    workers[1]!.ready();
    expect(timers[2]!.ms).toBe(4000);
    workers[1]!.succeed();
    expect((await queued).hash).toBe('b');
    expect(client.stats.timeouts).toBe(1);
  });

  it('drops a failed compiler import so the same patch can retry', async () => {
    const { client, workers, timers } = setup();
    const first = client.compile(gen('a'), inputs);
    const id = workers[0]!.received[0]!.id;
    workers[0]!.onmessage?.({ data: { id, phase: 'load-error' } });
    await expect(first).rejects.toMatchObject({ kind: 'crashed', issues: [] });
    expect(workers[0]!.terminated).toBe(true);
    expect(timers[0]!.cleared).toBe(true);
    const retry = client.compile(gen('a'), inputs);
    workers[1]!.ready();
    workers[1]!.succeed();
    expect((await retry).hash).toBe('a');
  });

  it('can retry the same patch after a synchronous startup or dispatch failure', async () => {
    const worker = new FakeWorker();
    const broken = new FakeWorker();
    broken.postMessage = () => {
      throw new Error('Cannot send');
    };
    let attempts = 0;
    const client = new CompileClient({
      createWorker: () => {
        attempts++;
        if (attempts === 1) throw new Error('Cannot create');
        return attempts === 2 ? broken : worker;
      },
    });
    await expect(client.compile(gen('a'), inputs)).rejects.toMatchObject({ kind: 'crashed' });
    await expect(client.compile(gen('a'), inputs)).rejects.toMatchObject({ kind: 'crashed' });
    expect(broken.terminated).toBe(true);
    const retry = client.compile(gen('a'), inputs);
    worker.ready();
    worker.succeed();
    expect((await retry).hash).toBe('a');
  });

  it('disposing during loading cancels the shared job and the queued edit', async () => {
    const { client, workers, timers } = setup();
    const jobs = ['a', 'a', 'b'].map(hash => client.compile(gen(hash), inputs).catch(e => e.kind));
    client.dispose();
    workers[0]!.ready();
    timers[0]!.fn();
    expect(await Promise.all(jobs)).toEqual(['disposed', 'disposed', 'disposed']);
    expect(workers[0]!.terminated).toBe(true);
    expect(timers[0]!.cleared).toBe(true);
    expect(timers).toHaveLength(1);
    expect(client.stats).toMatchObject({ workersCreated: 1, timeouts: 0 });
  });

  it('a burst of edits compiles the first and the last only; superseded ones reject', async () => {
    const { client, workers } = setup();
    const results = ['a', 'b', 'c', 'd'].map(h =>
      client.compile(gen(h), inputs).then(
        a => a.hash,
        e => (e as CompileFailure).kind,
      ),
    );
    expect(workers[0]!.received.map(r => r.hash)).toEqual(['a']);
    workers[0]!.succeed();
    await Promise.resolve();
    expect(workers[0]!.received.map(r => r.hash)).toEqual(['a', 'd']);
    workers[0]!.succeed();
    expect(await Promise.all(results)).toEqual(['a', 'superseded', 'superseded', 'd']);
  });
  it('cache hits never recompile; identical in-flight requests share one compile', async () => {
    const { client, workers } = setup();
    const p1 = client.compile(gen('a'), inputs),
      p2 = client.compile(gen('a'), inputs);
    workers[0]!.succeed();
    expect((await p1).hash).toBe('a');
    expect((await p2).hash).toBe('a');
    await client.compile(gen('a'), inputs);
    expect(workers[0]!.received).toHaveLength(1);
    expect(client.stats.cacheHits).toBe(1);
  });
  it('a hung worker is terminated at the timeout and replaced; codeboxes are blamed', async () => {
    const { client, workers, timers } = setup();
    const g = { ...gen('loop'), codeboxes: { box1: 10 } };
    const p = client.compile(g, inputs).then(
      () => {
        throw new Error('expected failure');
      },
      e => e as CompileFailure,
    );
    workers[0]!.ready();
    timers[1]!.fn();
    const failure = await p;
    expect(failure).toMatchObject({
      kind: 'timeout',
      message: expect.stringMatching(/Compilation timed out after 20 s/),
    });
    expect(failure.issues[0]).toMatchObject({ node: 'box1' });
    expect(workers[0]!.terminated).toBe(true);
    const next = client.compile(gen('ok'), inputs);
    expect(workers).toHaveLength(2);
    workers[1]!.succeed();
    expect((await next).hash).toBe('ok');
  });
  it('late results from a terminated worker are ignored', async () => {
    const { client, workers, timers } = setup();
    const p = client.compile(gen('a'), inputs).catch(e => (e as CompileFailure).kind);
    workers[0]!.ready();
    timers[1]!.fn();
    expect(await p).toBe('timeout');
    const q = client.compile(gen('b'), inputs);
    workers[0]!.succeed(0); // the dead worker answers late
    workers[1]!.succeed();
    expect((await q).hash).toBe('b');
  });
  it('worker crash rejects the job and the next compile uses a fresh worker', async () => {
    const { client, workers } = setup();
    const p = client.compile(gen('a'), inputs).catch(e => (e as CompileFailure).kind);
    workers[0]!.onerror?.({ message: 'OOM' });
    expect(await p).toBe('crashed');
    const q = client.compile(gen('b'), inputs);
    workers[1]!.succeed();
    expect((await q).hash).toBe('b');
  });
  it('compile errors carry issues; dispose rejects pending work', async () => {
    const { client, workers } = setup();
    const p = client.compile(gen('a'), inputs).then(
      () => {
        throw new Error('expected failure');
      },
      e => e as CompileFailure,
    );
    workers[0]!.ready();
    workers[0]!.fail('bad');
    expect((await p).issues[0]!.message).toBe('bad');
    const q = client.compile(gen('b'), inputs).catch(e => (e as CompileFailure).kind);
    client.dispose();
    expect(await q).toBe('disposed');
    expect(await client.compile(gen('c'), inputs).catch(e => (e as CompileFailure).kind)).toBe(
      'disposed',
    );
  });
});

// Parts and copies are expanded before compiling: the compiler names `box1_0`, `boxy1_box1`.
const box = (copies: string[]) => ({ code: 'c', inputs: [], outputs: [], copies });
const typeError: Issue = {
  severity: 'error',
  code: 'ts2345',
  node: '',
  line: 4,
  message: "Argument of type 'string' is not assignable to parameter of type 'number'.",
};

describe('compile problems on the patch as drawn', () => {
  it('copies (×N) of a codebox get its problem once, on the module the patch shows', () => {
    const g = {
      origin: { gain1: ['gain1'], box1_0: ['box1'], box1_1: ['box1'], box1_2: ['box1'] },
      boxes: { box1_0: box(['box1_0', 'box1_1', 'box1_2']) },
    };
    expect(onDrawnPatch([{ ...typeError, node: 'box1_0' }], g)).toEqual([
      { ...typeError, node: 'box1' },
    ]);
  });
  it('a codebox inside a part (and copies of it, and parts inside parts) names the use and the path inside', () => {
    const g = {
      origin: {
        outer1_boxy1_box1_0: ['outer1', 'boxy1', 'box1'],
        outer1_boxy1_box1_1: ['outer1', 'boxy1', 'box1'],
      },
      boxes: { outer1_boxy1_box1_0: box(['outer1_boxy1_box1_0', 'outer1_boxy1_box1_1']) },
    };
    expect(onDrawnPatch([{ ...typeError, node: 'outer1_boxy1_box1_0' }], g)).toEqual([
      { ...typeError, node: 'outer1', path: ['outer1', 'boxy1', 'box1'] },
    ]);
  });
  it('code that several codeboxes share (a part used twice) is checked once and its problem shown on each', () => {
    const g = {
      origin: { boxy1_box1: ['boxy1', 'box1'], boxy2_box1: ['boxy2', 'box1'] },
      boxes: { boxy1_box1: box(['boxy1_box1', 'boxy2_box1']) },
    };
    expect(onDrawnPatch([{ ...typeError, node: 'boxy1_box1' }], g)).toEqual([
      { ...typeError, node: 'boxy1', path: ['boxy1', 'box1'] },
      { ...typeError, node: 'boxy2', path: ['boxy2', 'box1'] },
    ]);
  });
  it('a failure of another module is mapped the same way, its message naming the module as drawn', () => {
    const g = {
      origin: { osc1_0: ['osc1'], osc1_1: ['osc1'], rain1_osc1: ['rain1', 'osc1'] },
      boxes: {},
    };
    const failed = (node: string): Issue => ({
      severity: 'error',
      code: 'construct-failed',
      node,
      message: `${node} could not be built`,
    });
    expect(
      onDrawnPatch(
        [
          failed('osc1_0'),
          failed('osc1_1'),
          failed('rain1_osc1'),
          { ...typeError, node: undefined },
        ],
        g,
      ),
    ).toEqual([
      { ...failed('osc1'), message: 'osc1 could not be built' },
      {
        ...failed('rain1'),
        path: ['rain1', 'osc1'],
        message: 'osc1 (in rain1) could not be built',
      },
      { ...typeError, node: undefined },
    ]);
  });
  it('a patch without parts or copies is reported as it is', () => {
    const issue = { ...typeError, node: 'box1' };
    expect(onDrawnPatch([issue], { origin: {}, boxes: { box1: box(['box1']) } })).toEqual([issue]);
  });
  it('the client reports compile errors and timeouts on the patch as drawn', async () => {
    const { client, workers, timers } = setup();
    const g = {
      ...gen('a'),
      origin: { box1_0: ['box1'], box1_1: ['box1'] },
      boxes: { box1_0: box(['box1_0', 'box1_1']) },
      codeboxes: { box1_0: 10 },
    };
    const failure = (p: Promise<unknown>) =>
      p.then(
        () => null,
        e => e as CompileFailure,
      );
    const p = failure(client.compile(g, inputs));
    workers[0]!.ready();
    workers[0]!.fail('Fix the codebox errors.', [{ ...typeError, node: 'box1_0' }]);
    expect((await p)!.issues).toEqual([{ ...typeError, node: 'box1' }]);
    const q = failure(client.compile({ ...g, hash: 'b' }, inputs));
    timers.at(-1)!.fn();
    expect((await q)!.issues).toMatchObject([{ code: 'compile-timeout', node: 'box1' }]);
  });
});
