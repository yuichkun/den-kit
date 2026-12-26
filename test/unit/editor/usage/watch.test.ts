// What a session records by being watched (src/editor/usage/watch.ts): the start of a run and
// what is on screen then; one `edit` for each step of the history, with a part for each thing it
// added, removed and set, a drag as one record, the AI's as part of its tool call, and a code
// part's own only counted; undo naming the record it takes back; a request to the AI with its
// tool calls; each minute with input or sound; and a changed work's counts when it is closed.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vite-plus/test';
import { ref, shallowRef } from 'vue';
import type { RequestMoment } from '../../../../src/ai/requests.ts';
import { KitSession } from '../../../../src/editor/session.ts';
import { Usage } from '../../../../src/editor/usage/recorder.ts';
import { watchUsage } from '../../../../src/editor/usage/watch.ts';
import type { UsageRun } from '../../../../src/host/consent.ts';
import type { UsageRecord } from '../../../../src/host/usage.ts';
import { catalog } from '../../../../src/sound/blocks/index.ts';
import { starter } from '../../../../src/work/starters.ts';
import { id, ids } from '../../consent/fakes.ts';

const run = (more: Partial<UsageRun> = {}): UsageRun => ({
  id: id(800),
  install: id(900),
  began: null,
  off: [],
  lost: { dropped: 0, invalid: 0, off: 0 },
  ...more,
});

function setup(options: { ai?: boolean; pod?: boolean } = {}) {
  const session = new KitSession({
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
  });
  session.replace(starter('bass', catalog), 'Bass', false);
  const followers = new Set<(moment: RequestMoment) => void>();
  if (options.ai) {
    session.bridge = {
      state: shallowRef({ connection: 'online', runtime: { state: 'ok' } }),
      access: {
        info: async () => ({
          ways: [{ id: 'openai', kind: 'key', name: 'OpenAI', usage: false, state: { is: 'on' } }],
          using: 'openai',
          aiBusy: false,
        }),
      },
      settings: {
        info: async () => ({ settings: { model: 'gpt-5.5', effort: 'high', speed: '' } }),
      },
    } as never;
    session.requests = {
      follow(listener: (moment: RequestMoment) => void) {
        followers.add(listener);
        return () => followers.delete(listener);
      },
    } as never;
  }
  const status = shallowRef<{ is: string }>({ is: 'off' });
  const timings = ref<Record<string, number>>({});
  if (options.pod) session.pod = { status, timings } as never;

  const made: UsageRecord[] = [];
  const usage = new Usage({ record: (_run, record) => void made.push(record) }, null, {
    now: () => Date.now(),
    clock: () => Date.now(),
    uuid: ids(),
  });
  const stop = watchUsage(session, usage, {
    launch: { first: true, restore: 'none', startup_ms: 420, from: 'share' },
    crashes: async () => true,
    everyMs: 250,
    settleMs: 10_000,
  });
  const commit: KitSession['commit'] = (intents, more) => {
    const result = session.commit(intents, more);
    if (!result.ok) throw result.error;
    return result;
  };
  return {
    session,
    usage,
    made,
    stop,
    commit,
    status,
    timings,
    tell: (moment: RequestMoment) => {
      for (const follower of followers) follower(moment);
    },
    /** The records of these names, as [name, values] or with more of each. */
    named: (...names: string[]) => made.filter(record => names.includes(record.name)),
    /** Starts from no records. */
    clear: () => void made.splice(0),
  };
}
const brief = (records: UsageRecord[]) => records.map(({ name, props }) => [name, props]);
/** The records with their numbers counted from the lowest of them. */
function fromZero(records: UsageRecord[]): UsageRecord[] {
  const base = Math.min(...records.map(record => record.seq));
  return records.map(record => ({
    ...record,
    seq: record.seq - base,
    ...(record.parent === undefined ? {} : { parent: record.parent - base }),
  }));
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(Date.UTC(2026, 11, 19, 12));
});
afterEach(() => {
  vi.useRealTimers();
});

