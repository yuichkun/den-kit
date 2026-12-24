// Inspect the JSON after Pi's native provider adapters have rendered it. A
// fake model by itself would see the tools before that conversion.
import { it, expect, vi } from 'vite-plus/test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { JsonObject, Tool } from '@earendil-works/pi-ai';
import { validateToolCall } from '@earendil-works/pi-ai/utils/validation';
import { ConversationEngine } from '../../../bridge/pi/engine.ts';
import { developerInstructions, toolsFor } from '../../../src/ai/llm-spec.ts';

import { RuntimeHost } from '../../../bridge/pi/host.ts';
import type { Route } from '../../../bridge/pi/providers.ts';
import { editor } from './tool-editor.ts';

// A single successful tool call, rendered in each service's event format.
// The next HTTP request must carry the editor's result back to the service.
function editResponse(route: Route, model: string) {
  const name = 'kit_apply_ops';
  const args = JSON.stringify({
    ops: [{ op: 'addNode', node: { type: 'den.algorithmicReverb', id: 'room' } }],
  });
  const id = 'call_edit';
  const events = (chunks: Record<string, unknown>[]) =>
    new Response(
      chunks
        .map(
          event =>
            (route === 'anthropic' ? 'event: ' + event.type + '\n' : '') +
            'data: ' +
            JSON.stringify(event) +
            '\n\n',
        )
        .join(''),
      { headers: { 'content-type': 'text/event-stream' } },
    );
  if (route === 'ollama') {
    const chunk = (delta: object, finish_reason: string | null) => ({
      id,
      model,
      object: 'chat.completion.chunk',
      choices: [{ index: 0, delta, finish_reason }],
    });
    return events([
      chunk(
        {
          role: 'assistant',
          tool_calls: [{ index: 0, id, type: 'function', function: { name, arguments: args } }],
        },
        null,
      ),
      chunk({}, 'tool_calls'),
    ]);
  }
  if (route === 'anthropic')
    return events([
      {
        type: 'message_start',
        message: {
          id: 'msg_edit',
          type: 'message',
          role: 'assistant',
          model,
          content: [],
          usage: { input_tokens: 2, output_tokens: 0 },
        },
      },
      {
        type: 'content_block_start',
        index: 0,
        content_block: { type: 'tool_use', id, name, input: {} },
      },
      {
        type: 'content_block_delta',
        index: 0,
        delta: { type: 'input_json_delta', partial_json: args },
      },
      { type: 'content_block_stop', index: 0 },
      {
        type: 'message_delta',
        delta: { stop_reason: 'tool_use', stop_sequence: null },
        usage: { output_tokens: 3 },
      },
      { type: 'message_stop' },
    ]);
  const call = { type: 'function_call', call_id: id, id: 'fc_edit', name, arguments: args };
  const response = { id: 'resp_edit', model };
  return events([
    { type: 'response.created', response: { ...response, status: 'in_progress', output: [] } },
    { type: 'response.output_item.added', output_index: 0, item: { ...call, arguments: '' } },
    {
      type: 'response.function_call_arguments.delta',
      item_id: call.id,
      output_index: 0,
      delta: args,
    },
    { type: 'response.output_item.done', output_index: 0, item: call },
    {
      type: 'response.completed',
      response: {
        ...response,
        status: 'completed',
        output: [call],
        usage: { input_tokens: 2, output_tokens: 3, total_tokens: 5 },
      },
    },
  ]);
}

const examples: Record<string, [JsonObject, JsonObject]> = {
  kit_get_patch: [{ from: 1 }, { from: 0 }],
  kit_list_blocks: [{ category: 'fx' }, { category: { name: 'fx' } }],
  kit_describe_block: [{ type: 'den.algorithmicReverb' }, {}],
  kit_apply_ops: [
    {
      ops: [
        { op: 'addNode', node: { id: 'box1', type: 'kit.codebox' } },
        {
          op: 'addElement',
          element: { kind: 'code', part: 'reels', rect: { x: 0, y: 0, w: 160, h: 90 } },
        },
        { op: 'setNetwork', network: [{ origin: 'https://example.com', reason: 'Weather' }] },
      ],
    },
    { ops: [{ op: 'setProjectFiles', files: {} }] },
  ],
  kit_write_codebox: [
    {
      node: 'box1',
      code: '',
      inputs: [{ id: 'sync', type: 'gate' }],
      outputs: [{ id: 'tone', type: 'signal', was: 'out' }],
    },
    { node: 'box1', code: '', inputs: [], outputs: [{ id: 'tone', type: 'unknown' }] },
  ],
  kit_listen: [{ phrase: 'drums', seconds: 2 }, { seconds: 20 }],
  kit_get_plugin: [{ element: 'reel' }, { from: -1 }],
  kit_ui_reference: [{ topic: 'code' }, { topic: 'unknown' }],
  kit_view_picture: [{ id: 'cover' }, {}],
  kit_import_asset: [{ url: 'https://example.com/logo.svg', license: 'CC0' }, { name: 'logo.svg' }],
  kit_look: [{ as: 'seen', view: 'plugin' }, { view: 'unknown' }],
  kit_bash: [
    { command: 'npm run check', timeout_s: 600 },
    { command: 'npm run check', timeout_s: 601 },
  ],
  kit_read_file: [{ path: 'AGENTS.md', from_line: 1 }, {}],
  kit_write_file: [{ path: 'src/parts/reels.ts', content: '' }, { path: 'src/parts/reels.ts' }],
  kit_feedback_draft: [
    { text: 'The delay clicks when I turn Time.' },
    { text: { body: 'The delay clicks.' } },
  ],
  kit_finish: [{ summary: 'Added a screen.', names: ['reels'] }, {}],
  kit_claim_scope: [{ scope: { project: 'all' } }, { scope: { project: 'partial' } }],
};

