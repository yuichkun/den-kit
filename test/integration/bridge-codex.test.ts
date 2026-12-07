// The LLM path end to end below the browser: a WebSocket tab ↔ the bridge ↔
// CodexClient ↔ the fake app-server process, which calls den-kit's tools through
// the bridge's MCP server. Tool calls are answered here with canned results; the
// browser's real tools are covered in llm-workspace and e2e.
import { rmSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vite-plus/test';
import { createBridge, type Bridge } from '../../bridge/server.ts';
import {
  MAX_LLM_TEXT,
  PROTOCOL_VERSION,
  WS_PATH,
  type LlmEvent,
  type ServerMessage,
  type ToolOutput,
} from '../../bridge/protocol.ts';
import { connect, type TestSocket } from '../helpers/ws-client.ts';
import { fakeCodex, type FakeCodex } from '../helpers/fake-codex.ts';
import type { CodexClientOptions } from '../../bridge/codex/client.ts';

const ORIGIN = 'http://127.0.0.1:5180';
const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()!();
});

async function setup(
  options: {
    signedIn?: boolean;
    env?: Record<string, string>;
    client?: Partial<CodexClientOptions>;
    graceMs?: number;
    start?: boolean;
    settingsControl?: { note?: string };
  } = {},
) {
  const fake = fakeCodex(options);
  // Where the bridge's MCP server is, as Codex is told (tests call it directly too).
  let mcp: { url: string; token: string } | null = null;
  const useMcp = fake.client.useMcp.bind(fake.client);
  fake.client.useMcp = m => {
    mcp = m;
    useMcp(m);
  };
  const bridge = await createBridge({
    origins: [ORIGIN],
    codex: fake.client,
    llmGraceMs: options.graceMs ?? 30000,
    settingsControl: options.settingsControl,
  });
  cleanups.push(async () => {
    await bridge.close();
    await fake.cleanup();
  });
  if (options.start !== false) await fake.client.start();
  return { fake, bridge, mcp: () => mcp! };
}
/** A request to the bridge's MCP server, as Codex makes one. */
const mcpPost = (
  at: { url: string; token: string },
  body: Record<string, unknown>,
  headers: Record<string, string> = {},
) =>
  fetch(at.url, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
      authorization: `Bearer ${at.token}`,
      ...headers,
    },
    body: JSON.stringify({ jsonrpc: '2.0', ...body }),
  });
async function tab(bridge: Bridge, name = 'tab-a'): Promise<TestSocket> {
  const s = await connect(`ws://127.0.0.1:${bridge.port}${WS_PATH}`, ORIGIN);
  s.send({ t: 'hello', protocol: PROTOCOL_VERSION, token: bridge.token, tab: name });
  expect((await s.nextOf('welcome')).t).toBe('welcome');
  return s;
}
const until = async (fn: () => boolean, ms = 5000) => {
  const end = Date.now() + ms;
  while (!fn()) {
    if (Date.now() > end) throw new Error('condition not met');
    await new Promise(r => setTimeout(r, 10));
  }
};

type Answer = (call: { tool: string; args: unknown; callId: string }) => ToolOutput | null;
const canned: Answer = call =>
  (
    {
      kit_get_patch: { success: true, text: '{"nodes":[{"id":"cut1"},{"id":"filter1"}]}' },
      kit_apply_ops: { success: true, text: 'Applied 7 edits. Compiled OK in 0.4 s.' },
      kit_listen: {
        success: true,
        text: 'Peak −6 dB.',
        imageDataUrl: 'data:image/png;base64,iVBORw0KGgo=',
      },
      kit_finish: { success: true, text: 'OK.' },
      kit_write_codebox: { success: true, text: 'Code saved. Compiled OK in 0.2 s.' },
      kit_claim_scope: { success: true, text: 'Your scope: the sound.' },
      kit_look: { success: true, text: 'Nothing serious.' },
    } as Record<string, ToolOutput>
  )[call.tool] ?? { success: false, text: 'unknown' };

/** Collect one request's events until `done` (or `steered`), answering its tool calls. */
async function collect(
  s: TestSocket,
  id: string,
  answer: Answer = canned,
  options: { timeoutMs?: number; until?: (e: LlmEvent) => boolean } = {},
) {
  const events: LlmEvent[] = [];
  const calls: Array<{ tool: string; args: unknown; callId: string; agent?: string }> = [];
  /** Events about a sub-agent, with its id. */
  const agents: Array<{ agent: string; event: LlmEvent }> = [];
  const end = Date.now() + (options.timeoutMs ?? 10000);
  for (;;) {
    const m = (await s.next(Math.max(1, end - Date.now()))) as ServerMessage;
    if (process.env.DEBUG_COLLECT) console.log(id, JSON.stringify(m).slice(0, 160));
    if (m.t === 'tool.call' && m.id === id) {
      calls.push({
        tool: m.tool,
        args: m.args,
        callId: m.callId,
        ...(m.agent ? { agent: m.agent } : {}),
      });
      const out = answer({ tool: m.tool, args: m.args, callId: m.callId });
      if (out) s.send({ t: 'tool.result', id, callId: m.callId, output: out });
      continue;
    }
    if (m.t !== 'llm.event' || m.id !== id) continue;
    if (m.agent) agents.push({ agent: m.agent, event: m.event });
    else events.push(m.event);
    if (m.event.kind === 'done' || m.event.kind === 'steered' || options.until?.(m.event))
      return { events, calls, agents };
  }
}
const start = (s: TestSocket, id: string, text: string, thread?: string) =>
  s.send({ t: 'llm.start', id, text, thread, instructions: 'You edit a synth patch.' });
const doneOf = (events: LlmEvent[]) =>
  events.find((e): e is Extract<LlmEvent, { kind: 'done' }> => e.kind === 'done');
const noViolations = (fake: FakeCodex) => expect(fake.violations()).toEqual([]);

