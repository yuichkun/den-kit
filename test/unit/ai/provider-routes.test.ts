// Recorded shapes built from inert music text. Every outbound API call goes to
// an in-memory response, including catalog discovery and streamed inference.
import { it, expect, vi } from 'vite-plus/test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { listModels, offeredModels, type Route } from '../../../bridge/pi/providers.ts';
import { ConversationEngine } from '../../../bridge/pi/engine.ts';
import type { LlmEvent } from '../../../src/host/ai.ts';

function stream(events: Array<Record<string, unknown>>, named = false) {
  return new Response(
    events
      .map(e => (named ? 'event: ' + e.type + '\n' : '') + 'data: ' + JSON.stringify(e) + '\n\n')
      .join(''),
    { headers: { 'content-type': 'text/event-stream' } },
  );
}
const reply = 'Use a slow attack.';
it.each(['openai', 'anthropic', 'plan'] as Route[])(
  'uses the public catalog and native model transport for %s',
  async route => {
    const key = 'fixture-' + route,
      anthropic = route === 'anthropic',
      id = anthropic ? 'claude-haiku-4-5' : 'gpt-6.2-astra';
    const origin = anthropic ? 'https://api.anthropic.com' : 'https://api.openai.com';
    const requests: string[] = [];
    const request = vi.fn<typeof fetch>(async (input, init) => {
      const req = new Request(input, init);
      const url = new URL(req.url);
      requests.push(url.pathname);
      expect(url.origin).toBe(origin);
      expect(req.headers.get(anthropic ? 'x-api-key' : 'authorization')).toBe(
        anthropic ? key : 'Bearer ' + key,
      );
      if (url.pathname === '/v1/models')
        return Response.json(
          route === 'plan'
            ? { models: [{ slug: id, visibility: 'list', display_name: 'Studio' }] }
            : { data: [{ id, display_name: 'Studio' }] },
        );
      const args = await req.json();
      expect(args.model).toBe(id);
      expect(args.stream).toBe(true);
      if (route === 'openai') {
        expect(args.service_tier).toBe('fast');
        expect(args.tools).toContainEqual({ type: 'web_search' });
      } else expect(args).not.toHaveProperty('service_tier');
      if (anthropic) {
        expect(url.pathname).toBe('/v1/messages');
        return stream(
          [
            {
              type: 'message_start',
              message: {
                id: 'msg_fixture',
                role: 'assistant',
                model: id,
                type: 'message',
                content: [],
                usage: { input_tokens: 2, output_tokens: 0 },
              },
            },
            { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
            { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: reply } },
            { type: 'content_block_stop', index: 0 },
            {
              type: 'message_delta',
              delta: { stop_reason: 'end_turn', stop_sequence: null },
              usage: { output_tokens: 3 },
            },
            { type: 'message_stop' },
          ],
          true,
        );
      }
      expect(url.pathname).toBe('/v1/responses');
      expect(args.store).toBe(false);
      const item = {
        type: 'message',
        id: 'msg_fixture',
        status: 'completed',
        role: 'assistant',
        content: [{ type: 'output_text', text: reply, annotations: [] }],
      };
      return stream([
        {
          type: 'response.created',
          response: { id: 'resp_fixture', model: id, status: 'in_progress', output: [] },
        },
        {
          type: 'response.output_item.added',
          output_index: 0,
          item: { ...item, status: 'in_progress', content: [] },
        },
        {
          type: 'response.content_part.added',
          output_index: 0,
          content_index: 0,
          part: { type: 'output_text', text: '', annotations: [] },
        },
        { type: 'response.output_text.delta', output_index: 0, content_index: 0, delta: reply },
        { type: 'response.output_item.done', output_index: 0, item },
        {
          type: 'response.completed',
          response: {
            id: 'resp_fixture',
            model: id,
            status: 'completed',
            output: [item],
            usage: { input_tokens: 2, output_tokens: 3, total_tokens: 5 },
          },
        },
      ]);
    });
    const dir = await mkdtemp(join(tmpdir(), 'kit-direct-model-'));
    vi.stubGlobal('fetch', request);
    const engine = new ConversationEngine(dir);
    try {
      const catalog = await listModels(route, key, new AbortController().signal, request);
      const speeds = offeredModels({ route, catalog })[0]!.speeds;
      expect(speeds.map(s => s.id)).toEqual(route === 'openai' ? ['fast'] : []);
      const events: LlmEvent[] = [];
      await new Promise<void>(resolve =>
        engine.start(
          {
            id: 'music',
            text: 'Describe the envelope',
            workspace: false,
            instructions: 'Describe this sound.',
          },
          { route, catalog, credential: key },
          { model: id, effort: '', speed: route === 'openai' ? 'fast' : '' },
          {
            event: e => {
              events.push(e);
              if (e.kind === 'done') resolve();
            },
            call: () => {},
          },
        ),
      );
      expect(requests).toEqual(['/v1/models', anthropic ? '/v1/messages' : '/v1/responses']);
      expect(events).toContainEqual({ kind: 'message', text: reply });
      expect(events.at(-1)).toMatchObject({ kind: 'done', status: 'completed' });
      const thread = events.find(e => e.kind === 'thread')!.thread;
      expect(JSON.stringify(await engine.conversation(thread))).not.toContain(key);
    } finally {
      await engine.close();
      vi.unstubAllGlobals();
      await rm(dir, { recursive: true, force: true });
    }
  },
);
