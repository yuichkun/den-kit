// Drive the real plan account, Pi and Responses transport with a simulated clock and service.
import { afterEach, beforeEach, expect, it, vi } from 'vite-plus/test';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ConversationEngine } from '../../../bridge/pi/engine.ts';
import { RuntimeHost } from '../../../bridge/pi/host.ts';
import { PlanAccounts, type PlanRegistrations } from '../../../desktop/plan-auth.ts';
import type { LlmEvent } from '../../../src/host/ai.ts';

const model = 'gpt-6.3-astra';
const way = {
  owner: 'fixture-owner',
  accountLabel: 'Account 1',
  settings: { model, effort: '', speed: '' },
  catalog: [{ id: model, name: model, contextWindow: 32000, images: true }],
};
const minute = 60000;
const initial = 'first-inference-token';
const fresh = 'renewed-inference-token';

function response(item: object) {
  const events = [
    { type: 'response.created', response: { id: 'resp' } },
    { type: 'response.output_item.added', output_index: 0, item },
    { type: 'response.output_item.done', output_index: 0, item },
    { type: 'response.completed', response: { id: 'resp', status: 'completed', output: [item] } },
  ];
  return new Response(events.map(event => 'data: ' + JSON.stringify(event) + '\n\n').join(''), {
    headers: { 'content-type': 'text/event-stream' },
  });
}

let directory: string;
let host: RuntimeHost;
beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'kit-access-'));
  vi.useFakeTimers({ toFake: ['Date'] });
});
afterEach(async () => {
  await host.stop();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  await rm(directory, { recursive: true, force: true });
});

function session(minutes: number) {
  const tokens = {
    access: initial,
    refresh: 'private-refresh',
    expires: Date.now() + minutes * minute,
    idToken: 'private-identity',
  };
  let saved: PlanRegistrations = {
    host: 'host',
    active: null,
    profiles: [
      { label: way.accountLabel, owner: way.owner, client: 'client', subject: 'subject', tokens },
    ],
  };
  const exchange = vi.fn<typeof fetch>(async () =>
    Response.json({
      token_type: 'Bearer',
      access_token: fresh,
      refresh_token: 'next-refresh',
      expires_in: 3600,
    }),
  );
  const browser = vi.fn(async () => {});
  const accounts = new PlanAccounts({
    read: async () => structuredClone(saved),
    save: async state => {
      saved = structuredClone(state);
    },
    choose: async () => null,
    welcome: async () => {},
    browser,
    request: exchange,
  });
  host = new RuntimeHost({
    engine: () => new ConversationEngine(directory),
    initial: { using: 'plan', enabled: { plan: way } },
    secret: (_id, choice, rejected) => accounts.access(choice, rejected),
    enable: async () => null,
    usage: async () => {},
    save: () => {},
  });
  const sent: string[] = [];
  const afterTool = vi.fn(() =>
    response({
      type: 'message',
      id: 'answer',
      role: 'assistant',
      status: 'completed',
      content: [{ type: 'output_text', text: 'A bass.', annotations: [] }],
    }),
  );
  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init: RequestInit) => {
    const request = new Request(input, init);
    expect(request.url).toBe('https://api.openai.com/v1/responses');
    sent.push(request.headers.get('authorization')!.slice(7));
    if ((await request.json()).input.at(-1).type === 'function_call_output') return afterTool();
    return response({
      type: 'function_call',
      id: 'read',
      call_id: 'patch',
      name: 'kit_get_patch',
      arguments: '{}',
      status: 'completed',
    });
  });
  return { sent, exchange, browser, afterTool, accounts };
}

function ask() {
  const id = crypto.randomUUID();
  let thread = '';
  const events: LlmEvent[] = [];
  return new Promise<{
    thread: string;
    events: LlmEvent[];
    done: Extract<LlmEvent, { kind: 'done' }>;
  }>(resolve => {
    host.startTurn(
      { id, instructions: 'Read the patch.', text: 'What plays here?', workspace: false },
      {
        event: (event, agent) => {
          events.push(event);
          if (event.kind === 'thread') thread = event.thread;
          if (event.kind === 'done' && !agent) resolve({ thread, events, done: event });
        },
        call: key => {
          vi.setSystemTime(Date.now() + 5 * minute);
          host.toolResult(id, key, { success: true, text: 'Bass' });
        },
      },
    );
  });
}