describe('a run', () => {
  it('begins with how den-kit opened and what is on screen', async () => {
    const { usage, made, session } = setup();
    expect(made).toEqual([]);
    usage.begin(run({ began: 'first' }));
    expect(brief(made)).toEqual([
      ['app.start', { first: true, restore: 'none', startup_ms: 420, from: 'share' }],
      ['view.show', { view: 'sound', edit: false, full: false }],
      ['audio.state', { state: session.engineState.value }],
      ['consent.set', { where: 'first', version: 1 }],
    ]);
  });

  it('says where the person came from only in the first run of an install', () => {
    const { usage, named } = setup();
    usage.begin(run());
    expect(named('app.start')[0]!.props).toEqual({ first: true, restore: 'none', startup_ms: 420 });
  });

  it('says what is chosen once things have settled, or before when den-kit closes first', async () => {
    const settled = setup({ ai: true });
    settled.usage.begin(run());
    await vi.advanceTimersByTimeAsync(9_000);
    expect(settled.named('app.state')).toEqual([]);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(settled.named('app.state')).toHaveLength(1);
    expect(settled.named('app.state')[0]).toMatchObject({
      at: Date.UTC(2026, 11, 19, 12) + 10_000,
      props: {
        clip: true,
        mute: true,
        ai_ready: true,
        ai_kind: 'key',
        ai_route: 'openai',
        ai_model: 'gpt-5.5',
        ai_effort: 'high',
        ai_speed: 'standard',
        crashes: true,
        midi: 'off',
      },
    });

    // What takes a moment to ask is left out when den-kit closes before it came.
    const closed = setup({ ai: true });
    closed.usage.begin(run());
    closed.usage.stop();
    await vi.advanceTimersByTimeAsync(0);
    expect(
      brief(closed.made)
        .map(([name]) => name)
        .slice(-2),
    ).toEqual(['app.state', 'app.stop']);
    expect(closed.named('app.state')[0]!.props).toEqual({
      theme: expect.any(String),
      clip: true,
      mute: true,
      ai_ready: true,
      midi: 'off',
    });

    // Another work opens first: the record waits for what it asked, and is made once.
    const replaced = setup({ ai: true });
    replaced.usage.begin(run());
    replaced.usage.flush();
    expect(replaced.named('app.state')).toEqual([]);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(replaced.named('app.state')).toHaveLength(1);
    expect(replaced.named('app.state')[0]!.props).toMatchObject({ ai_model: 'gpt-5.5' });
  });

  it('records nothing while usage data is off, and says the states again in the next run', () => {
    const { usage, made, session, commit, clear } = setup();
    commit([{ op: 'addNode', node: { id: 'm1', type: 'kit.mtof' } }]);
    session.seeing.value = { view: 'ui', edit: true, full: false };
    expect(made).toEqual([]);
    usage.begin(run());
    usage.end();
    clear();
    session.seeing.value = { view: 'code', edit: false, full: false };
    expect(made).toEqual([]);
    usage.begin(run({ id: id(801) }));
    expect(brief(made)).toContainEqual(['view.show', { view: 'code', edit: false, full: false }]);
  });
});

