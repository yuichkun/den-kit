import { it, expect } from 'vite-plus/test';
import { openCodexModelTiming } from '../../../bridge/codex/model-timing.ts';
import type { ModelTiming } from '../../../bridge/ai-timing.ts';

it('joins delayed native spans and separates HTTP retries, streamed output and complete calls', async () => {
  const collector = await openCodexModelTiming();
  const marks: ModelTiming[] = [];
  collector.bind(m => marks.push(m))!('echo');
  const ns = (t: number) => String(t * 1e6);
  const attrs = (fields: Record<string, string>) =>
    Object.entries(fields).map(([key, text]) => ({ key, value: { stringValue: text } }));
  const span = (
    name: string,
    id: string,
    parent: string,
    start: number,
    end: number,
    fields = {},
  ) => ({
    name,
    traceId: 'local',
    spanId: id,
    parentSpanId: parent,
    startTimeUnixNano: ns(start),
    endTimeUnixNano: ns(end),
    attributes: attrs(fields),
  });
  const push = async (spans: unknown[]) => {
    const result = await fetch(collector.endpoint, {
      method: 'POST',
      body: JSON.stringify({ resourceSpans: [{ scopeSpans: [{ spans }] }] }),
    });
    expect(result.status).toBe(200);
  };
  try {
    await push([
      span('receiving', 'r2', 'h2', 42, 58),
      span('handle_responses', 'h2', 'recv', 42, 60, {
        from: 'output_item_done',
        tool_name: 'kit_get_patch',
      }),
      span('receiving', 'r1', 'h1', 40, 42),
      span('handle_responses', 'h1', 'recv', 40, 42, {
        from: 'output_item_added',
        'codex.request.reasoning_effort': 'medium',
      }),
      span('receiving_stream', 'recv', 'sample', 40, 61),
      {
        ...span('endpoint_session.stream_encoded_json_with', 'endpoint', 'http', 10, 40),
        events: [
          {
            timeUnixNano: ns(15),
            attributes: attrs({
              'event.name': 'codex.api_request',
              duration_ms: '5',
              'http.response.status_code': '503',
            }),
          },
          {
            timeUnixNano: ns(40),
            attributes: attrs({
              'event.name': 'codex.api_request',
              duration_ms: '12',
              'http.response.status_code': '200',
            }),
          },
        ],
      },
      span('responses.stream_request', 'http', 'client', 10, 40),
      span('model_client.stream_responses_api', 'client', 'stream', 9, 40),
      span('stream_request', 'stream', 'sample', 8, 40),
    ]);
    await push([
      span('try_run_sampling_request', 'sample', 'turn', 5, 62, {
        turn_id: 'echo',
        model: 'studio',
      }),
    ]);
  } finally {
    await collector.close();
  }
  expect(marks.filter(m => m.event === 'model.send').map(m => [m.round, m.at, m.effort])).toEqual([
    [1, 10, 'medium'],
    [2, 28, 'medium'],
  ]);
  expect(marks.filter(m => m.event === 'model.firstResponse').map(m => [m.round, m.at])).toEqual([
    [1, 15],
    [2, 40],
  ]);
  expect(marks.filter(m => m.event === 'model.firstOutput').map(m => [m.round, m.at])).toEqual([
    [2, 42],
  ]);
  expect(marks.filter(m => m.event === 'model.toolReady')).toMatchObject([
    { round: 2, at: 58, instruction: 1, tool: 'kit_get_patch' },
  ]);
});
