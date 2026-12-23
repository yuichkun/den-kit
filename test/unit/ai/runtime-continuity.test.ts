import { randomUUID } from 'node:crypto';
import { lstat, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimpleStreamOptions } from '@earendil-works/pi-ai';
import { afterEach, beforeEach, expect, it, vi } from 'vite-plus/test';
import { ConversationEngine } from '../../../bridge/pi/engine.ts';
import { RuntimeHost, type HostSetup } from '../../../bridge/pi/host.ts';
import type { Connection } from '../../../bridge/pi/providers.ts';
import type { TurnRequest, TurnSink } from '../../../bridge/runtime.ts';
import { EditorTurns } from '../../../bridge/turns.ts';
import type { LlmEvent } from '../../../src/host/ai.ts';
import { fixtureModel, musicProvider } from '../../fakes/music-provider.ts';

vi.mock('node:fs/promises', async original => {
  const fs = await original<typeof import('node:fs/promises')>();
  return { ...fs, lstat: vi.fn(fs.lstat) };
});

const settings = { model: fixtureModel.id, effort: '', speed: '' };
const catalog = [{ id: fixtureModel.id, name: 'Studio', images: true, contextWindow: 32000 }];
const connection: Connection = { route: 'ollama', catalog };
const request = (id: string, thread?: string): TurnRequest => ({
  id,
  thread,
  text: 'Describe the bass.',
  instructions: 'Describe the instrument.',
  workspace: false,
});
function recorder() {
  const events: LlmEvent[] = [];
  let resolve!: () => void;
  const done = new Promise<void>(ready => {
    resolve = ready;
  });
  const sink: TurnSink = {
    call: () => {},
    event: event => {
      events.push(event);
      if (event.kind === 'done' || event.kind === 'steered') resolve();
    },
  };
  return { sink, events, done };
}
let directory: string;
let host: RuntimeHost | undefined;
beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'kit-continuity-'));
});
afterEach(async () => {
  vi.useRealTimers();
  await host?.stop();
  host = undefined;
  await rm(directory, { recursive: true, force: true });
});
function runtime(engine: HostSetup['engine'], secret: HostSetup['secret'] = async () => undefined) {
  host = new RuntimeHost({
    initial: { using: 'ollama', enabled: { ollama: { catalog, settings } } },
    secret,
    engine,
    enable: async () => null,
    save: () => {},
    usage: async () => {},
  });
  return host;
}

it('keeps additions during authorization and database startup in the original turn, even across a final answer', async () => {
  const inputs: string[] = [];
  const model = vi.fn(
    () =>
      new ConversationEngine(directory, () =>
        musicProvider((_model, context) => {
          inputs.push(JSON.stringify(context.messages));
          return [
            {
              type: 'text',
              text: inputs.at(-1)!.includes('Keep it dark.') ? 'Dark bass.' : 'Bass.',
            },
          ];
        }),
      ),
  );
  let authorize!: () => void;
  const auth = new Promise<void>(ready => {
    authorize = ready;
  });
  const runtimeHost = runtime(model, async () => {
    await auth;
    return undefined;
  });
  const main = recorder(),
    early = recorder(),
    opening = recorder(),
    late = recorder();
  runtimeHost.startTurn(request('main'), {
    ...main.sink,
    event: event => {
      main.sink.event(event);
      if (event.kind === 'started')
        runtimeHost.steer({ id: 'opening', target: 'main', text: 'Keep it dark.' }, opening.sink);
    },
  });
  runtimeHost.steer(
    {
      id: 'early',
      target: 'main',
      text: 'Use a low octave.',
      context: 'The filter is selected.',
      images: ['data:image/png;base64,aGVsbG8='],
    },
    early.sink,
  );
  expect(model).not.toHaveBeenCalled();
  authorize();
  await Promise.all([main.done, early.done, opening.done]);
  expect(early.events).toEqual([{ kind: 'steered', target: 'main' }]);
  expect(opening.events).toEqual(early.events);
  expect(main.events.filter(e => e.kind === 'done')).toMatchObject([{ status: 'completed' }]);
  expect(main.events.filter(e => e.kind === 'message')).toEqual([
    { kind: 'message', text: 'Dark bass.' },
  ]);
  expect(inputs.at(-1)).toContain('The filter is selected.');
  expect(inputs.at(-1)).toContain('image/png');
  const thread = main.events.find(e => e.kind === 'thread')!.thread;
  const lines = await runtimeHost.conversation(thread);
  expect(lines?.filter(l => l.who === 'person').map(l => l.text)).toEqual([
    'Describe the bass.',
    'Use a low octave.',
    'Keep it dark.',
  ]);
  runtimeHost.steer({ id: 'late', target: 'main', text: 'Brighten it.' }, late.sink);
  expect(late.events).toMatchObject([{ kind: 'done', error: { code: 'not-steerable' } }]);
});