describe('states', () => {
  it('are recorded when they change', () => {
    const { usage, session, named, clear } = setup();
    usage.begin(run());
    clear();
    session.seeing.value = { view: 'ui', edit: true, full: false };
    session.seeing.value = { view: 'ui', edit: true, full: false, zoom: 2 };
    session.seeing.value = { view: 'sound', edit: true, full: false };
    expect(brief(named('view.show'))).toEqual([
      ['view.show', { view: 'ui', edit: true, full: false }],
      // Editing is of the UI view.
      ['view.show', { view: 'sound', edit: false, full: false }],
    ]);
    session.startShown.value = { first: true };
    session.startShown.value = null;
    session.startShown.value = { first: false };
    expect(brief(named('start.show'))).toEqual([
      ['start.show', { first: true }],
      ['start.show', { first: false }],
    ]);
    session.midiInputs.value = 2;
    session.midiState.value = 'on';
    session.midiInputs.value = 3;
    session.midiState.value = 'denied';
    expect(brief(named('midi.state'))).toEqual([
      ['midi.state', { state: 'on', inputs: 2 }],
      ['midi.state', { state: 'on', inputs: 3 }],
      ['midi.state', { state: 'denied' }],
    ]);
  });

  it('say how the code tools came to rest, with how long starting took', () => {
    const { usage, named, status, timings } = setup({ pod: true });
    usage.begin(run());
    // Tools that were never started say nothing.
    expect(named('workspace.state')).toEqual([]);
    status.value = { is: 'booting' };
    status.value = { is: 'installing' };
    timings.value = { bootMs: 900, syncMs: 40, installMs: 5000, builderMs: 700 };
    status.value = { is: 'ready' };
    status.value = { is: 'starting' };
    status.value = { is: 'failed' };
    expect(brief(named('workspace.state'))).toEqual([
      [
        'workspace.state',
        { state: 'ready', boot_ms: 900, sync_ms: 40, install_ms: 5000, builder_ms: 700 },
      ],
      [
        'workspace.state',
        {
          state: 'failed',
          boot_ms: 900,
          sync_ms: 40,
          install_ms: 5000,
          builder_ms: 700,
          crashes: 1,
          reason: 'starting',
        },
      ],
    ]);
  });
});