describe('bounded model connection states', () => {
  it('keeps the connection deadline even when an idle check finds a pending tool', async () => {
    const { bridge, fake } = await setup({
      client: { timeouts: { idleMs: 60, retryMs: 150, toolMs: 1000 } },
    });
    const s = await tab(bridge);
    start(s, 'pending', 'connection failure during tool');
    expect(doneOf((await collect(s, 'pending', () => null)).events)).toMatchObject({
      status: 'failed',
      error: { code: 'connection-timeout' },
    });
    expect(fake.client.busy).toBe(false);
    noViolations(fake);
  });

  it('allows a slow tool to finish without treating it as model silence', async () => {
    const { bridge, fake } = await setup({ client: { timeouts: { idleMs: 60, toolMs: 1000 } } });
    const s = await tab(bridge);
    start(s, 'tool', 'explain this');
    const call = await s.nextOf('tool.call');
    await new Promise(r => setTimeout(r, 180));
    expect(fake.client.busy).toBe(true);
    s.send({
      t: 'tool.result',
      id: 'tool',
      callId: call.callId,
      output: { success: true, text: '{}' },
    });
    expect(doneOf((await collect(s, 'tool')).events)?.status).toBe('completed');
    noViolations(fake);
  });

  it('ends repeated connection failures, releases busy state, and accepts a fresh request', async () => {
    const { bridge, fake } = await setup({ client: { timeouts: { retryMs: 150, idleMs: 1000 } } });
    const s = await tab(bridge);
    start(s, 'failed', 'persistent connection failure');
    const { events } = await collect(s, 'failed');
    expect(events.filter(e => e.kind === 'retrying').length).toBeGreaterThan(1);
    expect(doneOf(events)).toMatchObject({
      status: 'failed',
      error: { code: 'connection-timeout' },
    });
    expect(fake.client.busy).toBe(false);
    // Both go out before the failure is reported; the failure can reach the tab before they reach Codex.
    await until(() => fake.sent('thread/unsubscribe').length > 0);
    expect(fake.sent('turn/interrupt')).toHaveLength(1);
    expect(fake.sent('thread/unsubscribe')).toHaveLength(1);
    start(s, 'next', 'explain this');
    expect(doneOf((await collect(s, 'next')).events)?.status).toBe('completed');
    expect(fake.sent('thread/start')).toHaveLength(2);
    noViolations(fake);
  });

  it('clears the retry deadline when model output resumes', async () => {
    const { bridge, fake } = await setup({ client: { timeouts: { retryMs: 150, idleMs: 1000 } } });
    const s = await tab(bridge);
    start(s, 'recovered', 'retry then progress');
    const { events } = await collect(s, 'recovered');
    expect(events.some(e => e.kind === 'retrying')).toBe(true);
    expect(doneOf(events)?.status).toBe('completed');
    expect(fake.sent('turn/interrupt')).toHaveLength(0);
    noViolations(fake);
  });

  it('ends an unresponsive model without waiting for a completion notification', async () => {
    const { bridge, fake } = await setup({ client: { timeouts: { idleMs: 150 } } });
    const s = await tab(bridge);
    start(s, 'silent', 'silent model');
    expect(doneOf((await collect(s, 'silent')).events)).toMatchObject({
      status: 'failed',
      error: { code: 'response-timeout' },
    });
    expect(fake.client.busy).toBe(false);
    noViolations(fake);
  });

  it('stops a reconnecting request without a later timeout changing its result', async () => {
    const { bridge, fake } = await setup({ client: { timeouts: { retryMs: 150 } } });
    const s = await tab(bridge);
    start(s, 'stop', 'persistent connection failure');
    await collect(s, 'stop', canned, { until: e => e.kind === 'retrying' });
    s.send({ t: 'llm.stop', id: 'stop' });
    expect(doneOf((await collect(s, 'stop')).events)?.status).toBe('interrupted');
    await new Promise(r => setTimeout(r, 200));
    expect(fake.client.busy).toBe(false);
    expect(fake.sent('turn/interrupt')).toHaveLength(1);
    noViolations(fake);
  });
});

describe('Codex start-up and status', () => {
  it('signed in: ok, with the default model, image support, plan and the busiest usage window', async () => {
    const { bridge, fake } = await setup();
    const s = await tab(bridge);
    s.send({ t: 'status.get', id: 's1' });
    const { status } = await s.nextOf('status');
    expect(status.codex).toMatchObject({
      state: 'ok',
      model: 'GPT-6.1-Sol',
      images: true,
      plan: 'plus',
    });
    await until(() => bridge.status().codex.rateLimit?.usedPercent === 12);
    const init = fake.sent('initialize')[0]!.params as Record<string, unknown>;
    expect(init).toMatchObject({
      clientInfo: { name: 'den-kit' },
      capabilities: { experimentalApi: true, requestAttestation: false },
    });
    noViolations(fake);
  });

  it('not signed in: `login` with the command to run; a request says so; the login is picked up by itself', async () => {
    const { bridge, fake } = await setup({ signedIn: false });
    expect(fake.client.status).toMatchObject({ state: 'login' });
    expect(fake.client.status.fix).toContain('vp run codex:login');
    const s = await tab(bridge);
    start(s, 'r1', 'wobble the cutoff');
    const done = doneOf((await collect(s, 'r1')).events)!;
    expect(done).toMatchObject({ status: 'failed', error: { code: 'login' } });
    fake.signIn();
    await until(() => fake.client.status.state === 'ok');
    noViolations(fake);
  });

  it('a request refused as unauthorized reads the account again, asking Codex to refresh the login; still signed in: `ok`, and a new login restarts Codex', async () => {
    const { bridge, fake } = await setup();
    const s = await tab(bridge);
    start(s, 'r1', 'unauthorized please');
    expect(doneOf((await collect(s, 'r1')).events)).toMatchObject({
      error: { code: 'unauthorized', fix: expect.stringMatching(/codex:login/) },
    });
    const refreshed = () =>
      fake
        .sent('account/read')
        .filter(m => (m.params as { refreshToken?: boolean }).refreshToken === true);
    await until(() => refreshed().length === 1);
    expect(fake.client.status.state).toBe('ok');
    expect(fake.client.chatGPTSignedIn).toBe(true);
    // `vp run codex:login` saves a new login in the same CODEX_HOME.
    fake.signIn();
    await until(() => fake.client.stats.boots === 2 && fake.client.ready);
    start(s, 'r2', 'wobble the cutoff');
    expect(doneOf((await collect(s, 'r2')).events)!.status).toBe('completed');
    noViolations(fake);
  });

  it('a new login waits for the running requests before restarting Codex; a request that succeeds ends the watch', async () => {
    const { bridge, fake } = await setup();
    const s = await tab(bridge);
    start(s, 'slow', 'silent model');
    await collect(s, 'slow', canned, { until: e => e.kind === 'started' });
    start(s, 'r1', 'unauthorized please');
    await collect(s, 'r1');
    await until(() => fake.sent('account/read').length === 2);
    fake.signIn();
    await new Promise(r => setTimeout(r, 300)); // several auth.json checks (every 50 ms here)
    expect(fake.client.stats.boots).toBe(1);
    s.send({ t: 'llm.stop', id: 'slow' });
    expect(doneOf((await collect(s, 'slow')).events)!.status).toBe('interrupted');
    await until(() => fake.client.stats.boots === 2 && fake.client.ready);

    start(s, 'r2', 'unauthorized please');
    await collect(s, 'r2');
    start(s, 'r3', 'wobble the cutoff');
    expect(doneOf((await collect(s, 'r3')).events)!.status).toBe('completed');
    fake.signIn();
    await new Promise(r => setTimeout(r, 300));
    expect(fake.client.stats.boots).toBe(2);
    noViolations(fake);
  });

  it.each([
    ['signed out', {}],
    ['no answer', { FAKE_CODEX_REFRESH: 'error' }],
  ])(
    'a request refused as unauthorized, then %s on the account read: `login`, requests say to sign in, and the next login is picked up',
    async (_, env: Record<string, string>) => {
      const { bridge, fake } = await setup({ env });
      const s = await tab(bridge);
      // Codex dropped the expired login (signed out), or cannot refresh it (no answer).
      if (!env.FAKE_CODEX_REFRESH) rmSync(join(fake.home, 'auth.json'));
      start(s, 'r1', 'unauthorized please');
      expect(doneOf((await collect(s, 'r1')).events)!.error?.code).toBe('unauthorized');
      await until(() => fake.client.status.state === 'login');
      expect(fake.client.chatGPTSignedIn).toBe(false);
      expect(fake.client.status.fix).toContain('vp run codex:login');
      start(s, 'r2', 'wobble the cutoff');
      expect(doneOf((await collect(s, 'r2')).events)).toMatchObject({
        status: 'failed',
        error: { code: 'login', fix: expect.stringContaining('vp run codex:login') },
      });
      fake.signIn();
      await until(() => fake.client.stats.boots === 2 && fake.client.ready);
      expect(fake.client.chatGPTSignedIn).toBe(true);
      noViolations(fake);
    },
  );

  it('a process that dies at start is restarted, then reported with a fix', async () => {
    const { fake } = await setup({ env: { FAKE_CODEX_FAULT: 'crash-on-start' } });
    await until(() => fake.client.status.state === 'error', 8000);
    expect(fake.client.status.detail).toMatch(/stopped unexpectedly/);
    expect(fake.client.status.fix).toMatch(/doctor/);
    expect(fake.client.stats.boots).toBe(4); // first start + 3 restarts
  });

  it('an app-server that never answers initialize is stopped and restarted', async () => {
    const { fake } = await setup({
      env: { FAKE_CODEX_FAULT: 'hang-initialize' },
      client: { timeouts: { initializeMs: 200 } },
    });
    await until(() => fake.client.status.state === 'error', 8000);
    expect(fake.client.status.detail).toMatch(/initialize got no reply/);
  });

  it('junk on stdout before the replies is ignored', async () => {
    const { fake } = await setup({ env: { FAKE_CODEX_FAULT: 'garbage', FAKE_CODEX_SPLIT: '1' } });
    expect(fake.client.status.state).toBe('ok');
    expect(fake.client.stats.malformed).toBeGreaterThan(0);
  });
});