it.each([
  { minutes: 40, keys: [initial, initial], exchanges: 0 },
  { minutes: 0.5, keys: [fresh, fresh], exchanges: 1 },
  { minutes: 4, keys: [initial, fresh], exchanges: 1 },
])(
  'keeps working with $minutes minutes left before a long tool call',
  async ({ minutes, keys, exchanges }) => {
    const { sent, exchange, browser } = session(minutes);
    expect((await ask()).done.status).toBe('completed');
    expect(host.status.state).toBe('ok');
    expect(sent).toEqual(keys);
    expect((await ask()).done.status).toBe('completed');
    expect(sent.slice(2)).toEqual([keys[1], keys[1]]);
    expect(exchange).toHaveBeenCalledTimes(exchanges);
    expect(browser).not.toHaveBeenCalled();
  },
);

it.each([0, 4])('asks for sign-in when refresh is refused with %i minutes left', async minutes => {
  const { exchange, sent } = session(minutes);
  exchange.mockResolvedValueOnce(Response.json({ error: 'invalid_grant' }, { status: 400 }));
  expect((await ask()).done).toMatchObject({ status: 'failed', error: { code: 'auth' } });
  expect(host.status).toMatchObject({
    state: 'setup',
    fix: expect.stringContaining('Choose account'),
  });
  expect(sent).toEqual(minutes ? [initial] : []);
});

it.each([false, true])(
  'lets Pi retry a 401 once without repeating the tool (rejected again: %s)',
  async twice => {
    const { sent, exchange, afterTool } = session(40);
    const unauthorized = () =>
      Response.json({ error: { message: 'Unauthorized' } }, { status: 401 });
    afterTool.mockImplementationOnce(unauthorized);
    if (twice) afterTool.mockImplementationOnce(unauthorized);
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
    const request = ask();
    await vi.waitFor(
      async () => {
        if (exchange.mock.calls.length) await vi.advanceTimersByTimeAsync(3000);
        expect(afterTool).toHaveBeenCalledTimes(2);
      },
      { interval: 10, timeout: 3000 },
    );
    const { done, events } = await request;
    expect(done.status).toBe(twice ? 'failed' : 'completed');
    expect(events.some(e => e.kind === 'retrying')).toBe(true);
    expect(sent).toEqual([initial, initial, fresh]);
    expect(exchange).toHaveBeenCalledOnce();
    expect(host.status.state).toBe('ok');
  },
);

it('keeps the connection usable after a temporary refresh failure', async () => {
  const { exchange, sent } = session(4);
  exchange.mockResolvedValueOnce(new Response(null, { status: 503 }));
  expect((await ask()).done).toMatchObject({ status: 'failed', error: { code: 'connection' } });
  expect(host.status.state).toBe('ok');
  expect((await ask()).done.status).toBe('completed');
  expect(sent).toEqual([initial, fresh, fresh]);
});

it('does not lock the plan on a provider message alone', async () => {
  const { afterTool, exchange } = session(40);
  afterTool.mockReturnValueOnce(
    Response.json({ error: { message: 'token expired' } }, { status: 403 }),
  );
  expect((await ask()).done.status).toBe('failed');
  expect(host.status.state).toBe('ok');
  expect((await ask()).done.status).toBe('completed');
  expect(exchange).not.toHaveBeenCalled();
});

it('exchanges a rejected token only once across concurrent calls', async () => {
  const { accounts, exchange } = session(40);
  expect(await Promise.all([accounts.access(way, initial), accounts.access(way, initial)])).toEqual(
    [fresh, fresh],
  );
  expect(exchange).toHaveBeenCalledOnce();
});

it('keeps both tokens out of errors and the conversation database', async () => {
  const { afterTool } = session(4);
  afterTool.mockReturnValueOnce(
    Response.json({ error: { message: initial + ' ' + fresh } }, { status: 403 }),
  );
  const { thread, events, done } = await ask();
  expect(done).toMatchObject({ status: 'failed', error: { code: 'permission' } });
  const db = await readFile(join(directory, thread, 'conversation-v1.sqlite'));
  for (const token of [initial, fresh]) {
    expect(db.includes(token)).toBe(false);
    expect(JSON.stringify(events)).not.toContain(token);
  }
});
