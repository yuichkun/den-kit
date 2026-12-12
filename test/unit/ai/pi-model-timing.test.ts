import { expect, it, vi } from 'vite-plus/test';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { editRefusal } from '../../../bridge/pi/music-tools.ts';
import { recordedRefusal } from '../../../bridge/edit-refusal.ts';
import { ConversationEngine } from '../../../bridge/pi/engine.ts';
import { connectionModels } from '../../../bridge/pi/providers.ts';
import { observeModelRequests } from '../../../bridge/pi/model-timing.ts';
import { AiTimingLog, type ModelTiming } from '../../../bridge/ai-timing.ts';

it('measures a Responses stream with a complete tool instruction and explicit reasoning', async () => {
  const id = 'gpt-6.2-sol';
  const { models } = connectionModels({
    route: 'openai',
    credential: 'fixture-only',
    catalog: [{ id, name: 'Studio', images: false, contextWindow: 32000 }],
  });
  const model = models.getModel('openai', id)!;
  const marks: ModelTiming[] = [];
  observeModelRequests(models, mark => marks.push(mark));
  const call = {
    type: 'function_call',
    id: 'fc_1',
    call_id: 'call_1',
    name: 'kit_get_patch',
    arguments: '{}',
  };
  const response = {
    id: 'resp_1',
    object: 'response',
    model: id,
    output: [call],
    status: 'completed',
    usage: { input_tokens: 2, output_tokens: 1, total_tokens: 3 },
  };
  const events = [
    { type: 'response.created', response: { ...response, output: [], status: 'in_progress' } },
    { type: 'response.output_item.added', output_index: 0, item: { ...call, arguments: '' } },
    {
      type: 'response.function_call_arguments.delta',
      item_id: call.id,
      output_index: 0,
      delta: '{}',
    },
    { type: 'response.output_item.done', output_index: 0, item: call },
    { type: 'response.completed', response },
  ];
  let request: { model?: string; reasoning?: { effort?: string } } = {};
  const result = models.streamSimple(
    model,
    { messages: [{ role: 'user', content: 'Describe the patch.', timestamp: 0 }] },
    {
      reasoning: 'medium',
      fetch: async (_url, init) => {
        request = JSON.parse(String(init?.body));
        const sse = events
          .map(e => 'event: ' + e.type + '\ndata: ' + JSON.stringify(e) + '\n\n')
          .join('');
        return new Response(sse, { headers: { 'content-type': 'text/event-stream' } });
      },
    },
  );
  for await (const event of result) expect(event.type).not.toBe('error');
  expect(request).toMatchObject({ model: id, reasoning: { effort: 'medium' } });
  expect(marks.map(m => m.event)).toEqual([
    'model.send',
    'model.headers',
    'model.firstResponse',
    'model.firstStreamEvent',
    'model.firstOutput',
    'model.toolReady',
  ]);
  expect(marks[0]).toMatchObject({ round: 1, model: id, effort: 'medium' });
  expect(marks.at(-1)).toMatchObject({ round: 1, instruction: 1, tool: 'kit_get_patch' });
});