it.each([
  ['before any answer', [{ add: 'Keep it dark.', fails: true }]],
  ['after an answer', [{ add: 'Use a low octave.' }, { add: 'Keep it dark.', fails: true }]],
])(
  'ends a request that fails %s with its reason even while an addition waits, and answers the next one',
  async (_when, script) => {
    type Reply = { add?: string; fails?: boolean };
    let replies: Reply[] = [];
    let running = '';
    const inputs: string[] = [];
    const additions: LlmEvent[] = [];
    const factory = vi.fn(
      () =>
        new ConversationEngine(directory, () =>
          musicProvider(async (_model, context) => {
            inputs.push(JSON.stringify(context.messages));
            const { add, fails } = replies.shift()!;
            if (add) {
              const addition = recorder();
              shared.steer({ id: randomUUID(), target: running, text: add }, addition.sink);
              await addition.done;
              additions.push(...addition.events);
            }
            if (fails) throw Error('insufficient_quota');
            return [{ type: 'text', text: 'Bass.' }];
          }),
        ),
    );
    const shared = runtime(factory);
    let thread: string | undefined;
    const ask = async (...script: Reply[]) => {
      replies = script;
      running = randomUUID();
      const turn = recorder();
      shared.startTurn(request(running, thread), turn.sink);
      await turn.done;
      thread = turn.events.find(e => e.kind === 'thread')!.thread;
      return turn.events.at(-1)!;
    };
    const alone = await ask({ fails: true });
    expect(alone).toMatchObject({ kind: 'done', status: 'failed', error: { code: 'quota' } });
    expect(await ask(...script)).toEqual({ ...alone, ms: expect.any(Number) });
    expect(additions.map(e => e.kind)).toEqual(script.map(() => 'steered'));
    expect(await ask({})).toMatchObject({ kind: 'done', status: 'completed' });
    // The waiting addition reached no model, and the runtime never restarted.
    expect(inputs).toHaveLength(script.length + 2);
    expect(inputs.join()).not.toContain('Keep it dark.');
    expect(factory).toHaveBeenCalledOnce();
    expect(shared.status.state).toBe('ok');
  },
);