describe('a turn', () => {
  it('starts an isolated thread, relays tool calls and results, streams the reply and ends once', async () => {
    const { bridge, fake, mcp: setupMcp } = await setup();
    const s = await tab(bridge);
    start(s, 'r1', 'wobble the cutoff');
    const { events, calls } = await collect(s, 'r1');
    expect(calls.map(c => c.tool)).toEqual([
      'kit_get_patch',
      'kit_apply_ops',
      'kit_listen',
      'kit_finish',
    ]);
    expect(events[0]).toMatchObject({ kind: 'thread', fresh: false });
    expect(events.map(e => e.kind)).toContain('started');
    expect(events.map(e => e.kind)).toContain('activity'); // thinking
    expect(
      events
        .filter(e => e.kind === 'delta')
        .map(e => (e as { text: string }).text)
        .join(''),
    ).toBe('Done.');
    expect(events.filter(e => e.kind === 'done')).toHaveLength(1);
    expect(doneOf(events)!.status).toBe('completed');

    const thread = fake.sent('thread/start')[0]!.params as Record<string, unknown>;
    expect(thread).toMatchObject({
      ephemeral: false,
      environments: [],
      sandbox: 'read-only',
      approvalPolicy: 'never',
      developerInstructions: 'You edit a synth patch.',
      config: {
        web_search: 'live',
        agents: { max_concurrent_threads_per_session: 4 },
        mcp_servers: {
          'den-kit': {
            url: setupMcp().url,
            bearer_token_env_var: 'DEN_KIT_MCP_TOKEN',
            required: true,
            default_tools_approval_mode: 'approve',
          },
        },
      },
    });
    expect(thread).not.toHaveProperty('dynamicTools');
    expect((thread.config as { features: Record<string, boolean> }).features).toMatchObject({
      multi_agent: true,
      apps: false,
      shell_tool: false,
      plugins: false,
      computer_use: false,
      browser_use: false,
      memories: false,
      view_image: false,
    });
    // den-kit's tools come from its MCP server, to which Codex connected with the token.
    expect(fake.mcpSessions()[0]!.tools).toEqual([
      'kit_get_patch',
      'kit_list_blocks',
      'kit_describe_block',
      'kit_apply_ops',
      'kit_write_codebox',
      'kit_listen',
      'kit_get_plugin',
      'kit_ui_reference',
      'kit_view_picture',
      'kit_import_asset',
      'kit_look',
      'kit_bash',
      'kit_read_file',
      'kit_write_file',
      'kit_finish',
      'kit_claim_scope',
    ]);
    expect(String(thread.cwd)).toContain('work');
    // The spectrogram went back as an image because the model accepts images.
    expect(fake.mcpCalls().find(c => c.tool === 'kit_listen')!.types).toEqual(['text', 'image']);
    noViolations(fake);
  });

  it('a follow-up goes on with the same conversation, from any tab; one not open here is opened again', async () => {
    const { bridge, fake } = await setup();
    const a = await tab(bridge, 'tab-a');
    start(a, 'r1', 'how does this work?');
    const first = await collect(a, 'r1');
    const thread = (first.events[0] as { thread: string }).thread;
    start(a, 'r2', 'and now wobble it', thread);
    const second = await collect(a, 'r2');
    expect(second.events.some(e => e.kind === 'thread')).toBe(false);
    expect(fake.sent('thread/start')).toHaveLength(1);
    // The window closes its conversation (as when the app quits); another window goes on with it.
    a.send({ t: 'llm.forget', thread });
    await until(() => fake.sent('thread/unsubscribe').length > 0);
    const b = await tab(bridge, 'tab-b');
    start(b, 'r3', 'explain', thread);
    const third = await collect(b, 'r3');
    expect(third.events[0]).toEqual({ kind: 'thread', thread, fresh: false });
    expect(doneOf(third.events)!.status).toBe('completed');
    expect(fake.sent('thread/start')).toHaveLength(1);
    expect(fake.sent('thread/resume')[0]!.params).toMatchObject({
      threadId: thread,
      sandbox: 'read-only',
      approvalPolicy: 'never',
      developerInstructions: 'You edit a synth patch.',
      config: { web_search: 'live', mcp_servers: { 'den-kit': { required: true } } },
    });
    // A conversation the runtime does not have: a new one starts, and says so.
    start(b, 'r4', 'explain', 'no-such-conversation');
    const fourth = await collect(b, 'r4');
    expect(fourth.events[0]).toMatchObject({ kind: 'thread', fresh: true });
    expect((fourth.events[0] as { thread: string }).thread).not.toBe(thread);
    expect(doneOf(fourth.events)!.status).toBe('completed');
    noViolations(fake);
  });

  it("a saved conversation reads back as what the person and the AI said, without den-kit's notes", async () => {
    const { bridge, fake } = await setup();
    const s = await tab(bridge);
    s.send({
      t: 'llm.start',
      id: 'c1',
      text: 'explain the filter',
      context: '[den-kit] The person is looking at the patch.',
      instructions: 'x',
    });
    const { events } = await collect(s, 'c1');
    const thread = (events[0] as { thread: string }).thread;
    const input = (fake.sent('turn/start')[0]!.params as { input: Array<{ text?: string }> }).input;
    expect(input.map(i => i.text)).toEqual([
      '[den-kit] The person is looking at the patch.',
      'explain the filter',
    ]);
    s.send({ t: 'llm.conversation', id: 'q1', thread });
    expect(await s.nextOf('conversation')).toEqual({
      t: 'conversation',
      id: 'q1',
      lines: [
        { who: 'person', text: 'explain the filter' },
        {
          who: 'ai',
          text: 'An oscillator goes through a filter whose cutoff follows an envelope, then an amp envelope.',
        },
      ],
    });
    s.send({ t: 'llm.conversation', id: 'q2', thread: 'no-such-conversation' });
    expect(await s.nextOf('conversation')).toEqual({ t: 'conversation', id: 'q2', lines: null });
    noViolations(fake);
  });

  it('steering adds text to the running turn', async () => {
    const { bridge, fake } = await setup();
    const s = await tab(bridge);
    start(s, 'r1', 'slow please');
    await collect(s, 'r1', canned, { until: e => e.kind === 'activity' });
    s.send({ t: 'llm.steer', id: 'r2', target: 'r1', text: 'make it darker' });
    const steered = await collect(s, 'r2');
    expect(steered.events).toEqual([{ kind: 'steered', target: 'r1' }]);
    const { calls, events } = await collect(s, 'r1');
    expect(calls.find(c => c.tool === 'kit_apply_ops')!.args).toEqual({
      ops: [{ op: 'setValue', node: 'cut1', port: 'hz', value: 150 }],
    });
    expect(doneOf(events)!.status).toBe('completed');
    expect(fake.sent('turn/steer')[0]!.params).toMatchObject({
      expectedTurnId: expect.any(String),
      input: [{ type: 'text', text: 'make it darker', text_elements: [] }],
    });
    // Steering a finished request fails, so the browser sends it as a new request.
    s.send({ t: 'llm.steer', id: 'r3', target: 'r1', text: 'more' });
    expect(doneOf((await collect(s, 'r3')).events)).toMatchObject({
      status: 'failed',
      error: { code: 'not-steerable' },
    });
    noViolations(fake);
  });

  it('stop interrupts the turn; a tool call racing the interrupt is refused, not run', async () => {
    const { bridge, fake } = await setup();
    const s = await tab(bridge);
    start(s, 'r1', 'stop me');
    await collect(s, 'r1', canned, { until: e => e.kind === 'started' });
    await new Promise(r => setTimeout(r, 100));
    s.send({ t: 'llm.stop', id: 'r1' });
    const { events, calls } = await collect(s, 'r1');
    expect(doneOf(events)!.status).toBe('interrupted');
    expect(calls.map(c => c.tool)).not.toContain('kit_apply_ops');
    expect(fake.sent('turn/interrupt')).toHaveLength(1);
    noViolations(fake);
  });

  it('usage limit and sign-in failures say what to do', async () => {
    const { bridge } = await setup();
    const s = await tab(bridge);
    start(s, 'r1', 'usage limit please');
    expect(doneOf((await collect(s, 'r1')).events)).toMatchObject({
      status: 'failed',
      error: { code: 'usageLimitExceeded', fix: expect.stringMatching(/limit to reset/) },
    });
    start(s, 'r2', 'unauthorized please');
    expect(doneOf((await collect(s, 'r2')).events)).toMatchObject({
      status: 'failed',
      error: { code: 'unauthorized', fix: expect.stringMatching(/codex:login/) },
    });
  });

  it('an error Codex will retry is progress, not failure', async () => {
    const { bridge } = await setup();
    const s = await tab(bridge);
    start(s, 'r1', 'flaky network');
    const { events } = await collect(s, 'r1');
    expect(events.some(e => e.kind === 'retrying')).toBe(true);
    expect(doneOf(events)!.status).toBe('completed');
  });

  it('every request for powers den-kit never grants is declined; unknown requests get an error', async () => {
    const { bridge, fake } = await setup();
    const s = await tab(bridge);
    start(s, 'r1', 'run a shell command');
    const { events } = await collect(s, 'r1');
    const said = JSON.parse((events.find(e => e.kind === 'message') as { text: string }).text);
    expect(said).toEqual({
      command: 'decline',
      file: 'decline',
      perms: 'turn',
      mcp: 'decline',
      legacy: { denied: { rejection: expect.any(String) } },
      time: 'number',
      unknown: 'error',
    });
    expect(
      events
        .filter(e => e.kind === 'activity' && e.what === 'blocked')
        .map(e => (e as { detail: string }).detail),
    ).toEqual([
      'a shell command',
      'a file change',
      'extra permissions',
      'an MCP request',
      'a shell command',
    ]);
    expect(fake.client.stats.declined).toBe(5);
    noViolations(fake);
  });

  it('Codex questions reach the tab; a blocking one waits for the answer, an optional one resolves itself', async () => {
    const { bridge, fake } = await setup();
    const s = await tab(bridge);
    start(s, 'r1', 'ask me with codex');
    const { events } = await collect(s, 'r1', canned, { until: e => e.kind === 'question' });
    const q = events.at(-1) as Extract<LlmEvent, { kind: 'question' }>;
    expect(q).toMatchObject({
      blocking: true,
      items: [{ id: 'size', question: 'How big?', options: ['Small', 'Large'] }],
    });
    s.send({ t: 'llm.answer', id: 'r1', question: q.question, answers: { size: ['Large'] } });
    const rest = await collect(s, 'r1');
    expect(rest.events.find(e => e.kind === 'message')).toMatchObject({ text: 'You chose Large.' });
    start(s, 'r2', 'optional question');
    const auto = await collect(s, 'r2');
    expect(auto.events.map(e => e.kind)).toContain('question.resolved');
    expect(auto.events.find(e => e.kind === 'message')).toMatchObject({ text: 'auto: {}' });
    noViolations(fake);
  });

  it('a tool den-kit does not have, or a call from a conversation den-kit does not know, is refused without reaching the tab', async () => {
    const { bridge, mcp } = await setup();
    const s = await tab(bridge);
    start(s, 'r1', 'slow please');
    const first = await collect(s, 'r1', canned, { until: e => e.kind === 'activity' });
    const thread = (first.events.find(e => e.kind === 'thread') as { thread: string }).thread;
    const call = async (name: string, threadId: string) =>
      (await (
        await mcpPost(mcp(), {
          id: 1,
          method: 'tools/call',
          params: { name, arguments: {}, _meta: { threadId } },
        })
      ).json()) as { result: { isError: boolean; content: Array<{ text: string }> } };
    expect((await call('kit_rm_rf', thread)).result).toMatchObject({
      isError: true,
      content: [{ text: expect.stringMatching(/^Unknown tool "kit_rm_rf"/) }],
    });
    expect((await call('kit_listen', 'someone-else')).result).toMatchObject({
      isError: true,
      content: [{ text: 'This request is over; the tool was not run.' }],
    });
    s.send({ t: 'llm.stop', id: 'r1' });
    const rest = await collect(s, 'r1');
    // The request's own calls reached the tab; neither of these did.
    expect([...first.calls, ...rest.calls].map(c => c.tool)).toEqual(['kit_get_patch']);
  });

  it("den-kit's MCP server answers only Codex: the token, no browser, POST", async () => {
    const { mcp } = await setup();
    const list = { id: 1, method: 'tools/list' };
    expect((await mcpPost({ ...mcp(), token: 'wrong' }, list)).status).toBe(401);
    expect((await mcpPost(mcp(), list, { origin: 'http://127.0.0.1:5180' })).status).toBe(403);
    expect(
      (await fetch(mcp().url, { headers: { authorization: `Bearer ${mcp().token}` } })).status,
    ).toBe(405);
    const ok = await mcpPost(mcp(), list);
    expect(ok.status).toBe(200);
    expect(
      ((await ok.json()) as { result: { tools: unknown[] } }).result.tools.length,
    ).toBeGreaterThan(10);
  });

  it('a tab that never answers a tool call: the call fails after the deadline and the turn stops', async () => {
    const { bridge, fake } = await setup({ client: { timeouts: { toolMs: 300 } } });
    const s = await tab(bridge);
    start(s, 'r1', 'hang forever');
    const { events } = await collect(s, 'r1', () => null);
    expect(doneOf(events)).toMatchObject({
      status: 'interrupted',
      error: { message: expect.stringMatching(/did not answer a tool call/) },
    });
    await until(() => fake.mcpCalls().some(c => c.text.includes('did not answer in time')));
    noViolations(fake);
  });

  it('usage updates reach the status', async () => {
    const { bridge } = await setup();
    const s = await tab(bridge);
    start(s, 'r1', 'rate limits');
    await collect(s, 'r1');
    await until(() => bridge.status().codex.rateLimit?.usedPercent === 87);
  });

  it('junk lines in the middle of a turn are skipped', async () => {
    const { bridge, fake } = await setup();
    const s = await tab(bridge);
    start(s, 'r1', 'garbage');
    const { events } = await collect(s, 'r1');
    expect(doneOf(events)!.status).toBe('completed');
    expect(fake.client.stats.malformed).toBeGreaterThanOrEqual(2);
  });

  it('a crash mid-turn fails the request with a clear message; Codex restarts and the next request works', async () => {
    const { bridge, fake } = await setup();
    const s = await tab(bridge);
    start(s, 'r1', 'crash now');
    const { events } = await collect(s, 'r1');
    expect(doneOf(events)).toMatchObject({
      status: 'failed',
      error: { code: 'crashed', message: expect.stringMatching(/restarts by itself/) },
    });
    await until(() => fake.client.status.state === 'ok');
    start(s, 'r2', 'explain this');
    expect(doneOf((await collect(s, 'r2')).events)!.status).toBe('completed');
  });

  it('four turns at once is the limit (requests from several windows)', async () => {
    const { bridge } = await setup();
    const s = await tab(bridge);
    for (const id of ['a', 'b', 'c', 'd']) start(s, id, 'slow please');
    start(s, 'e', 'slow please');
    expect(doneOf((await collect(s, 'e')).events)).toMatchObject({
      status: 'failed',
      error: { code: 'busy' },
    });
    for (const id of ['a', 'b', 'c', 'd']) s.send({ t: 'llm.stop', id });
  });
});

