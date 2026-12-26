import { describe, expect, it } from 'vite-plus/test';
import { mkdtemp, rm, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ConversationEngine } from '../../../bridge/pi/engine.ts';
import { RuntimeHost, emptyRoutes } from '../../../bridge/pi/host.ts';
import { listModels, type Route } from '../../../bridge/pi/providers.ts';
import type { LlmEvent } from '../../../src/host/ai.ts';
import { fixtureModel, musicProvider } from '../../fakes/music-provider.ts';
import type { TurnSink } from '../../../bridge/runtime.ts';

const catalog = [
  {
    id: fixtureModel.id,
    name: fixtureModel.name,
    images: true,
    contextWindow: fixtureModel.contextWindow,
  },
];
describe('the host and durable runtime', () => {
  it('runs a musical request through each independently enabled route, reads history and forgets only the chosen conversation', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'kit-runtime-'));
    const engines: string[] = [];
    let answer = 0;
    const host = new RuntimeHost({
      initial: emptyRoutes(),
      engine: () =>
        new ConversationEngine(dir, connection => {
          engines.push(connection.route);
          return musicProvider(() =>
            ++answer % 2
              ? [{ type: 'toolCall', id: 'patch', name: 'kit_get_patch', arguments: {} }]
              : [{ type: 'text', text: 'The patch has a filter.' }],
          );
        }),
      save: () => {},
      enable: async () => ({ catalog, sealed: 'opaque fixture' }),
      secret: async () => undefined,
      usage: async () => {},
    });
    const threads: string[] = [];
    try {
      for (const id of ['plan', 'openai', 'anthropic', 'ollama'] as Route[]) {
        await host.access.turnOn(id);
        await expect
          .poll(async () => (await host.access.info()).ways.find(w => w.id === id)?.state.is)
          .toBe('on');
        await host.access.use(id);
        const events: LlmEvent[] = [];
        const calls: string[] = [];
        const done = new Promise<void>(resolve => {
          const sink: TurnSink = {
            event: e => {
              events.push(e);
              if (e.kind === 'done') resolve();
            },
            call: (key, tool) => {
              calls.push(tool);
              host.toolResult(id, key, { success: true, text: 'One filter.' });
            },
          };
          host.startTurn(
            {
              id,
              text: 'Describe the sound',
              instructions: 'Describe the synthesizer.',
              workspace: false,
            },
            sink,
          );
        });
        await done;
        const late = await new Promise<LlmEvent>(resolve =>
          host.steer(
            { id: 'follow-up', target: id, text: 'Keep the bass.' },
            { event: resolve, call: () => {} },
          ),
        );
        expect(late).toMatchObject({ kind: 'done', error: { code: 'not-steerable' } });
        expect(calls).toEqual(['kit_get_patch']);
        expect(events.at(-1)).toMatchObject({ kind: 'done', status: 'completed' });
        const thread = events.find(e => e.kind === 'thread')!.thread;
        threads.push(thread);
        expect(await host.conversation(thread)).toEqual([
          { who: 'person', text: 'Describe the sound' },
          { who: 'ai', text: 'The patch has a filter.' },
        ]);
        expect(JSON.stringify(await host.access.info())).not.toContain('opaque fixture');
      }
      expect(engines).toEqual(['plan', 'openai', 'anthropic', 'ollama']);
      expect(new Set(threads).size).toBe(4);
      await host.forget(threads[0]);
      expect(await host.conversation(threads[0])).toBeNull();
      expect(await readdir(dir)).toHaveLength(3);
    } finally {
      await host.stop();
      await rm(dir, { recursive: true, force: true });
    }
  });
  it('lists installed tool-capable models without treating a model limit as its running window', async () => {
    const payloads = [
      { models: [{ name: 'synth' }, { name: 'text' }] },
      {
        capabilities: ['tools', 'vision'],
        model_info: { 'general.architecture': 'studio', 'studio.context_length': 8192 },
      },
      { capabilities: ['completion'] },
    ];
    const items = await listModels('ollama', undefined, new AbortController().signal, async () =>
      Response.json(payloads.shift()),
    );
    expect(items).toEqual([{ id: 'synth', name: 'synth', images: true }]);
  });
});

