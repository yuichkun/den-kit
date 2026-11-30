// den-kit's usage records (src/editor/usage): none until the person allows usage data, what
// a record and a span hold, the random ID of a work, and what a session records.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vite-plus/test';
import { Usage, USAGE_WORK_KEY } from '../../../src/editor/usage/recorder.ts';
import { watchUsage } from '../../../src/editor/usage/watch.ts';
import { KitSession, type StorageLike } from '../../../src/editor/session.ts';
import { AiRequests, type Outcome } from '../../../src/ai/requests.ts';
import { recordProblem, type UsageRecord } from '../../../src/host/usage-batch.ts';
import type { CompileRequest, CompileResponse } from '../../../src/sound/compile/protocol.ts';
import { WORKS } from '../../../src/screen/showcase/index.ts';
import { KIT_TOOL_NAMES } from '../../../src/ai/llm-spec.ts';

const T0 = '2026-12-01T10:00:00.000Z';
/** The n-th ID a test's Usage makes. */
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

function memoryStorage(): StorageLike & { data: Map<string, string> } {
  const data = new Map<string, string>();
  return {
    data,
    getItem: key => data.get(key) ?? null,
    setItem: (key, value) => void data.set(key, value),
    removeItem: key => void data.delete(key),
  };
}
interface Taken {
  run: string;
  record: UsageRecord;
  open: boolean;
}
/** A host that takes records, and what a Usage needs to make the same ones every time. */
function host(dropped = 0) {
  const taken: Taken[] = [];
  let made = 0;
  return {
    taken,
    /** The records as they end up: the last one for each number. */
    records: () => taken.filter(t => !t.open).map(t => t.record),
    names: () => taken.filter(t => !t.open).map(t => t.record.name),
    record: async (run: string, record: UsageRecord, open = false) => {
      expect(recordProblem(record)).toBeNull();
      taken.push({ run, record, open });
    },
    dropped: async () => dropped,
    options: {
      now: () => new Date(Date.now()),
      clock: () => Date.now(),
      uuid: () => id(++made),
    },
  };
}

