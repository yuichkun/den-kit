// What happens to the person's requests and to the AI's tool calls is told to whoever
// follows the requests (src/ai/requests.ts): a start, each tool call and how it ended, what
// the person added, a request the AI could not take, and an end with what the request used.
import { beforeEach, describe, expect, it } from 'vite-plus/test';
import { AiRequests, type RequestMoment } from '../../../src/ai/requests.ts';
import { LlmController, type LlmTransport } from '../../../src/ai/llm.ts';
import type { TokenUsage } from '../../../src/host/ai.ts';
import { analyse } from '../../../src/sound/analysis.ts';
import type { KitSession } from '../../../src/editor/session.ts';
import { testSession } from '../../helpers/test-session.ts';
import { FakeLlmTransport } from '../../helpers/fake-llm-transport.ts';

let session: KitSession, requests: AiRequests, t: FakeLlmTransport, llm: LlmController;
let moments: RequestMoment[];
beforeEach(() => {
  session = testSession();
  session.loadStarter('bass');
  requests = new AiRequests(session);
  t = new FakeLlmTransport();
  llm = new LlmController(session, requests, t as unknown as LlmTransport, {
    deps: {
      compile: async () => ({ ok: true, ms: 300 }),
      render: async () => {
        const s = new Float32Array(9600).map((_, i) => Math.sin(i / 9) * 0.3);
        return { report: analyse([s, s], 48000), renderMs: 5 };
      },
      look: async () => ({ issues: [], png: null, width: 640, height: 360, ms: 1 }),
    },
  });
  session.llm = llm;
  moments = [];
  requests.follow(moment => void moments.push(moment));
});

const kinds = () => moments.map(moment => moment.kind);
const ended = () => moments.find(moment => moment.kind === 'ended');
const set = (node: string, port: string, value: number) => ({
  ops: [{ op: 'setValue', node, port, value }],
});
const used = (input: number, cached: number, output: number, reasoning: number): TokenUsage => ({
  input,
  cached,
  output,
  reasoning,
  total: input + output,
});