it('keeps images and steering on the active turn, resumes the same conversation after reopening and clears its notes from the displayed history', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'kit-turn-'));
  const events: LlmEvent[] = [];
  let ready!: () => void, again!: () => void;
  const atTool = new Promise<void>(resolve => {
    ready = resolve;
  });
  const finished = new Promise<void>(resolve => {
    again = resolve;
  });
  const calls: string[] = [];
  const settings = { model: 'studio', effort: '', speed: '' },
    connection = { route: 'ollama' as const, catalog };
  const seen: string[] = [];
  const model = () =>
    musicProvider((_model, context) => {
      seen.push(JSON.stringify(context.messages));
      return seen.length === 1
        ? [{ type: 'toolCall', id: 'initial', name: 'kit_get_patch', arguments: {} }]
        : [{ type: 'text', text: 'Tone checked.' }];
    });
  const engine = new ConversationEngine(dir, model);
  let next: ConversationEngine | undefined;
  try {
    engine.start(
      {
        id: 'one',
        text: 'Polish the tone',
        context: 'The oscillator is selected.',
        instructions: 'Describe the tone.',
        images: [
          'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a5FoAAAAASUVORK5CYII=',
        ],
        workspace: false,
      },
      connection,
      settings,
      {
        event: e => {
          events.push(e);
          if (e.kind === 'done') again();
        },
        call: key => {
          calls.push(key);
          ready();
        },
      },
    );
    await atTool;
    expect(seen[0]).toContain('image/png');
    let steer: LlmEvent | undefined;
    await engine.steer(
      { id: 'note', target: 'one', text: 'Keep the bass.' },
      {
        event: e => {
          steer = e;
        },
        call: () => {},
      },
    );
    expect(steer).toMatchObject({ kind: 'steered', target: 'one' });
    engine.result('one', calls[0], { success: true, text: 'One oscillator.' });
    await finished;
    expect(seen.at(-1)).toContain('Keep the bass.');
    const id = events.find(e => e.kind === 'thread')!.thread;
    await engine.close();
    next = new ConversationEngine(dir, model);
    const follow: LlmEvent[] = [];
    await new Promise<void>(resolve =>
      next!.start(
        {
          id: 'two',
          text: 'Where is the filter?',
          instructions: 'Describe the tone.',
          workspace: false,
          thread: id,
        },
        connection,
        settings,
        {
          event: e => {
            follow.push(e);
            if (e.kind === 'done') resolve();
          },
          call: () => {},
        },
      ),
    );
    expect(follow[0]).toEqual({ kind: 'thread', thread: id, fresh: false });
    expect(await next.conversation(id)).toContainEqual({ who: 'person', text: 'Polish the tone' });
    expect(JSON.stringify(await next.conversation(id))).not.toContain('oscillator is selected');
  } finally {
    await engine.close();
    await next?.close();
    await rm(dir, { recursive: true, force: true });
  }
});

it('limits parallel musical sections to four and cancels their pending work with the parent', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'kit-sections-'));
  const names = ['Bass', 'Lead', 'Pad', 'Drums', 'Percussion'];
  const started = new Set<string>(),
    ended = new Set<string>();
  const events: LlmEvent[] = [];
  let childCalls = 0,
    allStarted!: () => void;
  const childrenReady = new Promise<void>(resolve => {
    allStarted = resolve;
  });
  let count = 0;
  const engine = new ConversationEngine(dir, () =>
    musicProvider(() => {
      count++;
      if (count === 1)
        return names.map((name, i) => ({
          type: 'toolCall',
          id: 'section-' + i,
          name: 'den_kit_section',
          arguments: { name, task: 'Describe the ' + name + ' sound.' },
        }));
      return [{ type: 'toolCall', id: 'read', name: 'kit_get_patch', arguments: {} }];
    }),
  );
  try {
    engine.start(
      {
        id: 'group',
        text: 'Check the instrument sections',
        instructions: 'Describe the synthesizer.',
        workspace: false,
      },
      { route: 'ollama', catalog },
      { model: 'studio', effort: '', speed: '' },
      {
        event: e => {
          events.push(e);
          if (e.kind === 'agent') (e.state === 'started' ? started : ended).add(e.agent);
        },
        call: (_id, _name, _args, agent) => {
          if (agent && ++childCalls === 4) allStarted();
        },
      },
    );
    await childrenReady;
    expect(started.size).toBe(4);
    expect(count).toBe(5);
    await engine.stop('group');
    expect(events.at(-1)).toMatchObject({ kind: 'done', status: 'interrupted' });
    expect(ended).toEqual(started);
    await new Promise(resolve => setTimeout(resolve, 30));
    expect(count).toBe(5);
  } finally {
    await engine.close();
    await rm(dir, { recursive: true, force: true });
  }
});

