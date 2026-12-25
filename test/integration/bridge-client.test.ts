// The browser's bridge client against the real bridge (Node `ws` stands in for
// the browser WebSocket): it never throws, reconnects with backoff, survives a
// bridge restart with a new token, and forwards page telemetry.
import { afterEach, describe, expect, it, vi } from 'vite-plus/test';
import { WebSocket } from 'ws';
import { BridgeClient, type SocketLike } from '../../desktop/page/bridge-client.ts';
import { createBridge, type Bridge, type BridgeOptions } from '../../bridge/server.ts';
import { CLOSE, WS_PATH, type ServerMessage } from '../../bridge/protocol.ts';
import type { AgentRuntime } from '../../bridge/runtime.ts';
import { editorAI } from '../../desktop/page/ai.ts';
import { LlmController } from '../../src/ai/llm.ts';
import { AiRequests } from '../../src/ai/requests.ts';
import { absent } from '../../src/host/part.ts';
import { testSession } from '../helpers/test-session.ts';

const ORIGIN = 'http://127.0.0.1:5180';
const cleanup: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  while (cleanup.length) await cleanup.pop()!();
});
const until = async (fn: () => boolean, ms = 3000) => {
  const end = Date.now() + ms;
  while (!fn()) {
    if (Date.now() > end) throw new Error('condition not met');
    await new Promise(r => setTimeout(r, 10));
  }
};

async function setup(options: BridgeOptions = {}) {
  const bridge = await createBridge({ origins: [ORIGIN], ...options });
  let closed = false;
  cleanup.push(async () => {
    if (!closed) await bridge.close();
  });
  return {
    bridge,
    close: async () => {
      closed = true;
      await bridge.close();
    },
  };
}
function client(
  bridge: Pick<Bridge, 'port' | 'token'>,
  extra: Partial<ConstructorParameters<typeof BridgeClient>[0]> = {},
) {
  const c = new BridgeClient({
    token: bridge.token,
    url: `ws://127.0.0.1:${bridge.port}${WS_PATH}`,
    createSocket: url => new WebSocket(url, { origin: ORIGIN }) as unknown as SocketLike,
    backoff: { baseMs: 30, maxMs: 200 },
    ...extra,
  });
  cleanup.push(() => c.stop());
  return c;
}