it('clears explicit reasoning at the provider on Default, including a new model and connection', async () => {
  const sent: Array<[string, string, string | undefined]> = [];
  const engine = new ConversationEngine(directory, c =>
    musicProvider(
      (model, _context, options) => {
        sent.push([c.route, model.id, (options as SimpleStreamOptions)?.reasoning]);
        return [{ type: 'text', text: 'Low notes.' }];
      },
      { ...fixtureModel, reasoning: true, id: c.catalog[0].id },
    ),
  );
  let thread: string | undefined;
  const turns = [
    ['openai', 'studio', ''],
    ['openai', 'studio', 'high'],
    ['openai', 'studio', ''],
    ['openai', 'studio', 'low'],
    ['openai', 'studio', ''],
    ['openai', 'studio', 'high'],
    ['openai', 'alternate', ''],
    ['openai', 'alternate', 'high'],
    ['plan', 'alternate', ''],
  ] as const;
  try {
    for (const [route, model, effort] of turns) {
      const { sink, events, done } = recorder();
      engine.start(
        request(randomUUID(), thread),
        { route, catalog: [{ ...catalog[0], id: model }] },
        { ...settings, model, effort },
        sink,
      );
      await done;
      expect(events.at(-1)).toMatchObject({ kind: 'done', status: 'completed' });
      const started = events.find(e => e.kind === 'thread')!;
      expect(started.fresh).toBe(false);
      thread ??= started.thread;
      expect(started.thread).toBe(thread);
    }
    expect(sent).toEqual(
      turns.map(([route, model, effort]) => [route, model, effort || undefined]),
    );
  } finally {
    await engine.close();
  }
});

it.each(['not a SQLite file', ''])(
  'keeps an unreadable current database (%j) and continues in a fresh conversation',
  async bytes => {
    const old = randomUUID(),
      path = join(directory, old, 'conversation-v1.sqlite');
    await mkdir(join(directory, old));
    await writeFile(path, bytes);
    const answer = vi.fn(() => [{ type: 'text' as const, text: 'Bass.' }]);
    const engine = new ConversationEngine(directory, () => musicProvider(answer));
    try {
      expect(await engine.conversation(old)).toBeNull();
      let thread: string = old;
      for (const fresh of [true, false]) {
        const turn = recorder();
        engine.start(request(randomUUID(), thread), connection, settings, turn.sink);
        await turn.done;
        expect(turn.events.at(-1)).toMatchObject({ status: 'completed' });
        const started = turn.events.find(e => e.kind === 'thread')!;
        expect(started.fresh).toBe(fresh);
        if (fresh) expect(started.thread).not.toBe(old);
        else expect(started.thread).toBe(thread);
        thread = started.thread;
      }
      expect(answer).toHaveBeenCalledTimes(2);
      expect(await engine.conversation(thread)).toHaveLength(4);
      expect(await readFile(path, 'utf8')).toBe(bytes);
    } finally {
      await engine.close();
    }
  },
);

it('starts fresh when access to a saved conversation is denied, preserving the original', async () => {
  const answer = vi.fn(() => [{ type: 'text' as const, text: 'Bass.' }]);
  const engine = new ConversationEngine(directory, () => musicProvider(answer));
  const ask = async (thread?: string) => {
    const turn = recorder();
    engine.start(request(randomUUID(), thread), connection, settings, turn.sink);
    await turn.done;
    expect(turn.events.at(-1)).toMatchObject({ status: 'completed' });
    return turn.events.find(e => e.kind === 'thread')!;
  };
  const denied = Object.assign(Error('Permission denied.'), { code: 'EACCES' });
  try {
    const old = (await ask()).thread;
    const original = await engine.conversation(old);
    expect(original).toHaveLength(2);
    vi.mocked(lstat).mockRejectedValueOnce(denied);
    expect(await engine.conversation(old)).toBeNull();
    vi.mocked(lstat).mockRejectedValueOnce(denied);
    await expect(engine.forget(old)).rejects.toBe(denied);
    vi.mocked(lstat).mockRejectedValueOnce(denied);
    const next = await ask(old);
    expect(next.fresh).toBe(true);
    expect(next.thread).not.toBe(old);
    expect((await ask(next.thread)).thread).toBe(next.thread);
    expect(await engine.conversation(old)).toEqual(original);
    expect(await engine.conversation(next.thread)).toHaveLength(4);
    expect(answer).toHaveBeenCalledTimes(3);
  } finally {
    await engine.close();
  }
});