it.each(['plan', 'openai', 'anthropic', 'ollama'] as const)(
  'delivers all 17 schemas to %s and checks valid and invalid arguments with Pi',
  async route => {
    const dir = await mkdtemp(join(tmpdir(), 'den-kit-schema-'));
    const { ws, read } = editor();
    const id =
      route === 'anthropic' ? 'claude-haiku-4-5' : route === 'ollama' ? 'local' : 'gpt-6.2-astra';
    const catalog = [{ id, name: id, contextWindow: 64000, images: true }];
    const tools: Tool[] = [];
    const host = new RuntimeHost({
      initial: {
        using: route,
        enabled: { [route]: { catalog, settings: { model: id, effort: '', speed: '' } } },
      },
      engine: () => new ConversationEngine(dir),
      secret: async () => 'fixture',
      enable: async () => null,
      save: () => {},
      usage: async () => {},
    });
    const status = host.status;
    if (status.state !== 'ok') throw Error('The host did not expose a model.');
    const ctx = { ...status.capabilities, workspace: true };
    let followup = '';
    let result: string | undefined;
    vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
      const body = await new Request(input, init).json();
      if (tools.length) {
        followup = JSON.stringify(body);
        // Simulate a provider error after the tool result has arrived.
        return Response.json({ error: { message: 'End of fixture' } }, { status: 400 });
      }
      // Responses can carry declarations in a developer item instead of
      // top-level tools. Ignore hosted search and previous tool-call output.
      const entries = (body.input ?? []).filter(
        (item: { type: string }) =>
          item.type === 'additional_tools' || item.type === 'tool_search_output',
      );
      for (const entry of [body, ...entries].flatMap(item => item.tools ?? [])) {
        const tool = route === 'ollama' ? entry.function : entry;
        if (tool.name?.startsWith('kit_'))
          tools.push({
            name: tool.name,
            description: tool.description,
            parameters: route === 'anthropic' ? tool.input_schema : tool.parameters,
          });
      }
      return editResponse(route, id);
    });
    try {
      await new Promise<void>(resolve =>
        host.startTurn(
          {
            id: 'schema',
            text: 'Make a screen.',
            workspace: true,
            instructions: developerInstructions('den.lfo', ctx),
          },
          {
            event: e => {
              if (e.kind === 'done') resolve();
            },
            call: async (key, name, args) => {
              const reply = await ws.call(name, args);
              if (reply.success) result = reply.text;
              host.toolResult('schema', key, reply);
            },
          },
        ),
      );
      expect(read().nodes.room?.type).toBe('den.algorithmicReverb');
      expect(result).toBeTruthy();
      expect(followup).toContain(JSON.stringify(result).slice(1, -1));
      expect(tools.map(t => t.name).sort()).toEqual(Object.keys(examples).sort());
      for (const spec of toolsFor(ctx)) {
        const { name } = spec;
        expect(
          tools.find(t => t.name === name),
          name,
        ).toMatchObject({
          description: spec.description,
          parameters: spec.inputSchema,
        });
        const [valid, invalid] = examples[name]!;
        const validate = (args: JsonObject) =>
          validateToolCall(tools, {
            type: 'toolCall',
            id: 'trial',
            name,
            arguments: args,
          });
        expect(validate(valid), name).toEqual(valid);
        expect(() => validate(invalid), name).toThrow(/Validation failed/);
      }
    } finally {
      await host.stop();
      vi.unstubAllGlobals();
      await rm(dir, { recursive: true, force: true });
    }
  },
);

it('omits project commands and project scope when the editor has no pod', () => {
  const ctx = { workspace: false, subAgents: 4 };
  const tools = toolsFor(ctx).map(({ name, description, inputSchema }) => ({
    name,
    description,
    parameters: inputSchema,
  }));
  expect(JSON.stringify(tools)).not.toMatch(/kit_bash|kit_write_file|kit_read_file/);
  const claim = (scope: JsonObject) =>
    validateToolCall(tools, {
      type: 'toolCall',
      id: 'child',
      name: 'kit_claim_scope',
      arguments: { scope },
    });
  expect(() => claim({ project: 'all' })).toThrow(/Validation failed/);
  expect(claim({ screen: 'all' })).toEqual({ scope: { screen: 'all' } });
});