it('uses the runtime summarizer when a small model fills up, keeps raw history and accepts another request', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'kit-summary-'));
  let summaries = 0;
  const model = { ...fixtureModel, contextWindow: 2048 };
  const engine = new ConversationEngine(dir, () =>
    musicProvider((_model, context) => {
      const summary = context.messages.some(
        m =>
          m.role === 'system' &&
          typeof m.content === 'string' &&
          m.content.includes('context summarization'),
      );
      if (summary) summaries++;
      return [{ type: 'text', text: summary ? 'The bass stays low.' : 'Kept the bass.' }];
    }, model),
  );
  const connection = {
    route: 'ollama' as const,
    catalog: [{ ...catalog[0], contextWindow: model.contextWindow }],
  };
  let thread: string | undefined;
  const text = 'Play a low note. '.repeat(340);
  try {
    for (let i = 0; i < 5; i++) {
      const events: LlmEvent[] = [];
      await new Promise<void>(resolve =>
        engine.start(
          {
            id: 'music-' + i,
            thread,
            text: i === 4 ? 'Keep the bass.' : text,
            instructions: 'Describe the instrument.',
            workspace: false,
          },
          connection,
          { model: 'studio', effort: '', speed: '' },
          {
            event: e => {
              events.push(e);
              if (e.kind === 'done') resolve();
            },
            call: () => {},
          },
        ),
      );
      expect(events.at(-1)).toMatchObject({ kind: 'done', status: 'completed' });
      thread = events.find(e => e.kind === 'thread')!.thread;
    }
    expect(summaries).toBeGreaterThan(0);
    expect((await engine.conversation(thread!))!.filter(l => l.who === 'person')).toHaveLength(5);
  } finally {
    await engine.close();
    await rm(dir, { recursive: true, force: true });
  }
});

it('stops a turn left pending by a closed process before it opens the next model request', async () => {
  const { fork } = await import('node:child_process');
  const { fileURLToPath } = await import('node:url');
  const dir = await mkdtemp(join(tmpdir(), 'kit-interrupted-'));
  let modelCalls = 0;
  const engine = new ConversationEngine(dir, () =>
    musicProvider(() => {
      modelCalls++;
      return [{ type: 'text', text: 'A new phrase.' }];
    }),
  );
  const child = fork(
    fileURLToPath(new URL('../../fakes/interrupted-music-turn.ts', import.meta.url)),
    [dir],
    { stdio: ['ignore', 'ignore', 'ignore', 'ipc'], env: {}, execArgv: [] },
  );
  try {
    const id = await new Promise<string>((resolve, reject) => {
      let thread = '';
      child.once('message', m => {
        thread = (m as { thread: string }).thread;
      });
      child.once('error', reject);
      child.once('exit', code =>
        code === 0 && thread ? resolve(thread) : reject(Error('Fixture did not save the turn.')),
      );
    });
    expect(await engine.conversation(id)).toContainEqual({
      who: 'person',
      text: 'Describe the oscillator.',
    });
    expect(modelCalls).toBe(0);
    const events: LlmEvent[] = [];
    let tools = 0;
    await new Promise<void>(resolve =>
      engine.start(
        {
          id: 'new',
          thread: id,
          text: 'Try a new phrase.',
          instructions: 'Describe the sound.',
          workspace: false,
        },
        { route: 'ollama', catalog },
        { model: 'studio', effort: '', speed: '' },
        {
          event: e => {
            events.push(e);
            if (e.kind === 'done') resolve();
          },
          call: () => {
            tools++;
          },
        },
      ),
    );
    expect(events[0]).toMatchObject({ kind: 'thread', thread: id, fresh: false });
    expect(events.at(-1)).toMatchObject({ kind: 'done', status: 'completed' });
    expect(modelCalls).toBe(1);
    expect(tools).toBe(0);
  } finally {
    if (child.exitCode === null) child.kill();
    await engine.close();
    await rm(dir, { recursive: true, force: true });
  }
});

it('starts a fresh thread when the saved conversation uses an older storage layout and preserves the old file', async () => {
  const { randomUUID } = await import('node:crypto');
  const { mkdir, writeFile, readFile } = await import('node:fs/promises');
  const dir = await mkdtemp(join(tmpdir(), 'kit-old-conversation-'));
  const old = randomUUID(),
    oldDir = join(dir, old),
    oldFile = join(oldDir, 'conversation-v0.sqlite');
  await mkdir(oldDir);
  await writeFile(oldFile, 'previous-format fixture');
  const engine = new ConversationEngine(dir, () =>
    musicProvider(() => [{ type: 'text', text: 'Ready.' }]),
  );
  try {
    const events: LlmEvent[] = [];
    await new Promise<void>(resolve =>
      engine.start(
        {
          id: 'new',
          thread: old,
          text: 'Check the bass',
          instructions: 'Describe the music.',
          workspace: false,
        },
        { route: 'ollama', catalog },
        { model: 'studio', effort: '', speed: '' },
        {
          event: e => {
            events.push(e);
            if (e.kind === 'done') resolve();
          },
          call: () => {},
        },
      ),
    );
    const first = events.find(e => e.kind === 'thread');
    expect(first?.thread).not.toBe(old);
    expect(first?.fresh).toBe('unopened');
    expect(await readFile(oldFile, 'utf8')).toBe('previous-format fixture');
  } finally {
    await engine.close();
    await rm(dir, { recursive: true, force: true });
  }
});