describe('a change to the work', () => {
  it('is one edit for a step of the history, with a part for each thing it added and set', () => {
    const { usage, made, commit, clear } = setup();
    usage.begin(run());
    clear();
    commit([
      { op: 'addNode', node: { id: 'k1', type: 'ui.knob', config: { min: 36, max: 84 } } },
      { op: 'addNode', node: { id: 'm1', type: 'kit.mtof' } },
      { op: 'addNode', node: { id: 'm2', type: 'kit.mtof' } },
      { op: 'connect', from: { node: 'k1', port: 'out' }, to: { node: 'm1', port: 'note' } },
    ]);
    commit([
      { op: 'setConfig', node: 'k1', key: 'unit', value: 'note' },
      { op: 'setValue', node: 'm2', port: 'note', value: 72 },
    ]);
    expect(
      fromZero(made).map(({ seq, name, parent, props }) => [seq, name, parent, props]),
    ).toEqual([
      [0, 'edit', undefined, { by: 'person', add_node: 3, add_edge: 1 }],
      [1, 'module.add', 0, { type: 'ui.knob' }],
      [2, 'module.add', 0, { type: 'kit.mtof' }],
      [3, 'module.add', 0, { type: 'kit.mtof' }],
      [4, 'edit', undefined, { by: 'person', set_config: 1, set_value: 1 }],
      [5, 'value.set', 4, { what: 'setting', type: 'ui.knob', input: 'unit' }],
      [6, 'value.set', 4, { what: 'value', type: 'kit.mtof', input: 'note' }],
    ]);
  });

  it('is one edit for a drag, recorded when the drag can take no more', async () => {
    const { usage, made, commit, clear, session } = setup();
    usage.begin(run());
    commit([{ op: 'addNode', node: { id: 'k1', type: 'ui.knob' } }]);
    clear();
    const began = Date.now();
    for (const value of [0.2, 0.4, 0.6]) {
      commit([{ op: 'setValue', node: 'k1', port: 'value', value }], { gesture: 'g1' });
      await vi.advanceTimersByTimeAsync(100);
    }
    expect(made).toEqual([]);
    // What happens meanwhile is numbered after the drag, which began before it.
    usage.event('view.show', { view: 'ui' });
    await vi.advanceTimersByTimeAsync(session.history.mergeWindowMs + 50);
    expect(
      fromZero(made).map(({ seq, at, ms, name, parent, props }) => [
        seq,
        at,
        ms,
        name,
        parent,
        props,
      ]),
    ).toEqual([
      [1, began + 300, undefined, 'view.show', undefined, { view: 'ui' }],
      [0, began, 200, 'edit', undefined, { by: 'person', set_value: 1 }],
      // A control's own value has no name of an input.
      [2, began, undefined, 'value.set', 0, { what: 'value', type: 'ui.knob' }],
    ]);
  });

  it.each([false, true])('records one edit for a long press (flush during press: %s)', flush => {
    const { usage, commit, clear, named, session } = setup();
    usage.begin(run());
    commit([{ op: 'addNode', node: { id: 'hold', type: 'ui.button' } }]);
    clear();
    const press = (value: boolean) =>
      commit([{ op: 'setValue', node: 'hold', port: 'value', value }], { gesture: 'press' });
    press(true);
    vi.advanceTimersByTime(2000);
    expect(named('edit')).toHaveLength(0);
    if (flush) usage.flush();
    press(false);
    session.undo();
    expect(named('edit')).toHaveLength(1);
    const edit = named('edit')[0]!;
    if (!flush) expect(edit.ms).toBe(2000);
    expect(named('undo')[0]!.props?.of).toBe(edit.seq);
  });

  it('ends a drag when another change, an undo or the close of the work comes first', () => {
    const { usage, commit, clear, named, session } = setup();
    usage.begin(run());
    commit([{ op: 'addNode', node: { id: 'k1', type: 'ui.knob' } }]);
    clear();
    commit([{ op: 'setValue', node: 'k1', port: 'value', value: 0.2 }], { gesture: 'g1' });
    commit([{ op: 'addNode', node: { id: 'm1', type: 'kit.mtof' } }]);
    expect(brief(named('edit'))).toEqual([
      ['edit', { by: 'person', set_value: 1 }],
      ['edit', { by: 'person', add_node: 1 }],
    ]);
    clear();
    commit([{ op: 'setValue', node: 'k1', port: 'value', value: 0.3 }], { gesture: 'g2' });
    session.undo();
    expect(brief(named('edit', 'undo')).map(([name]) => name)).toEqual(['edit', 'undo']);
    clear();
    commit([{ op: 'setValue', node: 'k1', port: 'value', value: 0.4 }], { gesture: 'g3' });
    usage.flush();
    expect(named('edit')).toHaveLength(1);
  });

  it("is part of the tool call that made it when it is the AI's", async () => {
    const { usage, made, commit, clear, tell } = setup({ ai: true });
    usage.begin(run());
    await vi.advanceTimersByTimeAsync(0);
    clear();
    const line = { attached: [] } as never;
    tell({ kind: 'started', request: 'r1', line });
    tell({ kind: 'tool', request: 'r1', call: 'c1', tool: 'kit_apply_ops', sub: false });
    commit([{ op: 'addNode', node: { id: 'm1', type: 'kit.mtof' } }], {
      author: { kind: 'ai-llm', take: 'r1', call: 'c1' },
    });
    // A change that names no call is part of the request.
    commit([{ op: 'addNode', node: { id: 'm2', type: 'kit.mtof' } }], {
      author: { kind: 'ai-llm', take: 'r1' },
    });
    tell({ kind: 'tool.done', request: 'r1', call: 'c1', ok: true });
    tell({
      kind: 'ended',
      request: 'r1',
      status: 'applied',
      agents: 0,
      tools: 1,
      firstChangeMs: null,
      tokens: null,
      windowPercent: null,
      fresh: false,
    });
    await vi.advanceTimersByTimeAsync(0);
    // The request is 0 and its tool call 1.
    expect(fromZero(made).map(({ seq, name, parent }) => [seq, name, parent])).toEqual([
      [2, 'edit', 1],
      [3, 'module.add', 2],
      [4, 'edit', 0],
      [5, 'module.add', 4],
      [1, 'ai.tool', 0],
      [0, 'ai.request', undefined],
    ]);
    expect(made.find(record => record.name === 'edit')!.props).toEqual({ by: 'ai', add_node: 1 });
  });

  it('is only counted when a code part made it', async () => {
    const { usage, commit, clear, named } = setup();
    usage.begin(run());
    commit([{ op: 'addNode', node: { id: 'k1', type: 'ui.knob' } }]);
    clear();
    commit(
      [
        { op: 'setValue', node: 'k1', port: 'value', value: 0.2 },
        { op: 'setConfig', node: 'k1', key: 'unit', value: 'note' },
      ],
      { author: { kind: 'part', element: 'e1' } },
    );
    expect(named('edit', 'value.set')).toEqual([]);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(named('app.active')[0]!.props).toMatchObject({ view: 'sound', part_sets: 2 });
  });

  it('is named by the undo and the redo that take it back and bring it again', async () => {
    const { usage, commit, clear, named, session } = setup();
    usage.begin(run());
    clear();
    commit([{ op: 'addNode', node: { id: 'm1', type: 'kit.mtof' } }]);
    const edit = named('edit')[0]!.seq;
    await vi.advanceTimersByTimeAsync(4_000);
    session.undo();
    session.redo();
    expect(brief(named('undo', 'redo'))).toEqual([
      ['undo', { by: 'person', age_ms: 4_000, of: edit }],
      ['redo', { by: 'person', age_ms: 4_000, of: edit }],
    ]);
  });
});