describe('pictures, token counts, effort and speed', () => {
  it('pictures come with a request and with an addition to it', async () => {
    const { bridge, fake } = await setup();
    const s = await tab(bridge);
    const png = 'data:image/png;base64,iVBORw0KGgo=';
    s.send({
      t: 'llm.start',
      id: 'k1',
      text: 'look at my sketch',
      instructions: 'x',
      images: [png, png],
    });
    const first = await collect(s, 'k1', canned, { until: e => e.kind === 'message' });
    expect(first.events.find(e => e.kind === 'message')).toMatchObject({ text: 'pictures: 2' });
    s.send({ t: 'llm.steer', id: 'k2', target: 'k1', text: 'and this one', images: [png] });
    const rest = await collect(s, 'k1');
    expect(rest.events.filter(e => e.kind === 'message').at(-1)).toMatchObject({
      text: 'after "and this one": pictures 3',
    });
    const input = (fake.sent('turn/start')[0]!.params as { input: Array<{ type: string }> }).input;
    expect(input.map(i => i.type)).toEqual(['text', 'image', 'image']);
    expect(
      (fake.sent('turn/steer')[0]!.params as { input: Array<{ type: string }> }).input.map(
        i => i.type,
      ),
    ).toEqual(['text', 'image']);
    noViolations(fake);
  });
  it("pictures that are not data:image URLs or too many of them, and den-kit's notes over the limit, are refused: the request fails at once", async () => {
    const { bridge, fake } = await setup();
    const s = await tab(bridge);
    const refused = async (id: string, reason: RegExp) =>
      expect(await s.nextOf('llm.event')).toEqual({
        t: 'llm.event',
        id,
        event: {
          kind: 'done',
          status: 'failed',
          error: { message: expect.stringMatching(reason), code: 'refused' },
          ms: 0,
        },
      });
    s.send({
      t: 'llm.start',
      id: 'b1',
      text: 'x',
      instructions: 'x',
      images: ['https://example.com/a.png'],
    });
    await refused('b1', /images/);
    s.send({
      t: 'llm.start',
      id: 'b2',
      text: 'x',
      instructions: 'x',
      images: Array(5).fill('data:image/png;base64,AA'),
    });
    await refused('b2', /images/);
    s.send({
      t: 'llm.start',
      id: 'b3',
      text: 'x',
      instructions: 'x',
      context: 'n'.repeat(MAX_LLM_TEXT + 1),
    });
    await refused('b3', /context must be up to 40000 characters/);
    s.send({
      t: 'llm.steer',
      id: 'b4',
      target: 'b0',
      text: 'x',
      context: 'n'.repeat(MAX_LLM_TEXT + 1),
    });
    await refused('b4', /llm.steer context/);
    // A message that names no request is still answered with an error.
    s.send({ t: 'llm.stop' });
    expect(await s.nextOf('error')).toMatchObject({ message: 'bad llm.stop' });
    expect(fake.sent('turn/start')).toHaveLength(0);
  });
  it('token counts of a conversation reach the tab', async () => {
    const { bridge } = await setup();
    const s = await tab(bridge);
    start(s, 't1', 'count my tokens');
    const { events } = await collect(s, 't1');
    const usage = events.filter(
      (e): e is Extract<LlmEvent, { kind: 'usage' }> => e.kind === 'usage',
    );
    expect(usage[0]).toMatchObject({
      total: { input: 1200, output: 300, cached: 900, reasoning: 120, total: 1500 },
      last: { input: 1200 },
      window: 272000,
    });
    expect(usage.at(-1)).toMatchObject({
      total: { input: 1600, output: 400, cached: 1250 },
      last: { input: 400, output: 100 },
    });
  });
  it('effort "ultra" is not sent (it would start Codex\'s sub-agents, which den-kit keeps off)', async () => {
    const { bridge, fake } = await setup({ client: { effort: 'ultra' } });
    const s = await tab(bridge);
    start(s, 'e1', 'explain');
    await collect(s, 'e1');
    expect(fake.sent('turn/start')[0]!.params).not.toHaveProperty('effort');
  });
  it('asks for the chosen speed when the model offers it, and for the standard speed otherwise', async () => {
    const speedOf = async (
      client: Partial<CodexClientOptions>,
      settings?: { model: string; effort: string; speed: string },
    ) => {
      const { bridge, fake } = await setup({ client });
      if (settings) await fake.client.configure(settings);
      const s = await tab(bridge);
      start(s, 'v1', 'explain');
      await collect(s, 'v1');
      noViolations(fake);
      return (fake.sent('turn/start')[0]!.params as { serviceTier?: unknown }).serviceTier;
    };
    // The default model offers Fast ("priority"); GPT-6-Luna offers only the standard speed.
    expect(await speedOf({ speed: 'priority' })).toBe('priority');
    expect(await speedOf({}, { model: '', effort: '', speed: 'priority' })).toBe('priority');
    // The standard speed is asked for by name, not left to the model's own default.
    expect(await speedOf({})).toBe('default');
    const log: string[] = [];
    expect(
      await speedOf({ model: 'gpt-6-luna', speed: 'priority', log: line => log.push(line) }),
    ).toBe('default');
    expect(log).toContainEqual(
      expect.stringMatching(/KIT_CODEX_SPEED=priority is not offered for GPT-6-Luna/),
    );
  });
  it('names the model, effort and speed the next request uses', async () => {
    const choiceOf = async (
      client: Partial<CodexClientOptions>,
      settings?: { model: string; effort: string; speed: string },
    ) => {
      const { fake } = await setup({ client });
      if (settings) await fake.client.configure(settings);
      return fake.client.choice;
    };
    // Nothing chosen: the default model with its own effort, at the standard speed.
    expect(await choiceOf({})).toEqual({
      model: 'GPT-6.1-Sol',
      effort: "low (the model's default)",
      speed: 'Standard',
    });
    expect(await choiceOf({ effort: 'medium', speed: 'priority' })).toEqual({
      model: 'GPT-6.1-Sol',
      effort: 'medium',
      speed: 'Fast',
    });
    // As requests ask: a saved choice, "ultra" left out, and a speed the model lacks as Standard.
    expect(await choiceOf({}, { model: 'gpt-6-luna', effort: 'ultra', speed: 'priority' })).toEqual(
      { model: 'GPT-6-Luna', effort: "low (the model's default)", speed: 'Standard' },
    );
  });
});