describe('a request that runs', () => {
  it('is told from its start to its end, with its tool calls and what it used', async () => {
    const { id } = llm.run('Open the filter');
    expect(moments).toEqual([
      { kind: 'started', request: id, line: expect.objectContaining({ id }) },
    ]);
    t.event(id, { kind: 'thread', thread: 'th1', fresh: 'too-long' });
    expect((await t.call(id, 'c1', 'kit_apply_ops', set('filter1', 'cutoff', 900))).success).toBe(
      true,
    );
    expect((await t.call(id, 'c2', 'kit_apply_ops', set('nobody', 'cutoff', 1))).success).toBe(
      false,
    );
    t.event(id, {
      kind: 'usage',
      total: used(9000, 5000, 900, 90),
      last: used(3000, 1000, 100, 10),
      window: 8000,
      request: used(700, 300, 50, 5),
    });
    t.done(id);

    expect(moments.slice(1, 5)).toEqual([
      { kind: 'tool', request: id, call: 'c1', tool: 'kit_apply_ops', sub: false },
      { kind: 'tool.done', request: id, call: 'c1', ok: true },
      { kind: 'tool', request: id, call: 'c2', tool: 'kit_apply_ops', sub: false },
      { kind: 'tool.done', request: id, call: 'c2', ok: false },
    ]);
    expect(ended()).toEqual({
      kind: 'ended',
      request: id,
      status: 'applied',
      agents: 0,
      tools: 2,
      firstChangeMs: expect.any(Number),
      // What the request used, not all its conversation has.
      tokens: { input: 700, cached: 300, output: 50, reasoning: 5 },
      // The last model call read 4,000 of the window's 8,000 tokens.
      windowPercent: 50,
      fresh: true,
    });
    expect(kinds()).toHaveLength(6);
  });

  it("counts its sub-agents and their tool calls, and adds what each used to the lead's", async () => {
    const { id } = llm.run('A squelchy acid bass');
    t.agentStarted(id, 'sub-1', 'Filter');
    await t.call(
      id,
      's1',
      'kit_claim_scope',
      { scope: { sound: { nodes: ['filter1'] } } },
      2000,
      'sub-1',
    );
    await t.call(id, 's2', 'kit_apply_ops', set('filter1', 'cutoff', 900), 2000, 'sub-1');
    t.event(
      id,
      {
        kind: 'usage',
        total: used(400, 0, 40, 0),
        last: used(400, 0, 40, 0),
        window: 8000,
        request: used(400, 0, 40, 4),
      },
      'sub-1',
    );
    t.agentEnded(id, 'sub-1');
    t.event(id, {
      kind: 'usage',
      total: used(1000, 0, 100, 0),
      last: used(1000, 0, 100, 0),
      window: 8000,
      request: used(600, 200, 60, 6),
    });
    t.done(id);

    expect(moments.filter(moment => moment.kind === 'tool')).toEqual([
      { kind: 'tool', request: id, call: 's1', tool: 'kit_claim_scope', sub: true },
      { kind: 'tool', request: id, call: 's2', tool: 'kit_apply_ops', sub: true },
    ]);
    expect(ended()).toMatchObject({
      agents: 1,
      tools: 2,
      tokens: { input: 1000, cached: 200, output: 100, reasoning: 10 },
      // Only the lead's window says how full the conversation is.
      windowPercent: 13,
      fresh: false,
    });
  });

  it("names the tool call in a change's author while it is the only call its agent runs", async () => {
    const calls: unknown[] = [];
    session.onTransaction(tx => {
      expect(tx.author).toMatchObject({ kind: 'ai-llm', take: id });
      calls.push((tx.author as { call?: string }).call);
    });
    const { id } = llm.run('Open the filter');
    await t.call(id, 'alone', 'kit_apply_ops', set('filter1', 'cutoff', 900));
    // The first change lands before the second call begins; the second lands while both run.
    await Promise.all([
      t.call(id, 'one', 'kit_apply_ops', set('filter1', 'cutoff', 700)),
      t.call(id, 'two', 'kit_apply_ops', set('fdepth1', 'b', 2)),
    ]);
    t.done(id);
    expect(calls).toEqual(['alone', 'one', undefined]);
  });

  it('ends without numbers the runtime did not give, and with its code when it fails', () => {
    const { id } = llm.run('Explain this');
    t.done(id, 'failed', { message: 'The model is overloaded.', code: 'overloaded' });
    expect(ended()).toEqual({
      kind: 'ended',
      request: id,
      status: 'failed',
      agents: 0,
      tools: 0,
      firstChangeMs: null,
      tokens: null,
      windowPercent: null,
      fresh: false,
      error: 'overloaded',
    });
  });

  it('goes on when a follower fails, and tells nothing to one that stopped following', () => {
    const later: string[] = [];
    requests.follow(() => {
      throw new Error('The follower failed.');
    });
    const stop = requests.follow(moment => void later.push(moment.kind));
    const { id } = llm.run('Explain this');
    stop();
    t.done(id);
    expect(kinds()).toEqual(['started', 'ended']);
    expect(later).toEqual(['started']);
    expect(requests.history.value.find(line => line.id === id)!.status).toBe('reply');
  });
});

describe('what the person adds while a request runs', () => {
  it('is told when it reaches the request', () => {
    const first = llm.run('Slow please');
    const added = llm.run('Make it darker');
    expect(kinds()).toEqual(['started']);
    t.event(added.id, { kind: 'steered', target: first.id });
    expect(moments[1]).toEqual({
      kind: 'added',
      request: first.id,
      line: expect.objectContaining({ id: added.id }),
    });
  });
});

describe('a request the AI cannot take', () => {
  it('is told as refused, and a request with no words is not told', () => {
    t.status.value = { state: 'error', detail: 'Runtime stopped unexpectedly.' };
    const refused = requests.run('Brighter');
    expect(moments).toEqual([
      { kind: 'refused', line: expect.objectContaining({ id: refused.id }) },
    ]);

    session.llm = null;
    const none = requests.run('Brighter');
    expect(moments[1]).toEqual({ kind: 'refused', line: expect.objectContaining({ id: none.id }) });

    requests.run('   ');
    expect(moments).toHaveLength(2);
  });
});
