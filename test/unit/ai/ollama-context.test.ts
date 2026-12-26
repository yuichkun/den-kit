// Exercise the host, Pi's model lookup, compaction and the outgoing HTTP requests together.
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vite-plus/test';
import { ConversationEngine } from '../../../bridge/pi/engine.ts';
import { RuntimeHost } from '../../../bridge/pi/host.ts';
import { listModels } from '../../../bridge/pi/providers.ts';
import { developerInstructions } from '../../../src/ai/llm-spec.ts';
import type { LlmEvent } from '../../../src/host/ai.ts';

const model = 'studio:latest';
const instructions = developerInstructions('den.lfo', { workspace: true, subAgents: 4 });
const settings = { model, effort: '', speed: '' };
const other = { name: 'other:latest', context_length: 131072 };
let dir: string;
let host: RuntimeHost;
let windowSize: number | null;
let version: string;
const loads: unknown[] = [];
const requests: { input: { content: string }[]; tools?: unknown[]; truncation?: string }[] = [];

function reply(text: string) {
  const item = {
    type: 'message',
    id: 'msg_test',
    role: 'assistant',
    content: [{ type: 'output_text', text, annotations: [] }],
  };
  const events = [
    { type: 'response.output_item.added', output_index: 0, item: { ...item, content: [] } },
    { type: 'response.output_item.done', output_index: 0, item },
    {
      type: 'response.completed',
      response: {
        status: 'completed',
        output: [item],
        usage: { input_tokens: 26000, output_tokens: 3, total_tokens: 26003 },
      },
    },
  ];
  return new Response(events.map(event => 'data: ' + JSON.stringify(event) + '\n\n').join(''), {
    headers: { 'content-type': 'text/event-stream' },
  });
}

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'den-kit-ollama-'));
  version = '0.40.16';
  windowSize = 4096;
  loads.length = requests.length = 0;
  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    const req = new Request(input, init);
    const url = new URL(req.url);
    if (url.origin !== 'http://127.0.0.1:11434') throw Error('Unexpected host.');
    switch (url.pathname) {
      case '/api/tags':
        return Response.json({ models: [other, { name: model }] });
      case '/api/show':
        return Response.json({
          capabilities: ['tools'],
          model_info: { 'general.architecture': 'studio', 'studio.context_length': 131072 },
        });
      case '/api/version':
        return Response.json({ version });
      case '/api/chat':
        loads.push(await req.json());
        return Response.json({ done: true, done_reason: 'load' });
      case '/api/ps':
        return Response.json({ models: [other, { model, context_length: windowSize }] });
      case '/v1/responses': {
        const body = await req.json();
        requests.push(body);
        if (windowSize === 4096 && body.truncation === 'disabled')
          return Response.json(
            {
              error: {
                message:
                  'request (23000 tokens) exceeds the available context size (4096 tokens), try increasing it',
                type: 'invalid_request_error',
              },
            },
            { status: 400 },
          );
        return reply(body.tools ? 'The bass is ready.' : 'Keep the bass low.');
      }
      default:
        throw Error('Unexpected path.');
    }
  });
  const catalog = await listModels('ollama', undefined, new AbortController().signal);
  host = new RuntimeHost({
    initial: { using: 'ollama', enabled: { ollama: { catalog, settings } } },
    engine: () => new ConversationEngine(dir),
    enable: async () => null,
    secret: async () => undefined,
    save: () => {},
    usage: async () => {},
  });
});
afterEach(async () => {
  await host.stop();
  vi.unstubAllGlobals();
  await rm(dir, { recursive: true, force: true });
});

async function ask(text: string, thread?: string, id = randomUUID()) {
  const events: LlmEvent[] = [];
  await new Promise<void>(resolve =>
    host.startTurn(
      { id, instructions, workspace: true, text, thread },
      {
        event: e => {
          events.push(e);
          if (e.kind === 'done') resolve();
        },
        call: () => {},
      },
    ),
  );
  return events;
}