describe('AI settings through the bridge', () => {
  const settingsOf = async (s: TestSocket, id: string) => {
    for (;;) {
      const m = (await s.next(10000)) as ServerMessage;
      if ((m.t === 'settings' && m.id === id) || (m.t === 'error' && m.ref === id)) return m;
    }
  };
  it('the page reads the settings and Codex models, and a saved choice reaches the next request', async () => {
    const { bridge, fake } = await setup({
      client: { effort: 'low' },
      settingsControl: { note: 'Until the bridge stops.' },
    });
    const s = await tab(bridge);
    s.send({ t: 'settings.get', id: 'g1' });
    const first = await settingsOf(s, 'g1');
    expect(first).toMatchObject({
      t: 'settings',
      info: {
        settings: { model: '', effort: 'low', speed: '' },
        codex: { state: 'ok' },
        aiBusy: false,
        note: 'Until the bridge stops.',
      },
    });
    expect((first as Extract<ServerMessage, { t: 'settings' }>).info!.models).toEqual([
      expect.objectContaining({
        id: 'gpt-6.1-sol',
        name: 'GPT-6.1-Sol',
        isDefault: true,
        efforts: ['low', 'medium'],
        speeds: [{ id: 'priority', name: 'Fast', description: '2x speed, increased usage' }],
      }),
      expect.objectContaining({ id: 'gpt-6-luna', efforts: ['low'], speeds: [] }),
    ]);
    const choice = { model: 'gpt-6.1-sol', effort: 'medium', speed: 'priority' };
    s.send({ t: 'settings.save', id: 's1', settings: choice });
    expect(await settingsOf(s, 's1')).toMatchObject({ t: 'settings', info: { settings: choice } });
    expect(fake.client.settings).toEqual(choice);
    await until(() => fake.client.ready);
    start(s, 'v1', 'explain');
    await collect(s, 'v1');
    expect(fake.sent('thread/start').at(-1)!.params).toMatchObject({ model: 'gpt-6.1-sol' });
    expect(fake.sent('turn/start').at(-1)!.params).toMatchObject({
      effort: 'medium',
      serviceTier: 'priority',
    });
    noViolations(fake);
  });
  it('refuses what the model does not offer, a change during a request, and pages of a bridge that does not allow it', async () => {
    const { bridge } = await setup({ settingsControl: {} });
    const s = await tab(bridge);
    s.send({ t: 'settings.save', id: 's0', settings: { model: 'x'.repeat(121), effort: '' } });
    expect(await s.nextOf('error')).toMatchObject({ message: 'bad settings.save' });
    s.send({
      t: 'settings.save',
      id: 's1',
      settings: { model: 'gpt-6-luna', effort: '', speed: 'priority' },
    });
    expect(await settingsOf(s, 's1')).toMatchObject({
      t: 'error',
      message: 'This model does not offer that speed.',
    });
    s.send({ t: 'settings.save', id: 's2', settings: { model: 'other', effort: '', speed: '' } });
    expect(await settingsOf(s, 's2')).toMatchObject({ t: 'error', message: /Select a model/ });
    // A slow request waits for an addition: it is still running when the change arrives.
    start(s, 'w1', 'slow please');
    await collect(s, 'w1', canned, { until: e => e.kind === 'started' });
    s.send({ t: 'settings.save', id: 's3', settings: { model: '', effort: '', speed: '' } });
    expect(await settingsOf(s, 's3')).toMatchObject({
      t: 'error',
      message: /Finish the current AI request/,
    });
    const closed = await setup();
    const other = await tab(closed.bridge, 'tab-b');
    other.send({ t: 'settings.get', id: 'g1' });
    expect(await settingsOf(other, 'g1')).toMatchObject({
      t: 'error',
      message: /does not let the page change AI settings/,
    });
  });
  it('with the AI off, there is nothing to choose and nothing to save', async () => {
    const bridge = await createBridge({ origins: [ORIGIN], settingsControl: {} });
    cleanups.push(() => bridge.close());
    const s = await tab(bridge);
    s.send({ t: 'settings.get', id: 'g1' });
    expect(await settingsOf(s, 'g1')).toEqual({ t: 'settings', id: 'g1', info: null });
    s.send({ t: 'settings.save', id: 's1', settings: { model: '', effort: '', speed: '' } });
    expect(await settingsOf(s, 's1')).toMatchObject({ t: 'error', message: /AI is off/ });
  });
});