describe('BridgeClient', () => {
  it.each([null, CLOSE.badOrigin, CLOSE.protocol, CLOSE.helloTimeout])(
    'keeps connection diagnostics in the developer AI status for close code %s',
    code => {
      const socket: SocketLike = {
        readyState: 0,
        onopen: null,
        onclose: null,
        onmessage: null,
        onerror: null,
        send() {},
        close() {},
      };
      const bridge = new BridgeClient({
        token: code === null ? null : 'test',
        createSocket: () => socket,
      });
      const app = editorAI(bridge, absent(), true, false);
      const developer = editorAI(bridge, absent(), false, true);
      cleanup.push(
        () => app.stop(),
        () => developer.stop(),
      );
      bridge.start();
      if (code !== null) {
        socket.onmessage!({ data: JSON.stringify({ t: 'error', message: ORIGIN }) });
        socket.onclose!({ code, reason: '' });
      }
      const connection =
        code === CLOSE.badOrigin || code === CLOSE.protocol ? 'refused' : 'offline';
      expect(developer.state.value).toEqual({
        connection,
        detail: expect.stringContaining('vp run dev'),
      });
      expect(app.state.value).toEqual({
        connection,
        detail:
          code === CLOSE.helloTimeout
            ? 'Click to reconnect to AI. If it stays offline, reopen den-kit.'
            : 'Reopen den-kit to reconnect to AI.',
      });
    },
  );

  it('without a token it is disabled', async () => {
    const c = new BridgeClient({ token: null });
    c.start();
    expect(c.state.value).toBe('disabled');
    expect(c.detail.value).toMatch(/dev/);
  });

  it('allows another attempt when the page server did not return an initial token', async () => {
    const { bridge } = await setup();
    let calls = 0;
    const c = client(bridge, {
      token: null,
      fetchToken: async () => (++calls > 1 ? bridge.token : null),
    });
    c.start();
    await until(() => c.state.value !== 'connecting');
    expect(c.state.value).toBe('offline');
    expect(c.detail.value).toContain('try again');
    c.retryNow();
    await until(() => c.online);
    expect(calls).toBe(2);
  });

  it('reports a disconnected bridge, refuses offline sends and reconnects when it returns', async () => {
    const first = await setup({ token: 'fixed' });
    const port = first.bridge.port;
    const c = client(first.bridge);
    c.start();
    await until(() => c.online);
    await first.close();
    await until(() => c.state.value === 'offline');
    const sent = c.stats.sent;
    c.telemetry({ kind: 'offline' });
    expect(c.stats.sent).toBe(sent);
    await setup({ port, token: 'fixed' });
    await until(() => c.online, 5000);
    c.telemetry({ kind: 'online' });
    expect(c.stats.sent).toBe(sent + 1);
    expect(c.stats.connects).toBe(2);
  });

  it('picks up a new token after the bridge restarts with one', async () => {
    const first = await setup({ token: 'old' });
    const port = first.bridge.port;
    let served = 'old';
    const c = client(first.bridge, { fetchToken: async () => served });
    c.start();
    await until(() => c.online);
    await first.close();
    await until(() => c.state.value === 'offline');
    served = 'new';
    await setup({ port, token: 'new' });
    await until(() => c.online, 5000);
  });

  it('a token that cannot be refreshed ends in "refused" without retry storms', async () => {
    const { bridge } = await setup();
    const c = client({ port: bridge.port, token: 'stale' }, { fetchToken: async () => null });
    c.start();
    await until(() => c.state.value === 'refused');
    expect(c.detail.value).toMatch(/Reload/);
    expect(bridge.tabs()).toHaveLength(0);
  });

  it('a refused origin is reported and not retried', async () => {
    const { bridge } = await setup();
    const c = new BridgeClient({
      token: bridge.token,
      url: `ws://127.0.0.1:${bridge.port}${WS_PATH}`,
      createSocket: url =>
        new WebSocket(url, { origin: 'http://evil.example' }) as unknown as SocketLike,
      backoff: { baseMs: 10, maxMs: 20 },
    });
    cleanup.push(() => c.stop());
    c.start();
    await until(() => c.state.value === 'refused');
    expect(c.detail.value).toMatch(/origin/);
    await new Promise(r => setTimeout(r, 100));
    expect(c.state.value).toBe('refused');
  });

  it('a missing bridge means offline with backoff, never an exception', async () => {
    const c = new BridgeClient({
      token: 't',
      url: 'ws://127.0.0.1:1/__kit/ws',
      createSocket: url => new WebSocket(url) as unknown as SocketLike,
      backoff: { baseMs: 20, maxMs: 50 },
    });
    cleanup.push(() => c.stop());
    c.start();
    await until(() => c.state.value === 'offline');
    expect(c.detail.value).toMatch(/not running/);
    await new Promise(r => setTimeout(r, 200));
    expect(c.stats.reconnects).toBeGreaterThan(1);
  });

  it('forwards telemetry once online and drops it quietly while offline', async () => {
    const { bridge } = await setup();
    const c = client(bridge);
    c.telemetry({ kind: 'before-connect' });
    c.start();
    await until(() => c.online);
    const sent = c.stats.sent;
    c.telemetry({ kind: 'test' });
    expect(c.stats.sent).toBe(sent + 1);
  });
});

function recordingRuntime() {
  return {
    status: {
      state: 'ok',
      model: 'studio',
      capabilities: { images: true, subAgents: 4, webSearch: false, conversations: 'kept' },
      plan: null,
    },
    onStatus: () => () => {},
    settings: {
      info: async () => null,
      save: async () => {
        throw Error('No settings.');
      },
    },
    ways: () => ({ ways: [], using: null }),
    use: async () => {},
    remove: async () => {},
    startTurn: vi.fn<AgentRuntime['startTurn']>(),
    steer: vi.fn<AgentRuntime['steer']>(),
    stopTurn: vi.fn<AgentRuntime['stopTurn']>(),
    toolResult: vi.fn<AgentRuntime['toolResult']>(),
    conversation: async () => null,
    forget: async () => {},
    restart: async () => {},
    stop: async () => {},
  } satisfies AgentRuntime;
}

const start = { t: 'llm.start', id: 'a', text: 'Edit', instructions: '', workspace: true } as const;

