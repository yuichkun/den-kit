// Local AI bridge: one WebSocket per browser tab, bound to 127.0.0.1 only.
// It holds the Codex login, talks to the outside
// services and writes JSONL telemetry. The patch itself lives in the browser:
// the LLM's tool calls are sent to the tab that started the request.
//
// LLM requests survive a short disconnect: while a tab is away its messages are
// kept and pending tool calls are sent again when it says hello under the same
// tab id (the browser ignores repeats). The welcome still lists a request that
// ended while the tab was away, since its end comes with the kept messages. A
// tab that stays away for `llmGraceMs` has its requests stopped and its
// conversations closed. A request in a conversation that still runs an earlier
// request no page follows (this tab's, or one of a tab that is away, such as
// the page before a reload) stops that request and starts once it has ended.
//
// Trust model: a connection must come from den-kit's page's Origin and present
// the per-launch token in its first message within a few seconds; otherwise it
// is closed with a code that says why (see CLOSE in bridge/protocol.ts).
//
// The agent runtime reaches den-kit's tools through the MCP server at /mcp
// (bridge/mcp.ts), with its own per-launch token.
import type { CodexModelTiming } from './codex/model-timing.ts';
import type { AiTimingLog } from './ai-timing.ts';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { randomBytes } from 'node:crypto';
import { WebSocketServer, type WebSocket } from 'ws';
import {
  CLOSE,
  MAX_FRAME_BYTES,
  PROTOCOL_VERSION,
  WS_PATH,
  parseClientMessage,
  type BridgeStatus,
  type ClientMessage,
  type ServerMessage,
} from './protocol.ts';
import { Telemetry } from './telemetry.ts';
import type { CodexClient, TurnSink } from './codex/client.ts';
import { checkedSettings, settingsInfo } from './codex/settings.ts';
import { MCP_PATH, mcpHandler } from './mcp.ts';
import type { SandboxServer, SandboxWork } from '../desktop/sandbox.ts';

export const BRIDGE_VERSION = 'den-kit-bridge/1';
export const TOKEN_PATH = '/__kit/token';
export const SANDBOX_PATH = '/__kit/sandbox';
const MAX_TELEMETRY_BYTES = 64 * 1024;

export interface BridgeOptions {
  timing?: AiTimingLog;
  modelTraces?: CodexModelTiming;
  port?: number;
  token?: string;
  /** Page origins allowed to connect, e.g. http://127.0.0.1:5180 (both 127.0.0.1 and localhost are added for each port). */
  origins?: string[];
  telemetry?: Telemetry;
  helloTimeoutMs?: number;
  heartbeatMs?: number;
  /** The LLM path (Codex app-server); the bridge stops it on close. */
  codex?: CodexClient;
  /** How long a disconnected tab keeps its LLM requests and conversations. */
  llmGraceMs?: number;
  log?: (line: string) => void;
  /** Packaged desktop app: serve its built renderer from the same loopback origin. */
  handleHttp?: (req: IncomingMessage, res: ServerResponse) => void;
  /** The works' sandbox origins on this server (desktop/sandbox.ts), when the host serves code parts here. */
  sandbox?: SandboxServer;
  /**
   * The development host: the page opens and closes works on the sandbox through POST /__kit/sandbox (with the
   * bridge's token), as the desktop app's page does through its preload bridge.
   */
  sandboxControl?: boolean;
  /**
   * The development host: the page chooses the model, effort and speed through the bridge (settings.get,
   * settings.save), as the desktop app's page does through its preload bridge. A choice lasts until the
   * bridge stops; `note` tells the person so.
   */
  settingsControl?: { note?: string };
}

interface Tab {
  socket: WebSocket;
  id: string;
  tab: string;
  alive: boolean;
}

export interface Bridge {
  readonly port: number;
  readonly token: string;
  readonly server: Server;
  status(): BridgeStatus;
  /** Replace the allowed page origins (the e2e harness learns Vite's port after listening). */
  setOrigins(origins: string[]): void;
  tabs(): Array<{ id: string; tab: string; pending: number }>;
  close(): Promise<void>;
}