it('refuses a partial first prompt and picks up a larger window without reconnecting', async () => {
  const first = await ask('Warm the bass.');
  expect(loads).toEqual([{ model, stream: false }]);
  expect(requests).toHaveLength(1);
  expect(requests[0].input[0].content).toContain(instructions);
  expect(requests[0].tools).toHaveLength(18);
  expect(first.at(-1)).toMatchObject({
    status: 'failed',
    error: {
      code: 'context',
      message: expect.stringContaining('instructions and tools'),
      fix: expect.stringContaining('Context length in Ollama settings'),
    },
  });
  windowSize = 65536;
  const second = await ask('Warm the bass.', first.find(e => e.kind === 'thread')!.thread);
  expect(second).toContainEqual(expect.objectContaining({ kind: 'usage', window: windowSize }));
  expect(second.at(-1)).toMatchObject({ status: 'completed' });
  expect(loads).toHaveLength(2);
});

it('summarizes against the running window and disables truncation for summaries too', async () => {
  windowSize = 32768;
  const first = await ask('Keep it low.');
  // The previous 26k tokens cross the blocking threshold. The new message alone
  // fills the 8k Pi keeps, so the earlier request can be summarized.
  const second = await ask(
    'A low note. '.repeat(3000),
    first.find(e => e.kind === 'thread')!.thread,
  );
  expect(second.at(-1)).toMatchObject({ status: 'completed' });
  expect(requests.map(r => r.truncation)).toEqual(['disabled', 'disabled', 'disabled']);
  expect(JSON.stringify(requests[1].input)).toContain('context summarization');
  expect(JSON.stringify(requests[2].input)).toContain('Keep the bass low.');
});

it('never assumes another running model’s window or the catalog maximum', async () => {
  windowSize = null;
  expect((await ask('Play.')).at(-1)).toMatchObject({
    status: 'failed',
    error: { fix: expect.stringContaining('Restart Ollama') },
  });
  expect(requests).toHaveLength(0);
});

it('uses a runner under another name only while its digest matches the selected model', async () => {
  windowSize = 65536;
  const server = fetch;
  let digest = 'same-model';
  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    const req = new Request(input, init);
    if (req.url.endsWith('/api/ps'))
      return Response.json({
        models: [other, { name: 'copy', digest: 'same-model', context_length: windowSize }],
      });
    if (req.url.endsWith('/api/tags')) return Response.json({ models: [{ name: model, digest }] });
    return server(input, init);
  });
  expect(await ask('Play.')).toContainEqual(
    expect.objectContaining({ kind: 'usage', window: windowSize }),
  );
  digest = 'replacement';
  expect((await ask('Play.')).at(-1)).toMatchObject({
    status: 'failed',
    error: { code: 'connection' },
  });
  expect(requests).toHaveLength(1);
});

it('asks for an update before sending a request to a server that ignores truncation', async () => {
  version = '0.40.15';
  expect((await ask('Play.')).at(-1)).toMatchObject({
    status: 'failed',
    error: { fix: expect.stringContaining('Update Ollama') },
  });
  expect(loads).toHaveLength(0);
  expect(requests).toHaveLength(0);
});

it('stops while Ollama is loading and never sends the prompt', async () => {
  const id = randomUUID();
  let started!: (signal: AbortSignal) => void;
  const loading = new Promise<AbortSignal>(resolve => {
    started = resolve;
  });
  const server = fetch;
  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    const req = new Request(input, init);
    if (!req.url.endsWith('/api/chat')) return server(input, init);
    started(req.signal);
    return new Promise<Response>((_, reject) => {
      req.signal.addEventListener('abort', () => reject(req.signal.reason));
    });
  });
  const result = ask('Play.', undefined, id);
  const signal = await loading;
  host.stopTurn(id);
  expect((await result).at(-1)).toMatchObject({ status: 'interrupted' });
  expect(signal.aborted).toBe(true);
  expect(requests).toHaveLength(0);
});
