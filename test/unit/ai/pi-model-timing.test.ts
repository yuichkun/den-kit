import { expect, it } from 'vite-plus/test';
import { connectionModels } from '../../../bridge/pi/providers.ts';
import { observeModelRequests } from '../../../bridge/pi/model-timing.ts';
import type { ModelTiming } from '../../../bridge/ai-timing.ts';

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