it('says what a request used, apart from what all its conversation has used', async () => {
  const engine = new ConversationEngine(directory, () =>
    musicProvider(() => [{ type: 'text', text: 'Bass.' }]),
  );
  const ask = async (thread?: string) => {
    const turn = recorder();
    engine.start(request(randomUUID(), thread), connection, settings, turn.sink);
    await turn.done;
    return {
      thread: turn.events.find(e => e.kind === 'thread')!.thread,
      usage: turn.events.find(e => e.kind === 'usage')!,
    };
  };
  // The fixture model's call uses 12 tokens of input and 4 of output.
  const one = { input: 12, cached: 0, output: 4, reasoning: 0, total: 16 };
  try {
    const first = await ask();
    expect(first.usage).toMatchObject({ total: one, last: one, request: one });
    const second = await ask(first.thread);
    expect(second.usage).toMatchObject({
      total: { input: 24, cached: 0, output: 8, reasoning: 0, total: 32 },
      last: one,
      request: one,
    });
  } finally {
    await engine.close();
  }
});

it('limits four requests across editor windows during authorization and checks again at install time', async () => {
  let authorize!: () => void;
  const waiting = new Promise<void>(ready => {
    authorize = ready;
  });
  const secret = vi.fn(async () => {
    await waiting;
    return undefined;
  });
  const factory = vi.fn(() => new ConversationEngine(directory));
  const shared = runtime(factory, secret);
  const messages: unknown[] = [];
  const windows = Array.from(
    { length: 5 },
    () => new EditorTurns(shared, shared.access, m => messages.push(m)),
  );
  const start = { t: 'llm.start' as const, ...request('same-external-id') };
  for (const page of windows) await page.handle(start);
  expect(secret).toHaveBeenCalledTimes(4);
  expect(messages).toMatchObject([
    {
      event: {
        kind: 'done',
        status: 'failed',
        error: { message: expect.stringContaining('Four') },
      },
    },
  ]);
  expect(() => shared.prepareForUpdate()).toThrow(/current AI request/);
  await windows[0].handle({ t: 'llm.stop', id: start.id });
  await windows[4].handle(start);
  expect(secret).toHaveBeenCalledTimes(5);
  for (const page of windows) page.close();
  shared.prepareForUpdate();
  expect(() => shared.startTurn(request('too-late'), recorder().sink)).toThrow();
  authorize();
  await waiting;
  expect(factory).not.toHaveBeenCalled();
});

it('keeps editor history refreshes within the worker restart limit', async () => {
  vi.useFakeTimers();
  const thread = randomUUID();
  const lines = [{ who: 'ai' as const, text: 'Bass.' }];
  const read = vi.fn(async () => lines);
  const factory = vi.fn(() => ({
    start: () => {},
    steer: async () => {},
    result: () => {},
    stop: async () => {},
    close: async () => {},
    conversation: read,
    forget: async () => {},
  }));
  const shared = runtime(factory);
  // A work with unread history tries again on every status notification.
  let history = shared.conversation(thread);
  shared.onStatus(() => {
    history = shared.conversation(thread);
  });
  await history;
  shared.crashed();
  await vi.advanceTimersByTimeAsync(1999);
  expect(factory).toHaveBeenCalledTimes(1);
  expect(await history).toBeNull();
  await vi.advanceTimersByTimeAsync(1);
  expect(await history).toEqual(lines);
  shared.crashed();
  await vi.advanceTimersByTimeAsync(5000);
  expect(await history).toBeNull();
  await expect(shared.forget(thread)).rejects.toThrow();
  expect(factory).toHaveBeenCalledTimes(2);
  await shared.restart();
  expect(await history).toEqual(lines);
  await shared.stop();
  expect(await shared.conversation(thread)).toBeNull();
  await expect(shared.forget(thread)).rejects.toThrow();
  expect(factory).toHaveBeenCalledTimes(3);
  expect(read).toHaveBeenCalledTimes(3);
});