describe('a work that was changed', () => {
  it('says what it holds when it is closed, and nothing when it was only looked at', () => {
    const { usage, commit, clear, named, session } = setup();
    usage.begin(run());
    clear();
    usage.flush();
    expect(named('work.state')).toEqual([]);

    commit([{ op: 'addNode', node: { id: 'm1', type: 'kit.mtof' } }]);
    clear();
    usage.flush();
    const [state] = named('work.state');
    const modules = Object.keys(session.doc.value.nodes).length;
    expect(state!.props).toMatchObject({ modules, effect: false });
    const types = named('work.module');
    expect(types.every(each => each.parent === state!.seq)).toBe(true);
    expect(types.reduce((sum, each) => sum + (each.props!.n as number), 0)).toBe(modules);
    expect(types.map(each => each.props!.type)).toContain('kit.mtof');
    // Its counts were said: closing it again says nothing more.
    clear();
    usage.flush();
    expect(named('work.state')).toEqual([]);
  });
});

describe('a request to the AI', () => {
  const line = (more: Record<string, unknown> = {}) => ({ attached: [], ...more }) as never;

  it('is one record when it ends, with what was chosen when it began and its tool calls', async () => {
    const { usage, made, clear, tell } = setup({ ai: true });
    usage.begin(run());
    await vi.advanceTimersByTimeAsync(0);
    clear();
    tell({ kind: 'started', request: 'r1', line: line({ attached: [{}, {}], sketch: {} }) });
    await vi.advanceTimersByTimeAsync(1_000);
    tell({ kind: 'tool', request: 'r1', call: 'c1', tool: 'kit_look', sub: false });
    await vi.advanceTimersByTimeAsync(500);
    tell({ kind: 'tool.done', request: 'r1', call: 'c1', ok: true });
    tell({ kind: 'tool', request: 'r1', call: 'c2', tool: 'someone_elses_tool', sub: true });
    tell({ kind: 'tool.done', request: 'r1', call: 'c2', ok: false });
    tell({ kind: 'added', request: 'r1', line: line() });
    await vi.advanceTimersByTimeAsync(2_500);
    tell({
      kind: 'ended',
      request: 'r1',
      status: 'applied',
      agents: 1,
      tools: 2,
      firstChangeMs: 1_800,
      tokens: { input: 12_345, cached: 10_000, output: 678, reasoning: 99 },
      windowPercent: 37,
      fresh: true,
    } as never);
    await vi.advanceTimersByTimeAsync(0);
    expect(
      fromZero(made).map(({ seq, ms, name, parent, props }) => [seq, ms, name, parent, props]),
    ).toEqual([
      [1, 500, 'ai.tool', 0, { tool: 'kit_look', sub: false, ok: true }],
      [2, 0, 'ai.tool', 0, { tool: 'other', sub: true, ok: false }],
      [3, undefined, 'ai.add', 0, { attachments: 0, sketch: false, screen: false }],
      [
        0,
        4_000,
        'ai.request',
        undefined,
        {
          attachments: 2,
          sketch: true,
          screen: false,
          result: 'applied',
          agents: 1,
          tools: 2,
          first_change_ms: 1_800,
          tokens_in: 12_000,
          tokens_cached: 10_000,
          tokens_out: 680,
          tokens_reasoning: 99,
          window_pct: 30,
          fresh: true,
          kind: 'key',
          route: 'openai',
          model: 'gpt-5.5',
          effort: 'high',
          speed: 'standard',
        },
      ],
    ]);
  });

  it('says why it failed, and that the AI could not take it', async () => {
    const { usage, clear, tell, named } = setup({ ai: true });
    usage.begin(run());
    await vi.advanceTimersByTimeAsync(0);
    clear();
    const failed = (request: string, error: string): RequestMoment => ({
      kind: 'ended',
      request,
      status: 'failed',
      agents: 0,
      tools: 0,
      firstChangeMs: null,
      tokens: null,
      windowPercent: null,
      fresh: false,
      error,
    });
    tell({ kind: 'refused', line: line() });
    tell({ kind: 'started', request: 'r1', line: line() });
    tell(failed('r1', 'quota'));
    tell({ kind: 'started', request: 'r2', line: line() });
    tell(failed('r2', 'a sentence of the service'));
    await vi.advanceTimersByTimeAsync(0);
    expect(named('ai.request').map(record => [record.props!.result, record.props!.error])).toEqual([
      ['failed', 'unavailable'],
      ['failed', 'quota'],
      ['failed', 'other'],
    ]);
  });
});