/** Expand each origin to both loopback spellings at the same port. */
export function expandOrigins(origins: string[]): Set<string> {
  const out = new Set<string>();
  for (const origin of origins) {
    try {
      const url = new URL(origin);
      for (const host of ['127.0.0.1', 'localhost'])
        out.add(`${url.protocol}//${host}${url.port ? `:${url.port}` : ''}`);
    } catch {
      /* ignore malformed entries */
    }
  }
  return out;
}

const isLoopbackHost = (host: string | undefined) =>
  !!host && /^(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/.test(host);

export async function createBridge(options: BridgeOptions = {}): Promise<Bridge> {
  const token = options.token ?? randomBytes(24).toString('base64url');
  const telemetry = options.telemetry;
  const helloTimeoutMs = options.helloTimeoutMs ?? 5000;
  const log = options.log ?? (() => {});
  let origins = expandOrigins(options.origins ?? []);
  const tabs = new Set<Tab>();
  let nextTab = 1;

  const codex = options.codex;
  const llmGraceMs = options.llmGraceMs ?? 30000;
  const status = (): BridgeStatus => ({
    codex: codex ? codex.status : { state: 'off', detail: 'dev was started with KIT_CODEX=off.' },
  });
  const send = (socket: WebSocket, message: ServerMessage) => {
    if (socket.readyState === socket.OPEN) {
      options.timing?.sent(message);
      socket.send(JSON.stringify(message));
    }
  };
  const broadcastStatus = () => {
    const s = status();
    for (const t of tabs) send(t.socket, { t: 'status', status: s });
  };
  const unsubscribeCodex = codex?.onStatus(() => broadcastStatus());

  // ---- LLM routing (by tab id, which survives reconnects) ----
  const SEP = '\u0000';
  const keyOf = (tabName: string, id: string) => `${tabName}${SEP}${id}`;
  const tabOf = (key: string) => key.slice(0, key.indexOf(SEP));
  const running = new Map<string, Set<string>>(); // tab id → request keys
  const threads = new Map<string, Set<string>>(); // tab id → conversations
  const conversationOf = new Map<string, string>(); // running request key → its conversation
  const waiting = new Map<string, () => void>(); // request key → its start, once the request before it in its conversation ends
  const afterEnd = new Map<string, Array<() => void>>(); // running request key → what follows its end
  const away = new Map<
    string,
    {
      messages: ServerMessage[];
      /** Requests that ended while the tab was away (their end is among `messages`). */
      ended: Set<string>;
      timer: ReturnType<typeof setTimeout>;
    }
  >();
  /** The running request of a conversation. */
  const runningIn = (thread: string) => {
    for (const [key, own] of conversationOf) if (own === thread) return key;
    return undefined;
  };
  const add = (map: Map<string, Set<string>>, tabName: string, value: string) => {
    let set = map.get(tabName);
    if (!set) map.set(tabName, (set = new Set()));
    set.add(value);
  };
  const connected = (tabName: string) => {
    for (const t of tabs) if (t.tab === tabName) return t;
    return undefined;
  };
  function deliver(tabName: string, message: ServerMessage) {
    const t = connected(tabName);
    if (t) {
      send(t.socket, message);
      return;
    }
    const a = away.get(tabName);
    if (a && a.messages.length < 5000) a.messages.push(message);
  }
  function sinkFor(tabName: string, id: string): TurnSink {
    const key = keyOf(tabName, id);
    return {
      observeTurn: options.modelTraces?.bind(options.timing?.modelObserver(id)),
      event: (event, agent) => {
        if (event.kind === 'thread' && !agent) {
          add(threads, tabName, event.thread);
          if (running.get(tabName)?.has(key)) conversationOf.set(key, event.thread);
        }
        let next: Array<() => void> | undefined;
        if (event.kind === 'done' && !agent) {
          if (running.get(tabName)?.delete(key)) away.get(tabName)?.ended.add(id);
          conversationOf.delete(key);
          next = afterEnd.get(key);
          afterEnd.delete(key);
        }
        if (event.kind === 'steered')
          event = { ...event, target: event.target.slice(tabName.length + SEP.length) };
        deliver(tabName, { t: 'llm.event', id, event, ...(agent ? { agent } : {}) });
        for (const then of next ?? []) then();
      },
      toolCall: call =>
        deliver(tabName, {
          t: 'tool.call',
          id,
          callId: call.callId,
          tool: call.tool,
          args: call.args,
          ...(call.agent ? { agent: call.agent } : {}),
        }),
    };
  }
  /** A tab went away: keep its LLM work for a while, then stop it. */
  function leave(tabName: string) {
    if (!codex || connected(tabName) || away.has(tabName)) return;
    if (!running.get(tabName)?.size && !threads.get(tabName)?.size) return;
    const timer = setTimeout(() => {
      away.delete(tabName);
      for (const key of running.get(tabName) ?? []) {
        waiting.delete(key);
        codex.stopTurn(key, 'The editor tab closed.');
      }
      for (const thread of threads.get(tabName) ?? []) {
        codex.forget(thread);
        // Codex let go of the conversation: a later request in it does not wait for the one stopped above.
        for (const [key, own] of conversationOf) if (own === thread) conversationOf.delete(key);
      }
      running.delete(tabName);
      threads.delete(tabName);
      log(`tab ${tabName} did not come back; its LLM requests were stopped`);
    }, llmGraceMs);
    timer.unref?.();
    away.set(tabName, { messages: [], ended: new Set(), timer });
  }
  /** The same tab is back: deliver what it missed and ask again for tool results it never sent. */
  function rejoin(tab: Tab) {
    const a = away.get(tab.tab);
    if (a) {
      clearTimeout(a.timer);
      away.delete(tab.tab);
      for (const m of a.messages) send(tab.socket, m);
    }
    if (!codex) return;
    for (const key of running.get(tab.tab) ?? []) {
      const id = key.slice(tab.tab.length + 1);
      for (const call of codex.pendingToolCalls(key))
        send(tab.socket, {
          t: 'tool.call',
          id,
          callId: call.callId,
          tool: call.tool,
          args: call.args,
          ...(call.agent ? { agent: call.agent } : {}),
        });
    }
  }
  const llmOff = (socket: WebSocket, id: string) =>
    send(socket, {
      t: 'llm.event',
      id,
      event: {
        kind: 'done',
        status: 'failed',
        error: { message: 'The LLM path is off in this bridge (KIT_CODEX=off).', code: 'off' },
        ms: 0,
      },
    });
  const originAllowed = (origin: string | undefined) => !!origin && origins.has(origin);
  /** POST /__kit/sandbox from the development host's page: open or close a work's sandbox origin. */
  function controlSandbox(sandbox: SandboxServer, req: IncomingMessage, res: ServerResponse) {
    const deny = (status: number) => res.writeHead(status, { 'content-type': 'text/plain' }).end();
    if (
      req.method !== 'POST' ||
      !isLoopbackHost(req.headers.host) ||
      !originAllowed(req.headers.origin) ||
      req.headers.authorization !== `Bearer ${token}`
    ) {
      deny(403);
      return;
    }
    let body = '';
    req.setEncoding('utf8');
    req.on('data', (chunk: string) => {
      body += chunk;
      if (body.length > MAX_FRAME_BYTES) req.destroy();
    });
    req.on('end', () => {
      try {
        const m = JSON.parse(body) as {
          op?: unknown;
          work?: unknown;
          settings?: Partial<SandboxWork>;
        };
        if (typeof m.work !== 'string') throw new Error('no work');
        if (m.op === 'close') sandbox.close(m.work);
        else if (m.op === 'open' && m.settings && typeof m.settings === 'object')
          sandbox.open(m.work, {
            portal: typeof m.settings.portal === 'string' ? m.settings.portal : null,
            origins: Array.isArray(m.settings.origins) ? m.settings.origins.map(String) : [],
            devices: (Array.isArray(m.settings.devices)
              ? m.settings.devices.map(String)
              : []) as SandboxWork['devices'],
            // This host keeps contents in the page: the sandbox serves none of the work's files.
            files: {},
          });
        else throw new Error('unknown operation');
        res.writeHead(204).end();
      } catch {
        deny(400);
      }
    });
  }

  const mcp = codex
    ? mcpHandler({
        token: randomBytes(32).toString('hex'),
        tools: () => codex.tools(),
        call: (thread, tool, args) => codex.mcpCall(thread, tool, args),
        version: BRIDGE_VERSION,
      })
    : null;

  // HTTP: the token endpoint and MCP. The page reads the token with fetch() (at start on the development
  // host, and after a bridge restart); a script, a module or a worker on the same origin, such as code in a
  // work importing it, is refused, as the browser marks those loads with another destination.
  const server = createServer((req, res) => {
    if (options.sandbox?.handle(req, res)) return;
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    if (options.sandbox && options.sandboxControl && url.pathname === SANDBOX_PATH) {
      controlSandbox(options.sandbox, req, res);
      return;
    }
    if (req.method === 'GET' && url.pathname === TOKEN_PATH) {
      const site = req.headers['sec-fetch-site'];
      const dest = req.headers['sec-fetch-dest'];
      const origin = req.headers.origin;
      const ok =
        isLoopbackHost(req.headers.host) &&
        (site === undefined || site === 'same-origin') &&
        (dest === undefined || dest === 'empty') &&
        (origin === undefined || originAllowed(origin));
      if (!ok) {
        res.writeHead(403, { 'content-type': 'text/plain' }).end('forbidden');
        return;
      }
      res
        .writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' })
        .end(JSON.stringify({ token, protocol: PROTOCOL_VERSION }));
      return;
    }
    if (mcp && isLoopbackHost(req.headers.host) && mcp.handle(req, res)) return;
    if (options.handleHttp) {
      options.handleHttp(req, res);
      return;
    }
    res.writeHead(404, { 'content-type': 'text/plain' }).end('not found');
  });

  const wss = new WebSocketServer({ noServer: true, maxPayload: MAX_FRAME_BYTES });
  server.on('upgrade', (req: IncomingMessage, socket, head) => {
    if (options.sandbox?.upgrade(req, socket, head)) return;
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    if (url.pathname !== WS_PATH || !isLoopbackHost(req.headers.host)) {
      socket.end('HTTP/1.1 404 Not Found\r\n\r\n');
      return;
    }
    wss.handleUpgrade(req, socket, head, ws => {
      // Refuse with a close code (not an HTTP status) so the browser can tell the reason.
      if (!originAllowed(req.headers.origin)) {
        log(`refused origin ${String(req.headers.origin)}`);
        ws.close(CLOSE.badOrigin, 'origin not allowed');
        return;
      }
      accept(ws);
    });
  });

  function accept(socket: WebSocket) {
    let tab: Tab | undefined;
    const helloTimer = setTimeout(() => {
      if (!tab) socket.close(CLOSE.helloTimeout, 'no hello');
    }, helloTimeoutMs);
    socket.on('message', (data, isBinary) => {
      if (isBinary) {
        send(socket, { t: 'error', message: 'binary frames are not supported' });
        return;
      }
      const parsed = parseClientMessage(data.toString());
      if ('error' in parsed) {
        // A request the bridge refused fails, so that the page does not wait for it.
        if (tab && parsed.request)
          send(socket, {
            t: 'llm.event',
            id: parsed.request,
            event: {
              kind: 'done',
              status: 'failed',
              error: { message: parsed.error, code: 'refused' },
              ms: 0,
            },
          });
        else send(socket, { t: 'error', message: parsed.error });
        return;
      }
      if (!tab) {
        if (parsed.t !== 'hello') {
          socket.close(CLOSE.protocol, 'hello first');
          return;
        }
        if (parsed.token !== token) {
          socket.close(CLOSE.badToken, 'bad token');
          return;
        }
        if (parsed.protocol !== PROTOCOL_VERSION) {
          send(socket, {
            t: 'error',
            message: `protocol ${parsed.protocol} is not supported (bridge speaks ${PROTOCOL_VERSION}); reload the page or restart dev`,
          });
          socket.close(CLOSE.protocol, 'protocol mismatch');
          return;
        }
        clearTimeout(helloTimer);
        // The same tab on a new socket (a reconnect that beat the old socket's close): the new one wins.
        const previous = connected(parsed.tab);
        if (previous) {
          tabs.delete(previous);
          previous.socket.close(CLOSE.replaced, 'replaced by a newer connection');
        }
        tab = { socket, id: `t${nextTab++}`, tab: parsed.tab, alive: true };
        tabs.add(tab);
        socket.on('pong', () => {
          if (tab) tab.alive = true;
        });
        // A request that ended while the tab was away is still its own: the end comes next (rejoin).
        const mine = [
          ...[...(running.get(parsed.tab) ?? [])].map(key =>
            key.slice(parsed.tab.length + SEP.length),
          ),
          ...(away.get(parsed.tab)?.ended ?? []),
        ];
        send(socket, {
          t: 'welcome',
          protocol: PROTOCOL_VERSION,
          bridge: BRIDGE_VERSION,
          status: status(),
          running: mine,
        });
        rejoin(tab);
        return;
      }
      handle(tab, parsed);
    });
    socket.on('close', () => {
      clearTimeout(helloTimer);
      if (!tab) return;
      if (!tabs.delete(tab)) return; // already replaced by a newer socket of the same tab
      leave(tab.tab);
    });
    socket.on('error', error => log(`socket error: ${error.message}`));
  }

  function handle(tab: Tab, message: ClientMessage) {
    options.timing?.received(message);
    switch (message.t) {
      case 'hello':
        send(tab.socket, { t: 'error', message: 'already said hello' });
        return;
      case 'status.get':
        send(tab.socket, { t: 'status', id: message.id, status: status() });
        return;
      case 'telemetry': {
        const text = JSON.stringify(message.record);
        if (text.length > MAX_TELEMETRY_BYTES) {
          send(tab.socket, { t: 'error', message: 'telemetry record too large' });
          return;
        }
        if (message.record.kind === 'ai-timing') {
          options.timing?.renderer(message.record);
          return;
        }
        telemetry?.write('trace', { tab: tab.tab, ...message.record });
        return;
      }
      case 'llm.start': {
        if (!codex) {
          llmOff(tab.socket, message.id);
          return;
        }
        const key = keyOf(tab.tab, message.id);
        add(running, tab.tab, key);
        // Codex keeps den-kit's conversations in den-kit's own CODEX_HOME: any of them can go on.
        // It is this tab's now (closed when this tab goes away, not when the one before does).
        if (message.thread) {
          for (const own of threads.values()) own.delete(message.thread);
          add(threads, tab.tab, message.thread);
        }
        const begin = () => {
          if (message.thread) conversationOf.set(key, message.thread);
          codex.startTurn(
            {
              key,
              text: message.text,
              context: message.context,
              thread: message.thread,
              instructions: message.instructions,
              images: message.images,
            },
            sinkFor(tab.tab, message.id),
          );
        };
        // The conversation still runs a request no page follows: this tab's own (stopped while the
        // bridge could not hear it) or one of a tab that is away (the page before a reload).
        // It is stopped, and this request starts once it has ended.
        const before = message.thread ? runningIn(message.thread) : undefined;
        if (
          before &&
          before !== key &&
          codex.running(before) &&
          (tabOf(before) === tab.tab || !connected(tabOf(before)))
        ) {
          waiting.set(key, begin);
          afterEnd.set(before, [
            ...(afterEnd.get(before) ?? []),
            () => {
              const start = waiting.get(key);
              waiting.delete(key);
              start?.();
            },
          ]);
          codex.stopTurn(before, 'A new request in this conversation took over.');
          return;
        }
        begin();
        return;
      }
      case 'llm.conversation': {
        const socket = tab.socket;
        void (codex ? codex.conversation(message.thread) : Promise.resolve(null)).then(lines =>
          send(socket, { t: 'conversation', id: message.id, lines }),
        );
        return;
      }
      case 'llm.steer':
        if (!codex) {
          llmOff(tab.socket, message.id);
          return;
        }
        codex.steer(
          {
            key: keyOf(tab.tab, message.id),
            target: keyOf(tab.tab, message.target),
            text: message.text,
            context: message.context,
            images: message.images,
          },
          sinkFor(tab.tab, message.id),
        );
        return;
      case 'llm.stop': {
        // A request still waiting for the one before it in its conversation ends without starting.
        if (waiting.delete(keyOf(tab.tab, message.id))) {
          sinkFor(tab.tab, message.id).event({ kind: 'done', status: 'interrupted', ms: 0 });
          return;
        }
        codex?.stopTurn(keyOf(tab.tab, message.id));
        return;
      }
      case 'llm.answer': {
        const prefix = keyOf(tab.tab, '');
        if (!codex?.answer(message.question, message.answers, key => key.startsWith(prefix)))
          send(tab.socket, {
            t: 'error',
            message: 'That question is no longer open.',
            ref: message.id,
          });
        return;
      }
      case 'llm.forget':
        if (codex && threads.get(tab.tab)?.delete(message.thread)) codex.forget(message.thread);
        return;
      case 'tool.result': {
        const owner = keyOf(tab.tab, message.id);
        codex?.toolResult(message.callId, message.output, key => key === owner);
        return;
      }
      case 'codex.retry':
        void codex?.retry();
        return;
      case 'settings.get':
      case 'settings.save':
        void aiSettings(tab.socket, message);
        return;
    }
  }

  /** settings.get and settings.save: answer with the settings, or an error that names the request. */
  async function aiSettings(
    socket: WebSocket,
    message: Extract<ClientMessage, { t: 'settings.get' | 'settings.save' }>,
  ) {
    const control = options.settingsControl;
    const answer = () =>
      codex ? { ...settingsInfo(codex), ...(control?.note ? { note: control.note } : {}) } : null;
    try {
      if (!control) throw new Error('This bridge does not let the page change AI settings.');
      if (message.t === 'settings.save') {
        if (!codex) throw new Error('The AI is off (KIT_CODEX=off).');
        await codex.configure(checkedSettings(message.settings, codex.models));
      }
      send(socket, { t: 'settings', id: message.id, info: answer() });
    } catch (error) {
      send(socket, {
        t: 'error',
        message: error instanceof Error ? error.message : String(error),
        ref: message.id,
      });
    }
  }

  const heartbeat = setInterval(() => {
    for (const t of tabs) {
      if (!t.alive) {
        t.socket.terminate();
        continue;
      }
      t.alive = false;
      try {
        t.socket.ping();
      } catch {
        /* closed meanwhile */
      }
    }
  }, options.heartbeatMs ?? 15000);
  heartbeat.unref();

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(options.port ?? 0, '127.0.0.1', () => {
      server.off('error', reject);
      resolve();
    });
  });
  const address = server.address();
  const port = typeof address === 'object' && address ? address.port : 0;
  if (options.sandbox && !options.sandbox.port) options.sandbox.port = port;
  // Codex starts after this (the bridge's owner starts it), with the server's address and token.
  if (mcp) codex?.useMcp({ url: `http://127.0.0.1:${port}${MCP_PATH}`, token: mcp.token });

  return {
    port,
    token,
    server,
    status,
    setOrigins(next) {
      origins = expandOrigins(next);
    },
    tabs: () =>
      [...tabs].map(t => ({ id: t.id, tab: t.tab, pending: running.get(t.tab)?.size ?? 0 })),
    async close() {
      clearInterval(heartbeat);
      for (const a of away.values()) clearTimeout(a.timer);
      away.clear();
      unsubscribeCodex?.();
      await codex?.stop();
      await options.modelTraces?.close();
      for (const t of tabs) t.socket.terminate();
      tabs.clear();
      wss.close();
      // Connections still open (the frames' live reload, kept-alive requests) would hold the close forever.
      options.sandbox?.closeConnections();
      server.closeAllConnections();
      await new Promise<void>(resolve => server.close(() => resolve()));
      await options.timing?.close();
    },
  };
}