describe("the runtime's sub-agents", () => {
  const isAgent = (e: LlmEvent, state: 'started' | 'ended') =>
    e.kind === 'agent' && e.state === state;
  it("a sub-agent's tool calls carry its id; the tab hears when each starts and ends, and what it says", async () => {
    const { bridge, fake } = await setup();
    const s = await tab(bridge);
    start(s, 'team', 'make an acid team');
    const { events, calls, agents } = await collect(s, 'team');
    expect(doneOf(events)!.status).toBe('completed');
    const started = agents.filter(a => isAgent(a.event, 'started'));
    expect(started.map(a => (a.event as { name: string }).name).sort()).toEqual([
      'screen',
      'sound',
    ]);
    const ids = started.map(a => a.agent).sort();
    // A sub-agent's calls carry its own id (its conversation's); the request's own AI's carry none.
    expect(
      calls
        .filter(c => c.tool === 'kit_claim_scope')
        .map(c => c.agent)
        .sort(),
    ).toEqual(ids);
    expect(calls.filter(c => c.tool === 'kit_finish').map(c => c.agent)).toEqual([undefined]);
    expect(
      agents
        .filter(a => isAgent(a.event, 'ended'))
        .map(a => (a.event as { status: string }).status),
    ).toEqual(['completed', 'completed']);
    expect(
      agents.some(
        a => a.event.kind === 'message' && a.event.text === 'Neon screen.' && ids.includes(a.agent),
      ),
    ).toBe(true);
    // Each sub-agent opened its own MCP session with den-kit's server.
    expect(fake.mcpSessions().map(m => m.thread)).toEqual(expect.arrayContaining(ids));
    noViolations(fake);
  });

  it('Esc stops the request and each of its sub-agents: interrupting one conversation does not stop the others', async () => {
    const { bridge, fake } = await setup();
    const s = await tab(bridge);
    start(s, 'slow', 'a team that waits');
    let seen = 0;
    await collect(s, 'slow', canned, { until: e => isAgent(e, 'started') && ++seen === 2 });
    s.send({ t: 'llm.stop', id: 'slow' });
    const { events } = await collect(s, 'slow');
    expect(doneOf(events)!.status).toBe('interrupted');
    await until(() => fake.sent('turn/interrupt').length === 3);
    expect(
      new Set(fake.sent('turn/interrupt').map(m => (m.params as { threadId: string }).threadId))
        .size,
    ).toBe(3);
    noViolations(fake);
  });
});