it('reports a rejected restart to its caller and accepts another attempt', async () => {
  const runtime = recordingRuntime();
  runtime.restart = vi
    .fn()
    .mockRejectedValueOnce(Error('Private detail'))
    .mockResolvedValue(undefined);
  const { bridge } = await setup({ runtime });
  const c = client(bridge);
  const ai = editorAI(c, absent(), false, false);
  cleanup.push(() => ai.stop());
  ai.start();
  await until(() => c.online);
  const state = () => ai.state.value;
  expect(ai.restart()).toBe(true);
  expect(state()).toMatchObject({ runtime: { state: 'starting' } });
  await until(() => {
    const current = state();
    return current.connection === 'online' && current.runtime.state === 'error';
  });
  expect(state()).toMatchObject({
    runtime: { detail: 'AI could not reconnect.', fix: expect.stringContaining('Reconnect AI') },
  });
  expect(ai.restart()).toBe(true);
  await until(() => {
    const current = state();
    return current.connection === 'online' && current.runtime.state === 'ok';
  });
  expect(runtime.restart).toHaveBeenCalledTimes(2);
});

describe('turns across real socket interruptions', () => {
  it('recovers an unanswered call without applying the live edit twice and honors an offline stop', async () => {
    const runtime = recordingRuntime();
    const { bridge } = await setup({ runtime });
    let socket!: WebSocket;
    const c = client(bridge, {
      createSocket: url => {
        socket = new WebSocket(url, { origin: ORIGIN });
        return socket as unknown as SocketLike;
      },
      backoff: { baseMs: 30_000, maxMs: 30_000 },
    });
    let deliveries = 0;
    c.subscribe(m => {
      if (m.t === 'tool.call' && ++deliveries === 1) socket.terminate();
    });
    const ai = editorAI(c, absent(), false, false);
    const session = testSession();
    session.loadStarter('bass');
    const commit = vi.spyOn(session, 'commit');
    const llm = new LlmController(session, new AiRequests(session), ai, {
      deps: { compile: async () => ({ ok: true, ms: 1 }) },
    });
    cleanup.push(() => {
      llm.dispose();
      ai.stop();
    });
    ai.start();
    await until(() => llm.ready);
    const { id } = llm.run('Add another LFO');
    await until(() => runtime.startTurn.mock.calls.length === 1);
    const [request, sink] = runtime.startTurn.mock.calls[0]!;
    expect(request.id).not.toBe(id);
    sink.call('add', 'kit_apply_ops', {
      ops: [{ op: 'addNode', node: { id: 'lfo2', type: 'den.lfo', values: { rate: 5 } } }],
    });
    await until(() => !!session.doc.value.nodes.lfo2 && !bridge.tabs().length && !c.online);
    expect(runtime.toolResult).not.toHaveBeenCalled();
    expect(runtime.stopTurn).not.toHaveBeenCalled();
    c.retryNow();
    await until(() => runtime.toolResult.mock.calls.length === 1);
    expect(runtime.toolResult).toHaveBeenCalledWith(
      request.id,
      'add',
      expect.objectContaining({ success: true }),
    );
    expect(deliveries).toBe(2);
    expect(commit).toHaveBeenCalledTimes(1);
    sink.event({ kind: 'done', status: 'completed', ms: 5 });
    await until(() => !llm.running);
    session.undo();
    expect(session.doc.value.nodes.lfo2).toBeUndefined();

    llm.run('Add a filter');
    await until(() => runtime.startTurn.mock.calls.length === 2);
    socket.terminate();
    await until(() => !bridge.tabs().length && !c.online);
    expect(llm.stop()).toBe(true);
    c.retryNow();
    await until(() => runtime.stopTurn.mock.calls.length === 1);
    expect(runtime.stopTurn).toHaveBeenCalledWith(runtime.startTurn.mock.calls[1]![0].id);
    expect(llm.running).toBe(false);
  });

  it('resumes only the authenticated tab and delivers events through completion in order', async () => {
    const runtime = recordingRuntime();
    const { bridge } = await setup({ runtime });
    const tab = 'same';
    const c = client(bridge, { tab });
    const received: ServerMessage[] = [];
    c.subscribe(m => received.push(m));
    c.start();
    await until(() => c.online);
    c.post(start);
    c.post({ t: 'llm.steer', id: 'more', target: start.id, text: 'Keep it warm' });
    await until(() => runtime.steer.mock.calls.length === 1);
    const [request, sink] = runtime.startTurn.mock.calls[0]!;
    c.stop();
    await until(() => !bridge.tabs().length);
    received.length = 0;
    runtime.steer.mock.calls[0]![1].event({ kind: 'steered', target: request.id });
    sink.event({ kind: 'delta', text: 'Checking' }, 'helper');
    sink.event({ kind: 'done', status: 'completed', ms: 2 }, 'helper');
    sink.event({ kind: 'message', text: 'All done' });
    sink.event({ kind: 'done', status: 'completed', ms: 3 });

    const wrong = client(bridge, { tab, token: 'invalid', fetchToken: async () => null });
    wrong.start();
    await until(() => wrong.state.value === 'refused');
    const other = client(bridge);
    other.subscribe(m => received.push(m));
    other.start();
    await until(() => other.online);
    expect(received).toMatchObject([{ t: 'welcome', running: [] }]);
    received.length = 0;
    c.start();
    await until(() => received.length >= 6);
    expect(received).toMatchObject([
      { t: 'welcome', running: ['a'] },
      { t: 'llm.event', id: 'more', event: { kind: 'steered', target: 'a' } },
      { t: 'llm.event', id: 'a', event: { kind: 'delta', text: 'Checking' }, agent: 'helper' },
      { t: 'llm.event', id: 'a', event: { kind: 'done' }, agent: 'helper' },
      { t: 'llm.event', id: 'a', event: { kind: 'message', text: 'All done' } },
      { t: 'llm.event', id: 'a', event: { kind: 'done', status: 'completed' } },
    ]);
    expect(runtime.stopTurn).not.toHaveBeenCalled();
  });

  it('transfers only unanswered, unexpired tools to a replacing socket', async () => {
    const runtime = recordingRuntime();
    const { bridge } = await setup({ runtime });
    const first = client(bridge, { tab: 'same' });
    first.start();
    await until(() => first.online);
    first.post(start);
    await until(() => runtime.startTurn.mock.calls.length === 1);
    const [request, sink] = runtime.startTurn.mock.calls[0]!;
    sink.call('read', 'kit_get_patch', {});
    const result = {
      t: 'tool.result',
      id: 'a',
      callId: 'read',
      output: { success: true, text: 'OK' },
    } as const;
    first.post(result);
    first.post(result);
    await until(() => runtime.toolResult.mock.calls.length > 0);
    sink.call('edit', 'kit_apply_ops', { ops: [] }, 'helper');
    const deadline = Date.now() + 15;
    sink.call('expired', 'kit_write_file', {}, 'helper', deadline);
    await until(() => Date.now() >= deadline);
    const next = client(bridge, { tab: 'same' });
    const received: ServerMessage[] = [];
    next.subscribe(m => received.push(m));
    next.start();
    await until(() => next.online && first.state.value === 'refused');
    expect(runtime.stopTurn).not.toHaveBeenCalled();
    sink.event({ kind: 'delta', text: 'Still here' });
    await until(() => received.some(m => m.t === 'llm.event'));
    expect(received).toMatchObject([
      { t: 'welcome', running: ['a'] },
      { t: 'tool.call', id: 'a', callId: 'edit', agent: 'helper', args: { ops: [] } },
      { t: 'llm.event', id: 'a', event: { kind: 'delta', text: 'Still here' } },
    ]);
    next.post({ ...result, callId: 'edit' });
    await until(() => runtime.toolResult.mock.calls.length >= 2);
    expect(runtime.toolResult.mock.calls).toEqual([
      [request.id, 'read', result.output],
      [request.id, 'edit', result.output],
    ]);
  });

  it('stops an abandoned request after the grace period and forgets its replay', async () => {
    const runtime = recordingRuntime();
    const { bridge } = await setup({ runtime, llmGraceMs: 30 });
    const c = client(bridge);
    const received: ServerMessage[] = [];
    c.subscribe(m => received.push(m));
    c.start();
    await until(() => c.online);
    c.post(start);
    await until(() => runtime.startTurn.mock.calls.length === 1);
    const [request, sink] = runtime.startTurn.mock.calls[0]!;
    c.stop();
    await until(() => !bridge.tabs().length);
    sink.call('missed', 'kit_get_patch', {});
    await until(() => runtime.stopTurn.mock.calls.length === 1);
    expect(runtime.stopTurn).toHaveBeenCalledWith(request.id);
    received.length = 0;
    c.start();
    await until(() => c.online);
    c.post({ t: 'status.get', id: 'after' });
    await until(() => received.some(m => m.t === 'status'));
    expect(received).toMatchObject([
      { t: 'welcome', running: [] },
      { t: 'status', id: 'after' },
    ]);
  });
});