beforeEach(() => vi.useFakeTimers({ now: new Date(T0) }));
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('making usage records', () => {
  it('makes none until the person allows usage data, and none after they turn it off', () => {
    const h = host();
    const usage = new Usage(h, memoryStorage(), h.options);
    expect(usage.event('app.stop', { open_ms: 1 })).toBeNull();
    expect(usage.start('ai.request').seq).toBeNull();
    expect(usage.reserve()).toBeNull();
    usage.tally('inputs');
    usage.allow(true);
    expect(usage.takeTallies().inputs).toBe(0);
    expect(usage.event('work.export', { ok: true, bytes: 10.4 })).toBe(0);
    usage.allow(false);
    expect(usage.event('app.stop', { open_ms: 1 })).toBeNull();
    expect(h.taken).toEqual([
      {
        run: id(1),
        open: false,
        record: {
          seq: 0,
          name: 'work.export',
          at: T0,
          work: id(2),
          props: { ok: true, bytes: 10 },
        },
      },
    ]);
  });

  it('hands over what has begun at once, and again with how long it took when it ends', () => {
    const h = host();
    const usage = new Usage(h, null, h.options);
    usage.allow(true);
    const span = usage.start('ai.request', { via: 'typed', attached: 0 });
    expect(span.seq).toBe(0);
    vi.advanceTimersByTime(4200);
    span.end({ status: 'applied', tools: 2 });
    span.end({ status: 'failed' });
    const begun = { seq: 0, name: 'ai.request', at: T0, work: id(2) };
    expect(h.taken).toEqual([
      { run: id(1), open: true, record: { ...begun, props: { via: 'typed', attached: 0 } } },
      {
        run: id(1),
        open: false,
        record: {
          ...begun,
          ms: 4200,
          props: { via: 'typed', attached: 0, status: 'applied', tools: 2 },
        },
      },
    ]);
  });

  it('places a record in what it is part of, and at the time it began', () => {
    const h = host();
    const usage = new Usage(h, null, h.options);
    usage.allow(true);
    const seq = usage.reserve()!;
    usage.event('view.show', { view: 'patch' });
    const took = usage.timed();
    vi.advanceTimersByTime(250);
    usage.event('edit', { by: 'person', set_value: 3 }, { seq, parent: 7, ...took() });
    expect(h.records()).toEqual([
      { seq: 1, name: 'view.show', at: T0, work: id(2), props: { view: 'patch' } },
      {
        seq: 0,
        name: 'edit',
        at: T0,
        ms: 250,
        work: id(2),
        parent: 7,
        props: { by: 'person', set_value: 3 },
      },
    ]);
  });

  it('makes no record of a value that does not fit, and counts it', () => {
    const h = host();
    const usage = new Usage(h, null, h.options);
    usage.allow(true);
    expect(usage.event('ai.request', { status: 'make a bass' as never })).toBeNull();
    expect(usage.make('ai.prompt', { text: 'make a bass' })).toBeNull();
    expect(usage.start('ai.request', { via: 'shouted' as never }).seq).toBeNull();
    expect(usage.refused).toBe(3);
    // What a span's end adds is left out when it does not fit; the span still ends.
    const span = usage.start('ai.request');
    span.end({ status: 'make a bass' as never });
    expect(usage.refused).toBe(4);
    expect(h.records()).toEqual([
      { seq: 0, name: 'ai.request', at: T0, ms: 0, work: id(2), props: {} },
    ]);
  });

  it('gives each work a random ID that is kept beside the records, not in the work', () => {
    const h = host();
    const records = memoryStorage();
    const usage = new Usage(h, records, h.options);
    usage.allow(true);
    expect(records.data.get(USAGE_WORK_KEY)).toBe(id(2));
    usage.event('app.stop');
    // Another work started in place of this one, as the history's step tx1.
    usage.workReplaced('tx1');
    usage.event('app.stop');
    expect(records.data.get(USAGE_WORK_KEY)).toBe(id(3));
    usage.workRestored('undo', 'tx1');
    usage.event('app.stop');
    usage.workRestored('redo', 'tx1');
    usage.event('app.stop');
    // A step this launch did not see start a work: the work it brings back has no ID yet.
    usage.workRestored('undo', 'tx0');
    usage.event('app.stop');
    expect(h.records().map(r => r.work)).toEqual([id(2), id(3), id(2), id(3), id(4)]);

    // The next launch goes on with the open work's ID, as another launch.
    const again = host();
    const restarted = new Usage(again, records, { ...again.options, uuid: () => id(9) });
    restarted.allow(true);
    restarted.event('app.stop');
    expect(again.taken.map(t => [t.run, t.record.seq, t.record.work])).toEqual([[id(9), 0, id(4)]]);
  });

  it('forgets its IDs when usage data is turned off, and starts a launch of its own when it is allowed again', () => {
    const h = host();
    const records = memoryStorage();
    const usage = new Usage(h, records, h.options);
    usage.allow(true);
    usage.event('app.stop');
    const span = usage.start('ai.request');
    usage.allow(false);
    expect(records.data.has(USAGE_WORK_KEY)).toBe(false);
    usage.allow(true);
    // What began before is not ended into the new launch.
    span.end({ status: 'applied' });
    usage.event('app.stop');
    expect(h.taken.map(t => [t.run, t.record.seq, t.record.work, t.open])).toEqual([
      [id(1), 0, id(2), false],
      [id(1), 1, id(2), true],
      [id(3), 0, id(4), false],
    ]);
  });

  it('lets go of an ID kept before usage data was refused, and of one that is not an ID', () => {
    const records = memoryStorage();
    records.setItem(USAGE_WORK_KEY, id(7));
    const refused = host();
    new Usage(refused, records, refused.options).allow(false);
    expect(records.data.has(USAGE_WORK_KEY)).toBe(false);

    records.setItem(USAGE_WORK_KEY, 'My song');
    const h = host();
    const usage = new Usage(h, records, h.options);
    usage.allow(true);
    expect(records.data.get(USAGE_WORK_KEY)).toBe(id(2));
  });

  it('says how many records the host let go of unsent', async () => {
    const h = host(7);
    const usage = new Usage(h, null, h.options);
    usage.reportDropped();
    await vi.advanceTimersByTimeAsync(0);
    expect(h.taken).toEqual([]);
    usage.allow(true);
    usage.reportDropped();
    await vi.advanceTimersByTimeAsync(0);
    expect(h.records()).toEqual([
      { seq: 0, name: 'usage.dropped', at: T0, work: id(2), props: { records: 7 } },
    ]);

    const none = host(0);
    const quiet = new Usage(none, null, none.options);
    quiet.allow(true);
    quiet.reportDropped();
    await vi.advanceTimersByTimeAsync(0);
    expect(none.taken).toEqual([]);
  });

  it('records the stop last, and waits until the host has it', async () => {
    const h = host();
    let take: () => void = () => undefined;
    const slow = {
      ...h,
      record: (run: string, record: UsageRecord, open = false) => {
        void h.record(run, record, open);
        return new Promise<void>(taken => (take = taken));
      },
    };
    const usage = new Usage(slow, null, h.options);
    usage.allow(true);
    let flushed = 0;
    usage.onFlush(() => {
      flushed++;
      usage.event('view.show', { view: 'code' });
    });
    vi.advanceTimersByTime(90_000);
    let stopped = false;
    void usage.stop().then(() => (stopped = true));
    await vi.advanceTimersByTimeAsync(500);
    expect(stopped).toBe(false);
    take();
    await vi.advanceTimersByTimeAsync(0);
    expect(stopped).toBe(false); // the record before it was not taken yet
    expect(flushed).toBe(1);
    expect(h.records().map(r => [r.name, r.props])).toEqual([
      ['view.show', { view: 'code' }],
      ['app.stop', { open_ms: 90_000 }],
    ]);
    // A host that does not answer holds den-kit for a second at most.
    await vi.advanceTimersByTimeAsync(500);
    expect(stopped).toBe(true);
    expect(usage.event('view.show', { view: 'patch' })).toBeNull();
    await usage.stop();
    expect(h.taken).toHaveLength(2);
  });

  it('goes on when the host cannot take a record', async () => {
    const usage = new Usage(
      {
        record: () => {
          throw new Error('gone');
        },
        dropped: () => {
          throw new Error('gone');
        },
      },
      {
        getItem: () => {
          throw new Error('full');
        },
        setItem: () => {
          throw new Error('full');
        },
        removeItem: () => {
          throw new Error('full');
        },
      },
    );
    usage.allow(true);
    expect(usage.event('app.stop')).toBe(0);
    usage.reportDropped();
    usage.allow(false);
    const rejecting = new Usage(
      { record: () => Promise.reject(new Error('gone')), dropped: () => Promise.reject('gone') },
      null,
    );
    rejecting.allow(true);
    expect(rejecting.event('app.stop')).toBe(0);
    rejecting.reportDropped();
    await rejecting.stop();
  });
});

