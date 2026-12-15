// Recorded shapes built from inert music text. Every outbound API call goes to
// an in-memory response, including catalog discovery and streamed inference.
import { it, expect, vi } from 'vite-plus/test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { listModels, offeredModels, planLimit, type Route } from '../../../bridge/pi/providers.ts';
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
            ? {
                models: [
                  {
                    slug: id,
                    visibility: 'list',
                    display_name: 'Studio',
                    supported_reasoning_levels: [{ effort: 'high' }, { effort: 'max' }],
                    service_tiers: [{ id: 'fast', name: 'Fast' }],
                    web_search_tool_type: 'text',
                  },
                ],
              }
            : {
                data: [
                  {
                    id,
                    display_name: 'Studio',
                    ...(anthropic
                      ? { capabilities: { server_tools: { web_search: { supported: true } } } }
                      : {}),
                  },
                ],
              },
        );
      const args = await req.json();
      expect(args.model).toBe(id);
      expect(args.stream).toBe(true);
      if (!anthropic) {
        expect(args.service_tier).toBe('fast');
        expect(args.tools).toContainEqual({ type: 'web_search' });
        if (route === 'plan') expect(args.reasoning.effort).toBe('max');
      } else {
        expect(args).not.toHaveProperty('service_tier');
        // A pasted URL is read through web fetch, which rides with web search.
        expect(args.tools).toEqual(
          expect.arrayContaining([
            { type: 'web_search_20250305', name: 'web_search', max_uses: 3 },
            { type: 'web_fetch_20250910', name: 'web_fetch', max_uses: 5 },
          ]),
        );
      }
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
      const response = stream([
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
      response.headers.set('x-codex-primary-used-percent', '45');
      response.headers.set('x-codex-secondary-used-percent', '78.2');
      response.headers.set('x-codex-secondary-reset-at', '1900000000');
      response.headers.set('private-fixture', key);
      return response;
    });
    const dir = await mkdtemp(join(tmpdir(), 'kit-direct-model-'));
    vi.stubGlobal('fetch', request);
    const engine = new ConversationEngine(dir);
    try {
      const catalog = await listModels(route, key, new AbortController().signal, request);
      const { speeds, efforts } = offeredModels({ route, catalog })[0]!;
      expect(speeds.map(s => s.id)).toEqual(anthropic ? [] : ['fast']);
      if (route === 'plan') expect(efforts).toEqual(['high', 'max']);
      if (route === 'openai') expect(efforts).toEqual(['low', 'medium', 'high', 'xhigh', 'max']);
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
          { model: id, effort: route === 'plan' ? 'max' : '', speed: anthropic ? '' : 'fast' },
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
      if (route === 'plan')
        expect(events.at(-1)).toMatchObject({
          rateLimit: { usedPercent: 78, resetsAt: 1900000000 },
        });
      else expect(events.at(-1)).not.toHaveProperty('rateLimit');
      expect(JSON.stringify(events)).not.toContain(key);
      const thread = events.find(e => e.kind === 'thread')!.thread;
      expect(JSON.stringify(await engine.conversation(thread))).not.toContain(key);
    } finally {
      await engine.close();
      vi.unstubAllGlobals();
      await rm(dir, { recursive: true, force: true });
    }
  },
);

it('offers search on every OpenAI API model and Fast only where OpenAI documents it', async () => {
  const catalog = await listModels('openai', 'fixture', new AbortController().signal, async () =>
    Response.json({ data: [{ id: 'gpt-6.3-astra' }, { id: 'gpt-5.5' }, { id: 'unlisted' }] }),
  );
  expect(catalog.map(m => [m.id, m.name, m.webSearch])).toEqual([
    ['gpt-6.3-astra', 'GPT-6.3 Astra', true],
    ['gpt-5.5', 'GPT-5.5', true],
  ]);
  expect(offeredModels({ route: 'openai', catalog }).map(m => m.speeds.map(s => s.id))).toEqual([
    ['fast'],
    [],
  ]);
});

it('requires plan-specific metadata before offering Fast and search', async () => {
  const catalog = await listModels('plan', 'fixture', new AbortController().signal, async () =>
    Response.json({
      models: [
        { slug: 'gpt-6.2-astra', visibility: 'list' },
        {
          slug: 'gpt-5.5',
          visibility: 'list',
          supported_reasoning_levels: [
            { effort: 'none' },
            { effort: 'xhigh' },
            { effort: 'unknown' },
          ],
        },
      ],
    }),
  );
  const models = offeredModels({ route: 'plan', catalog });
  expect(models[0].speeds).toEqual([]);
  expect(catalog[0].webSearch).toBe(false);
  expect(models[1].efforts).toEqual(['off', 'xhigh']);
  expect(
    planLimit({ 'x-ratelimit-remaining-tokens': '99', 'x-codex-primary-used-percent': 'bogus' }),
  ).toBeUndefined();
  expect(
    planLimit({ 'x-codex-secondary-used-percent': '12', 'x-codex-secondary-reset-at': 'invalid' }),
  ).toEqual({ usedPercent: 12, resetsAt: null });
});