it('correlates SDK, host and editor outcomes with the original streamed instructions', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'kit-outcomes-'));
  const engine = new ConversationEngine(join(directory, 'runtime'));
  const logs = join(directory, 'timings');
  const log = AiTimingLog.open(logs, 'delay-batching');
  const model = 'gpt-6.1-sol';
  const id = 'fixture-request';
  const call = (index: number, name: string, args: unknown) => ({
    type: 'function_call',
    call_id: 'fixture-call-' + index,
    id: 'fc_fixture-' + index,
    name,
    arguments: JSON.stringify(args),
  });
  const calls = [
    call(1, 'kit_describe_block', {}),
    call(2, 'kit_apply_ops', {
      ops: [
        { op: 'setBrief', brief: 'fixture-design' },
        { op: 'addNode', node: { type: 'den.delayFx', config: { maxDelaySeconds: 10 } } },
        { op: 'setName', name: 'fixture-song' },
      ],
    }),
    call(3, 'kit_get_patch', { node: 'fixture-missing' }),
    call(4, 'kit_get_patch', {}),
    call(5, 'kit_apply_ops', {
      ops: [
        {
          op: 'addElement',
          element: { kind: 'text', text: 'fixture-title', style: { opacity: 0.9 } },
        },
      ],
    }),
  ];
  let round = 0;
  vi.stubGlobal('fetch', async () => {
    const output = ++round === 1 ? calls : [];
    const response = { id: 'resp_fixture-' + round, model, status: 'completed', output };
    const events = [
      { type: 'response.created', response: { ...response, status: 'in_progress', output: [] } },
      ...output.flatMap((item, output_index) => [
        { type: 'response.output_item.added', output_index, item: { ...item, arguments: '' } },
        { type: 'response.output_item.done', output_index, item },
      ]),
      { type: 'response.completed', response },
    ];
    return new Response(events.map(e => 'data: ' + JSON.stringify(e) + '\n\n').join(''), {
      headers: { 'content-type': 'text/event-stream' },
    });
  });
  try {
    log.renderer({ id, event: 'submit', ms: 0, originMs: Date.now(), view: 'patch' });
    const dispatched: string[] = [];
    const status = await new Promise<string>(resolve => {
      engine.start(
        { id, text: 'fixture-prompt', instructions: 'Describe the sound.', workspace: false },
        {
          route: 'plan',
          credential: 'fixture-only',
          catalog: [{ id: model, name: 'Studio', images: false, contextWindow: 32000 }],
        },
        { model, effort: 'medium', speed: '' },
        {
          modelTiming: log.modelObserver(id),
          event: e => {
            if (e.kind === 'done') resolve(e.status);
          },
          call: (key, tool, args) => {
            dispatched.push(tool);
            const found = !(args as { node?: string }).node;
            engine.result(id, key, { success: found, text: 'fixture-editor-result' });
          },
        },
      );
    });
    log.renderer({ id, event: 'summary', ms: 100 });
    await log.close();
    expect(status).toBe('completed');
    expect(dispatched).toEqual(['kit_get_patch', 'kit_get_patch']);
    expect(round).toBe(2);
    const content = await readFile(join(logs, (await readdir(logs))[0]), 'utf8');
    expect(content).not.toContain('fixture-');
    expect(content).not.toContain('maxDelaySeconds');
    expect(content).not.toContain('den.delayFx');
    const rows = content
      .trim()
      .split('\n')
      .map(line => JSON.parse(line));
    expect(rows[0].schema).toBe(4);
    expect(rows.at(-1)).toMatchObject({ event: 'summary', hostRejected: 2, toolFailures: 0 });
    const outcomes = rows.filter(row => row.event === 'model.toolOutcome');
    expect(outcomes.sort((a, b) => a.instruction - b.instruction)).toMatchObject([
      { round: 1, instruction: 1, tool: 'kit_describe_block', outcome: 'invalid_arguments' },
      {
        round: 1,
        instruction: 2,
        tool: 'kit_apply_ops',
        outcome: 'host_rejected',
        refusal: { index: 2, count: 3, rule: 'addNode.node.config.delay_length.invalid_value' },
      },
      { round: 1, instruction: 3, tool: 'kit_get_patch', outcome: 'editor_rejected' },
      { round: 1, instruction: 4, tool: 'kit_get_patch', outcome: 'editor_success' },
      {
        round: 1,
        instruction: 5,
        tool: 'kit_apply_ops',
        outcome: 'host_rejected',
        refusal: {
          index: 1,
          count: 1,
          rule: 'addElement.element.extra_field',
          extraField: 'style',
        },
      },
    ]);
  } finally {
    await engine.close();
    await log.close();
    vi.unstubAllGlobals();
    await rm(directory, { recursive: true, force: true });
  }
});

it('keeps the first unsupported field anonymous unless it is a known property', () => {
  const forInput = { node: 'echo', port: 'mix' };
  const valid = { op: 'addControl', for: forInput, label: 'Mix' };
  expect(editRefusal({ ops: [valid] })).toBeUndefined();
  const refusal = editRefusal({
    ops: [
      valid,
      { op: 'addControl', for: { node: 'echo', port: 'feedback' }, 'custom-colour': 'amber' },
      { op: 'setLook', look: { theme: 'dark' } },
    ],
  });
  expect(refusal).toEqual({
    index: 2,
    count: 3,
    rule: 'addControl.extra_field',
    extraField: 'other',
  });
  expect(recordedRefusal({ ...refusal!, extraField: 'custom-colour' })).toEqual(refusal);
  expect(editRefusal({ ops: [{ op: 'setLook', look: { theme: 'dark' } }] })).toEqual({
    index: 1,
    count: 1,
    rule: 'setLook.look.extra_field',
    extraField: 'theme',
  });
});