describe('what a session records', () => {
  let analyser: { fftSize: number; level: number; getFloatTimeDomainData(a: Float32Array): void };
  /** How the compiler answers; null leaves a compile waiting. */
  let compile: (request: CompileRequest) => CompileResponse | null;
  const session = () => {
    analyser = {
      fftSize: 8,
      level: 0,
      getFloatTimeDomainData(a) {
        a.fill(this.level);
      },
    };
    compile = () => null;
    return new KitSession({
      storage: null,
      createWorker: () => {
        const worker = {
          onmessage: null as ((event: { data: CompileResponse }) => void) | null,
          onerror: null,
          onmessageerror: null,
          terminate() {},
          postMessage(request: CompileRequest) {
            const answer = compile(request);
            if (answer) queueMicrotask(() => worker.onmessage?.({ data: answer }));
          },
        };
        return worker as never;
      },
      engine: {
        setParam() {},
        setAssets() {},
        unload() {},
        noteOn() {},
        heldNotes: [],
        running: false,
        outAnalyser: analyser,
      } as never,
    });
  };
  /** A session that records from the start, as after a launch with usage data allowed. */
  const recording = (first = false) => {
    const k = session();
    k.restore('bass');
    k.requests = new AiRequests(k);
    const h = host();
    const usage = (k.usage = new Usage(h, memoryStorage(), h.options));
    const stop = watchUsage(k, usage, { first });
    usage.allow(true);
    /** The records made since the last call, without what every record has. */
    let seen = 0;
    const next = () => {
      const records = h.taken.slice(seen).filter(t => !t.open);
      seen = h.taken.length;
      return records.map(({ record }) => ({
        name: record.name,
        ...(record.ms === undefined ? {} : { ms: record.ms }),
        ...(record.parent === undefined ? {} : { parent: record.parent }),
        props: record.props,
      }));
    };
    return { k, h, usage, stop, next };
  };
  /** A change that must work. */
  const change = (k: KitSession, ...args: Parameters<KitSession['commit']>) => {
    const r = k.commit(...args);
    if (!r.ok) throw new Error(r.error.message);
    return r;
  };
  const filter = (k: KitSession) =>
    change(k, [{ op: 'addNode', node: { type: 'den.filter' } }]).created[0]!;

  it('records the launch and what is on screen when recording begins', () => {
    const k = session();
    k.restore('bass');
    const h = host();
    const usage = (k.usage = new Usage(h, null, h.options));
    watchUsage(k, usage, { first: true });
    k.seeing.value = { view: 'plugin', edit: true, full: false };
    k.engineState.value = 'running';
    expect(h.taken).toEqual([]);
    vi.advanceTimersByTime(12_000);
    usage.allow(true);
    expect(h.records().map(r => [r.seq, r.name, r.props])).toEqual([
      [0, 'app.start', { first: true, open_ms: 12_000 }],
      [1, 'view.show', { view: 'plugin', edit: true, full: false }],
      [2, 'audio.state', { state: 'running' }],
    ]);
    // Each state is recorded when it changes, once.
    k.seeing.value = { view: 'plugin', edit: true, full: false };
    k.seeing.value = { view: 'patch', edit: true, full: false };
    k.engineState.value = 'suspended';
    k.midiInputs.value = 2;
    k.midiState.value = 'on';
    k.midiInputs.value = 1;
    k.midiState.value = 'on';
    expect(
      h
        .records()
        .slice(3)
        .map(r => [r.name, r.props]),
    ).toEqual([
      ['view.show', { view: 'patch', edit: false, full: false }],
      ['audio.state', { state: 'suspended' }],
      ['midi.state', { state: 'on', inputs: 2 }],
      ['midi.state', { state: 'on', inputs: 1 }],
    ]);
    expect(usage.refused).toBe(0);
  });

  it('records the states again when usage data is allowed again, as a launch of its own', () => {
    const { k, h, usage } = recording();
    k.midiState.value = 'denied';
    usage.allow(false);
    k.seeing.value = { view: 'code', edit: false, full: false };
    usage.allow(true);
    const again = h.taken.filter(t => t.run !== h.taken[0]!.run).map(t => t.record);
    expect(again.map(r => [r.seq, r.name, r.props])).toEqual([
      [0, 'app.start', { open_ms: 0 }],
      [1, 'view.show', { view: 'code', edit: false, full: false }],
      [2, 'audio.state', { state: 'off' }],
      [3, 'midi.state', { state: 'denied' }],
    ]);
    expect(usage.refused).toBe(0);
  });

  it("records each of the person's changes with what it added, removed and set", () => {
    const { k, usage, next } = recording();
    next();
    const node = filter(k);
    expect(next()).toEqual([
      { name: 'edit', props: { by: 'person', add_node: 1 } },
      { name: 'module.add', parent: 3, props: { module: 'den.filter' } },
    ]);
    k.commit([
      { op: 'setValue', node, port: 'cutoff', value: 900 },
      { op: 'setName', name: 'A name only the person knows' },
    ]);
    expect(next()).toEqual([
      { name: 'edit', props: { by: 'person', set_value: 1, set_doc: 1 } },
      {
        name: 'value.set',
        parent: 5,
        props: { what: 'value', module: 'den.filter', input: 'cutoff' },
      },
    ]);
    k.commit([
      {
        op: 'addElement',
        element: { kind: 'text', text: 'My words', rect: { x: 0, y: 0, w: 80, h: 20 } },
      },
      { op: 'removeNode', id: node },
    ]);
    expect(next()).toEqual([
      // Placing something on the plugin also sets the order things are drawn in.
      { name: 'edit', props: { by: 'person', add_element: 1, set_ui: 1, remove_node: 1 } },
      { name: 'element.add', parent: 7, props: { kind: 'text' } },
      { name: 'module.remove', parent: 7, props: { module: 'den.filter' } },
    ]);
    // A commit that changes nothing is no change.
    k.commit([{ op: 'setName', name: 'A name only the person knows' }]);
    expect(next()).toEqual([]);
    expect(usage.refused).toBe(0);
  });

  it('leaves out the name of an input that comes from the work', () => {
    const { k, usage, next } = recording();
    const r = k.commit([{ op: 'addNode', node: { type: 'ui.knob' } }]);
    if (!r.ok) throw new Error(r.error.message);
    const knob = r.created[0]!;
    next();
    k.commit([
      { op: 'setValue', node: knob, port: 'value', value: 0.3, clamp: true },
      { op: 'setConfig', node: knob, key: 'max', value: 2 },
    ]);
    const parts = next().slice(1);
    expect(parts.map(p => p.props)).toEqual([
      { what: 'value', module: 'ui.knob' },
      { what: 'setting', module: 'ui.knob', input: 'max' },
    ]);
    expect(usage.refused).toBe(0);
  });

  it('records a drag as one change, with when it began and how long it took', () => {
    const { k, h, usage, next } = recording();
    const node = filter(k);
    next();
    vi.advanceTimersByTime(5000);
    const drag = { gesture: 'drag-1' };
    change(k, [{ op: 'setValue', node, port: 'cutoff', value: 500 }], drag);
    vi.advanceTimersByTime(300);
    change(k, [{ op: 'setValue', node, port: 'cutoff', value: 600 }], drag);
    vi.advanceTimersByTime(300);
    change(
      k,
      [
        { op: 'setValue', node, port: 'cutoff', value: 700 },
        { op: 'setValue', node, port: 'resonance', value: 2 },
      ],
      drag,
    );
    // Something recorded meanwhile comes after the drag in the launch's order.
    k.seeing.value = { view: 'code', edit: false, full: false };
    expect(next().map(r => r.name)).toEqual(['view.show']);
    const shown = h.records().at(-1)!.seq;
    vi.advanceTimersByTime(k.history.mergeWindowMs + 50);
    const edit = h.records().find(r => r.name === 'edit' && r.ms !== undefined)!;
    expect(edit.seq).toBe(shown - 1);
    expect(edit.at).toBe('2026-12-01T10:00:05.000Z');
    expect(next()).toEqual([
      { name: 'edit', ms: 600, props: { by: 'person', set_value: 2 } },
      {
        name: 'value.set',
        parent: edit.seq,
        props: { what: 'value', module: 'den.filter', input: 'cutoff' },
      },
      {
        name: 'value.set',
        parent: edit.seq,
        props: { what: 'value', module: 'den.filter', input: 'resonance' },
      },
    ]);
    expect(k.history.entries()).toHaveLength(2); // the module, and the drag as one step
    expect(usage.refused).toBe(0);
  });

  it('ends a drag when something else takes its place in the history', () => {
    const { k, usage, next } = recording();
    const node = filter(k);
    next();
    const drag = { gesture: 'drag-1' };
    k.commit([{ op: 'setValue', node, port: 'cutoff', value: 500 }], drag);
    k.commit([{ op: 'setValue', node, port: 'cutoff', value: 600 }], drag);
    // Another change of the person's: the drag is over, and the two are apart.
    k.commit([{ op: 'setName', name: 'Next' }]);
    expect(next().map(r => [r.name, r.props])).toEqual([
      ['edit', { by: 'person', set_value: 1 }],
      ['value.set', { what: 'value', module: 'den.filter', input: 'cutoff' }],
      ['edit', { by: 'person', set_doc: 1 }],
    ]);
    // Undo while a drag may still go on: the drag is recorded before the undo.
    k.commit([{ op: 'setValue', node, port: 'cutoff', value: 700 }], drag);
    k.undo();
    expect(next().map(r => r.name)).toEqual(['edit', 'value.set', 'undo']);
    // A new drag after the wait is another change.
    k.commit([{ op: 'setValue', node, port: 'cutoff', value: 800 }], { gesture: 'drag-2' });
    vi.advanceTimersByTime(k.history.mergeWindowMs + 50);
    k.commit([{ op: 'setValue', node, port: 'cutoff', value: 900 }], { gesture: 'drag-2' });
    vi.advanceTimersByTime(k.history.mergeWindowMs + 50);
    expect(next().map(r => r.name)).toEqual(['edit', 'value.set', 'edit', 'value.set']);
    expect(usage.refused).toBe(0);
  });

  it('records undo and redo with whose change it was', () => {
    const { k, usage, next } = recording();
    next();
    expect(k.undo()).toBeNull(); // nothing to undo
    k.commit([{ op: 'setName', name: 'By the AI' }], { author: { kind: 'ai-llm', take: 'rq1' } });
    k.commit([{ op: 'setName', name: 'Mine' }]);
    next();
    k.undo();
    k.undo();
    k.redo();
    expect(next()).toEqual([
      { name: 'undo', props: { by: 'person' } },
      { name: 'undo', props: { by: 'ai' } },
      { name: 'redo', props: { by: 'ai' } },
    ]);
    expect(usage.refused).toBe(0);
  });

  it('records how a work starts, and gives it an ID of its own that undo takes back', () => {
    const { k, h, usage, next } = recording();
    next();
    const first = h.taken[0]!.record.work;
    k.loadStarter('pad');
    k.loadWork(WORKS[0]!, WORKS[1]);
    k.loadWork(WORKS[2]!);
    expect(next()).toEqual([
      { name: 'work.start', props: { how: 'sound', sound: 'pad' } },
      { name: 'work.start', props: { how: 'example', example: WORKS[0]!.id, look: WORKS[1]!.id } },
      { name: 'work.start', props: { how: 'example', example: WORKS[2]!.id } },
    ]);
    const starts = h.records().slice(-3);
    expect(new Set([first, ...starts.map(r => r.work)]).size).toBe(4);
    k.commit([{ op: 'setName', name: 'Mine' }]);
    k.undo();
    k.undo();
    k.redo();
    const after = h.records().slice(-4);
    expect(after.map(r => [r.name, r.props, r.work])).toEqual([
      ['edit', { by: 'person', set_doc: 1 }, starts[2]!.work],
      ['undo', { by: 'person' }, starts[2]!.work],
      ['undo', { by: 'person', start: true }, starts[1]!.work],
      ['redo', { by: 'person', start: true }, starts[2]!.work],
    ]);
    expect(usage.refused).toBe(0);
  });

  it("records the AI's requests, their tool calls and the changes each call makes", () => {
    const { k, h, usage, next } = recording();
    const requests = k.requests!;
    const tool = [...KIT_TOOL_NAMES][0]!;
    next();
    const line: Outcome = {
      id: 'rq1',
      text: 'words only the person and the AI see',
      status: 'thinking',
      route: 'llm',
      ms: 0,
      via: 'voice',
      attached: [{} as never, {} as never],
      sketch: {} as never,
    };
    requests.tell({ kind: 'started', request: 'rq1', line });
    vi.advanceTimersByTime(1000);
    requests.tell({ kind: 'tool', request: 'rq1', call: 'c1', tool, sub: false });
    requests.tell({ kind: 'tool', request: 'rq1', call: 'c2', tool: 'my_tool', sub: true });
    vi.advanceTimersByTime(500);
    k.commit([{ op: 'addNode', node: { type: 'den.filter' } }], {
      author: { kind: 'ai-llm', take: 'rq1', call: 'c2' },
    });
    k.commit([{ op: 'setName', name: 'By the AI' }], { author: { kind: 'ai-llm', take: 'rq1' } });
    requests.tell({ kind: 'tool.done', request: 'rq1', call: 'c2', ok: true });
    requests.tell({ kind: 'tool.done', request: 'rq1', call: 'c1', ok: false });
    requests.tell({ kind: 'added', request: 'rq1', line: { ...line, id: 'rq2', via: 'typed' } });
    vi.advanceTimersByTime(2500);
    requests.tell({ kind: 'ended', request: 'rq1', status: 'applied', agents: 1, tools: 2 });
    const request = h.taken.find(t => t.record.name === 'ai.request')!.record.seq;
    const [first, second] = h.taken.filter(t => t.open && t.record.name === 'ai.tool');
    expect([first!.record.parent, second!.record.parent]).toEqual([request, request]);
    const edit = h.records().find(r => r.name === 'edit')!;
    expect(next()).toEqual([
      { name: 'edit', parent: second!.record.seq, props: { by: 'ai', add_node: 1 } },
      { name: 'module.add', parent: edit.seq, props: { module: 'den.filter' } },
      { name: 'edit', parent: request, props: { by: 'ai', set_doc: 1 } },
      { name: 'ai.tool', ms: 500, parent: request, props: { tool: 'other', sub: true, ok: true } },
      { name: 'ai.tool', ms: 500, parent: request, props: { tool, ok: false } },
      { name: 'ai.add', parent: request, props: { via: 'typed', attached: 2, sketch: true } },
      {
        name: 'ai.request',
        ms: 4000,
        props: { via: 'voice', attached: 2, sketch: true, status: 'applied', agents: 1, tools: 2 },
      },
    ]);
    // A request that could not be sent, and what is added to a request that ended meanwhile.
    requests.tell({
      kind: 'refused',
      line: { ...line, id: 'rq3', attached: [], sketch: undefined },
    });
    requests.tell({ kind: 'added', request: null, line: { ...line, id: 'rq4', via: undefined } });
    expect(next()).toEqual([
      {
        name: 'ai.request',
        props: { status: 'unavailable', via: 'voice', attached: 0, sketch: false },
      },
      { name: 'ai.add', props: { attached: 2, sketch: true } },
    ]);
    expect(JSON.stringify(h.taken)).not.toContain('words');
    expect(usage.refused).toBe(0);
  });

  it('adds up each minute with input or sound, and makes no record of a minute without', () => {
    vi.stubGlobal('document', { visibilityState: 'visible', hasFocus: () => true });
    const { k, h, usage, next } = recording();
    next();
    vi.advanceTimersByTime(60_000); // nothing happened
    expect(next()).toEqual([]);
    usage.tally('inputs');
    usage.tally('inputs');
    k.noteOn(60);
    k.engineState.value = 'running';
    analyser.level = 0.0001; // below -60 dBFS
    vi.advanceTimersByTime(10_000);
    analyser.level = -0.01;
    vi.advanceTimersByTime(20_000);
    k.commit([{ op: 'setName', name: 'Moved by a part' }], {
      author: { kind: 'part', element: 'el1' },
    });
    vi.advanceTimersByTime(30_000);
    const minute = h.records().find(r => r.name === 'app.active')!;
    expect(minute).toMatchObject({
      at: '2026-12-01T10:01:00.000Z',
      ms: 60_000,
      props: { front_ms: 60_000, inputs: 2, notes: 1, sound_ms: 50_000, part_moves: 1 },
    });
    // What a code part moves by itself is counted, not recorded as a change.
    expect(next().map(r => r.name)).toEqual(['audio.state', 'app.active']);
    // The minute that is running when den-kit stops is recorded as far as it went.
    usage.tally('inputs');
    vi.advanceTimersByTime(15_000);
    void usage.stop();
    expect(next()).toEqual([
      {
        name: 'app.active',
        ms: 15_000,
        props: { front_ms: 15_000, inputs: 1, notes: 0, sound_ms: 15_000, part_moves: 0 },
      },
      { name: 'app.stop', props: { open_ms: 135_000 } },
    ]);
    expect(usage.refused).toBe(0);
  });

  it('ends the minute when another work opens in place of the open one', () => {
    vi.stubGlobal('document', { visibilityState: 'visible', hasFocus: () => true });
    const { k, h, usage, next } = recording();
    next();
    const first = h.records().at(-1)!.work;
    usage.tally('inputs');
    vi.advanceTimersByTime(20_000);
    k.loadStarter('pad');
    const started = h.records().at(-1)!.work;
    usage.tally('notes');
    vi.advanceTimersByTime(10_000);
    k.undo();
    expect(
      h
        .records()
        .slice(-4)
        .map(r => [r.name, r.at, r.ms, r.props, r.work]),
    ).toEqual([
      [
        'app.active',
        T0,
        20_000,
        { front_ms: 20_000, inputs: 1, notes: 0, sound_ms: 0, part_moves: 0 },
        first,
      ],
      [
        'work.start',
        '2026-12-01T10:00:20.000Z',
        undefined,
        { how: 'sound', sound: 'pad' },
        started,
      ],
      [
        'app.active',
        '2026-12-01T10:00:20.000Z',
        10_000,
        { front_ms: 10_000, inputs: 0, notes: 1, sound_ms: 0, part_moves: 0 },
        started,
      ],
      ['undo', '2026-12-01T10:00:30.000Z', undefined, { by: 'person', start: true }, first],
    ]);
    expect(started).not.toBe(first);
    expect(usage.refused).toBe(0);
  });

  it('does not count the time a held-up timer skipped as time in front', () => {
    vi.stubGlobal('document', { visibilityState: 'visible', hasFocus: () => true });
    const { h, usage } = recording();
    usage.tally('inputs');
    vi.advanceTimersByTime(30_000);
    // The computer slept for an hour: the timers did not run.
    vi.setSystemTime(new Date(Date.now() + 3_600_000));
    vi.advanceTimersByTime(250);
    const minute = h.records().find(r => r.name === 'app.active')!;
    expect(minute.props.front_ms).toBe(30_500);
    expect(minute.ms).toBe(3_630_250);
  });

  it('records each compile that runs, and how it ended', async () => {
    const { k, usage, next } = recording();
    next();
    const modules = Object.keys(k.doc.value.nodes).length;
    compile = request => ({
      id: request.id,
      result: {
        hash: request.hash,
        meta: {} as never,
        moduleSource: '',
        wasm: new ArrayBuffer(4321),
        processorName: 'p',
        sampleRate: 48_000,
        compileMs: 5,
      },
    });
    await k.compileNow();
    expect(next()).toEqual([
      { name: 'sound.compile', ms: 0, props: { modules, status: 'ok', bytes: 4321 } },
    ]);
    // The same sound again comes from the cache: nothing was compiled.
    await k.compileNow();
    expect(next()).toEqual([]);
    compile = request => ({ id: request.id, error: { message: 'no', issues: [] } });
    k.loadStarter('percussion');
    await vi.advanceTimersByTimeAsync(200);
    expect(next().map(r => [r.name, r.props.status])).toEqual([
      ['work.start', undefined],
      ['sound.compile', 'error'],
    ]);
    expect(usage.refused).toBe(0);
  });

  it('records an export and an import, also one that is refused', async () => {
    const { k, h, usage, next } = recording();
    next();
    const modules = Object.keys(k.doc.value.nodes).length;
    compile = request => ({ id: request.id, error: { message: 'no', issues: [] } });
    const bytes = await k.exportWork();
    expect(next().filter(r => r.name !== 'sound.compile')).toEqual([
      {
        name: 'work.export',
        ms: 0,
        props: { modules, ok: true, bytes: bytes.byteLength, playable: false },
      },
    ]);
    expect(await k.importWork(new Uint8Array([1, 2, 3]))).toBe(false);
    expect(next()).toEqual([{ name: 'work.import', ms: 0, props: { ok: false, bytes: 3 } }]);
    const before = h.records().at(-1)!.work;
    expect(await k.importWork(bytes)).toBe(true);
    const made = next().filter(r => r.name !== 'sound.compile');
    expect(made).toEqual([
      { name: 'work.start', props: { how: 'import' } },
      {
        name: 'work.import',
        ms: 0,
        props: { ok: true, bytes: bytes.byteLength, modules, repairs: 0 },
      },
    ]);
    // The imported work is another work.
    expect(h.records().at(-1)!.work).not.toBe(before);
    expect(usage.refused).toBe(0);
  });

  it('stops recording when it is told to', () => {
    const { k, usage, stop, next } = recording();
    next();
    stop();
    k.commit([{ op: 'setName', name: 'Mine' }]);
    k.seeing.value = { view: 'code', edit: false, full: false };
    usage.tally('inputs');
    vi.advanceTimersByTime(120_000);
    expect(next()).toEqual([]);
  });
});