describe('each minute', () => {
  it('with input, notes or sound is one record of its view, and a quiet one is none', async () => {
    const { usage, session, named } = setup();
    usage.begin(run());
    await vi.advanceTimersByTimeAsync(60_000);
    expect(named('app.active')).toEqual([]);

    usage.tally('inputs', 3);
    usage.tally('notes_keys');
    await vi.advanceTimersByTimeAsync(30_000);
    // A minute is of one view: showing another ends it.
    session.seeing.value = { view: 'ui', edit: false, full: false };
    usage.tally('notes_screen', 2);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(named('app.active').map(({ ms, props }) => [ms, props])).toEqual([
      [
        30_000,
        expect.objectContaining({ view: 'sound', inputs: 3, notes_keys: 1, notes_screen: 0 }),
      ],
      [60_000, expect.objectContaining({ view: 'ui', inputs: 0, notes_screen: 2 })],
    ]);
  });

  it('ends with what it holds when the work is closed', () => {
    const { usage, named } = setup();
    usage.begin(run());
    usage.tally('inputs');
    usage.flush();
    expect(named('app.active')).toHaveLength(1);
  });
});

describe('watching', () => {
  it('stops', async () => {
    const { usage, commit, stop, clear, made, session } = setup();
    usage.begin(run());
    stop();
    clear();
    commit([{ op: 'addNode', node: { id: 'm1', type: 'kit.mtof' } }]);
    session.seeing.value = { view: 'ui', edit: false, full: false };
    usage.tally('inputs');
    await vi.advanceTimersByTimeAsync(120_000);
    expect(made).toEqual([]);
  });
});