describe('tabs coming and going', () => {
  it('a reconnecting tab gets what it missed and the tool call again', async () => {
    const { bridge, fake } = await setup();
    const s1 = await tab(bridge, 'tab-r');
    start(s1, 'r1', 'wobble the cutoff');
    const first = await collect(s1, 'r1', () => null, {
      until: () => false,
      timeoutMs: 1500,
    }).catch(() => null);
    void first;
    s1.ws.close();
    await new Promise(r => setTimeout(r, 100));
    const s2 = await tab(bridge, 'tab-r');
    const { calls, events } = await collect(s2, 'r1');
    expect(calls[0]!.tool).toBe('kit_get_patch'); // re-sent after the reconnect
    expect(doneOf(events)!.status).toBe('completed');
    noViolations(fake);
  });

  it('a request that ends while its tab is briefly away is still listed in the welcome, and its end comes next', async () => {
    const { bridge, fake } = await setup();
    const s1 = await tab(bridge, 'tab-r');
    start(s1, 'r1', 'take a moment please');
    const call = await s1.nextOf('tool.call');
    s1.send({ t: 'tool.result', id: 'r1', callId: call.callId, output: canned(call)! });
    s1.ws.close();
    await until(() => !fake.client.running('tab-r\u0000r1'));
    const s2 = await connect(`ws://127.0.0.1:${bridge.port}${WS_PATH}`, ORIGIN);
    s2.send({ t: 'hello', protocol: PROTOCOL_VERSION, token: bridge.token, tab: 'tab-r' });
    expect((await s2.nextOf('welcome')).running).toEqual(['r1']);
    const { events } = await collect(s2, 'r1');
    expect(events.find(e => e.kind === 'message')).toMatchObject({ text: 'Done after a moment.' });
    expect(doneOf(events)!.status).toBe('completed');
    noViolations(fake);
  });

  it('a new request in a conversation whose earlier request no page follows stops that request, then runs', async () => {
    const { bridge, fake } = await setup();
    // The earlier request is this tab's own: the page stopped it while it could not reach the bridge.
    const a1 = await tab(bridge, 'tab-a');
    start(a1, 'r1', 'slow please');
    const first = await collect(a1, 'r1', canned, { until: e => e.kind === 'activity' });
    const thread = (first.events.find(e => e.kind === 'thread') as { thread: string }).thread;
    a1.ws.close();
    const a2 = await tab(bridge, 'tab-a');
    start(a2, 'r2', 'explain the patch', thread);
    expect(doneOf((await collect(a2, 'r1')).events)!.status).toBe('interrupted');
    expect(doneOf((await collect(a2, 'r2')).events)!.status).toBe('completed');
    expect(fake.sent('turn/interrupt')).toHaveLength(1);

    // The earlier request is a tab's that went away: the page before a reload.
    start(a2, 'r3', 'slow please', thread);
    await collect(a2, 'r3', canned, { until: e => e.kind === 'activity' });
    a2.ws.close();
    const b = await tab(bridge, 'tab-b');
    start(b, 'r4', 'explain the patch', thread);
    expect(doneOf((await collect(b, 'r4')).events)!.status).toBe('completed');
    expect(fake.sent('turn/interrupt')).toHaveLength(2);
    noViolations(fake);
  });

  it('Esc on a request that waits for the earlier one in its conversation ends it without starting it', async () => {
    const { bridge, fake } = await setup();
    const a = await tab(bridge, 'tab-a');
    start(a, 'r1', 'slow please');
    const first = await collect(a, 'r1', canned, { until: e => e.kind === 'activity' });
    const thread = (first.events.find(e => e.kind === 'thread') as { thread: string }).thread;
    a.ws.close();
    const b = await tab(bridge, 'tab-b');
    start(b, 'r2', 'explain the patch', thread);
    b.send({ t: 'llm.stop', id: 'r2' });
    expect(doneOf((await collect(b, 'r2')).events)!.status).toBe('interrupted');
    await until(() => !fake.client.running('tab-a\u0000r1'));
    await new Promise(r => setTimeout(r, 100));
    expect(fake.sent('turn/start')).toHaveLength(1);
  });

  it('a request still followed by another open tab is not stopped: the new one in its conversation is refused', async () => {
    const { bridge, fake } = await setup();
    const a = await tab(bridge, 'tab-a');
    start(a, 'r1', 'slow please');
    const first = await collect(a, 'r1', canned, { until: e => e.kind === 'activity' });
    const thread = (first.events.find(e => e.kind === 'thread') as { thread: string }).thread;
    const b = await tab(bridge, 'tab-b');
    start(b, 'r2', 'explain the patch', thread);
    expect(doneOf((await collect(b, 'r2')).events)).toMatchObject({
      status: 'failed',
      error: { code: 'busy' },
    });
    expect(fake.sent('turn/interrupt')).toHaveLength(0);
  });

  it('a tab that does not come back has its requests stopped and its conversations closed', async () => {
    const { bridge, fake } = await setup({ graceMs: 200 });
    const s = await tab(bridge, 'tab-gone');
    start(s, 'r1', 'slow please');
    await collect(s, 'r1', canned, { until: e => e.kind === 'activity' });
    s.ws.close();
    await until(() => fake.sent('turn/interrupt').length === 1, 3000);
    await until(() => fake.sent('thread/unsubscribe').length === 1, 3000);
  });

  it('once a tab that went away has its conversation closed, a request in it from another tab starts at once', async () => {
    const { bridge, fake } = await setup({ graceMs: 200 });
    const a = await tab(bridge, 'tab-gone');
    start(a, 'r1', 'slow please');
    const first = await collect(a, 'r1', canned, { until: e => e.kind === 'activity' });
    const thread = (first.events.find(e => e.kind === 'thread') as { thread: string }).thread;
    a.ws.close();
    const b = await tab(bridge, 'tab-b');
    await until(() => fake.sent('thread/unsubscribe').length === 1, 3000);
    start(b, 'r2', 'explain the patch', thread);
    // Not after the stopped request's end, which Codex no longer reports for a closed conversation.
    expect(doneOf((await collect(b, 'r2', canned, { timeoutMs: 4000 })).events)!.status).toBe(
      'completed',
    );
  });

  it('only the asking tab can answer its question or deliver its tool results', async () => {
    const { bridge } = await setup();
    const a = await tab(bridge, 'tab-a');
    const b = await tab(bridge, 'tab-b');
    start(a, 'r1', 'ask me with codex');
    const { events } = await collect(a, 'r1', canned, { until: e => e.kind === 'question' });
    const q = events.at(-1) as Extract<LlmEvent, { kind: 'question' }>;
    b.send({ t: 'llm.answer', id: 'r1', question: q.question, answers: { size: ['Small'] } });
    expect((await b.nextOf('error')).message).toMatch(/no longer open/);
    a.send({ t: 'llm.answer', id: 'r1', question: q.question, answers: { size: ['Large'] } });
    expect((await collect(a, 'r1')).events.find(e => e.kind === 'message')).toMatchObject({
      text: 'You chose Large.',
    });
  });

  it('without Codex the bridge says the LLM path is off', async () => {
    const bridge = await createBridge({ origins: [ORIGIN] });
    cleanups.push(() => bridge.close());
    const s = await tab(bridge);
    expect(bridge.status().codex.state).toBe('off');
    start(s, 'r1', 'hello');
    expect(doneOf((await collect(s, 'r1')).events)).toMatchObject({
      status: 'failed',
      error: { code: 'off' },
    });
  });

  it('malformed LLM messages are refused with a reason', async () => {
    const { bridge } = await setup();
    const s = await tab(bridge);
    s.send({ t: 'llm.start', id: 'r1', text: '', instructions: '' });
    expect(await s.nextOf('llm.event')).toMatchObject({
      id: 'r1',
      event: {
        kind: 'done',
        status: 'failed',
        error: { message: expect.stringMatching(/llm.start text/) },
      },
    });
    s.send({
      t: 'tool.result',
      id: 'r1',
      callId: 'c',
      output: { success: true, text: 'x', imageDataUrl: 'javascript:alert(1)' },
    });
    expect((await s.nextOf('error')).message).toMatch(/image/);
  });
});