it('recovers from a worker exit without replaying requests or additions and limits restart loops', async () => {
  vi.useFakeTimers();
  const requests: string[] = [];
  const factory = vi.fn(() => ({
    start: (
      r: TurnRequest,
      _connection: Connection,
      _settings: typeof settings,
      sink: TurnSink,
    ) => {
      requests.push(r.id);
      if (r.id === 'next') sink.event({ kind: 'done', status: 'completed', ms: 1 });
    },
    steer: async () => {},
    result: () => {},
    stop: async () => {},
    close: async () => {},
    conversation: async () => null,
    forget: async () => {},
  }));
  const shared = runtime(factory);
  const active = recorder(),
    opening = recorder(),
    follow = recorder(),
    next = recorder();
  shared.startTurn(request('running'), active.sink);
  await vi.advanceTimersByTimeAsync(0);
  shared.startTurn(request('starting'), opening.sink);
  shared.steer({ id: 'add', target: 'starting', text: 'Less resonance.' }, follow.sink);
  shared.crashed();
  expect(shared.status).toMatchObject({
    state: 'error',
    fix: expect.stringContaining('Reconnect AI'),
  });
  await vi.advanceTimersByTimeAsync(5000);
  expect(active.events).toMatchObject([{ kind: 'done', status: 'failed' }]);
  expect(opening.events).toMatchObject([{ kind: 'done', status: 'failed' }]);
  expect(follow.events).toMatchObject([{ kind: 'done', error: { code: 'refused' } }]);
  expect(shared.status.state).toBe('ok');
  expect(factory).toHaveBeenCalledTimes(2);
  expect(requests).toEqual(['running']);
  shared.startTurn(request('next'), next.sink);
  await next.done;
  expect(requests).toEqual(['running', 'next']);
  shared.crashed();
  await vi.advanceTimersByTimeAsync(5000);
  shared.crashed();
  await vi.advanceTimersByTimeAsync(5000);
  expect(shared.status.state).toBe('error');
  expect(factory).toHaveBeenCalledTimes(3);
  await shared.restart();
  expect(shared.status.state).toBe('ok');
  shared.crashed();
  await shared.stop();
  await vi.advanceTimersByTimeAsync(5000);
  expect(factory).toHaveBeenCalledTimes(4);
});

it('keeps startup, the final reply and pending edits when disconnected progress fills the buffer', async () => {
  const shared = runtime(() => new ConversationEngine(directory));
  const starts = vi.spyOn(shared, 'startTurn').mockImplementation(() => {});
  const replay: unknown[] = [];
  const page = new EditorTurns(shared, shared.access, () => {});
  await page.handle({ t: 'llm.start', ...request('old') });
  await page.handle({ t: 'llm.start', ...request('next'), newWork: true });
  expect(page.detach()).toBe(true);
  const old = starts.mock.calls[0]![1];
  const next = starts.mock.calls[1]![1];
  for (let i = 0; i < 5001; i++) old.event({ kind: 'delta', text: 'a' });
  next.event({ kind: 'activity', what: 'Reading' });
  next.event({ kind: 'thread', thread: 'new-thread', fresh: false });
  next.event({ kind: 'started', turn: 'new-turn' });
  old.event({ kind: 'message', text: 'A complete answer.' });
  old.event({ kind: 'done', status: 'completed', ms: 100 });
  next.call('edit', 'kit_apply_ops', { ops: [{ op: 'setName', name: 'Keys' }] });
  page.attach(m => replay.push(m));
  expect(replay.slice(5000)).toMatchObject([
    { id: 'next', event: { kind: 'thread', thread: 'new-thread' } },
    { id: 'next', event: { kind: 'started', turn: 'new-turn' } },
    { id: 'old', event: { kind: 'message', text: 'A complete answer.' } },
    { id: 'old', event: { kind: 'done' } },
    { id: 'next', t: 'tool.call', callId: 'edit', tool: 'kit_apply_ops' },
  ]);
  next.event({ kind: 'done', status: 'completed', ms: 150 });
  page.close();
});
