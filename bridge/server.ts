// Loopback server for the editor, AI requests and page telemetry.
// Trust model: a connection must come from den-kit's page's Origin and present
// the per-launch token in its first message within a few seconds; otherwise it
// is closed with a code that says why (see CLOSE in bridge/protocol.ts).
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { randomBytes } from 'node:crypto';
import { WebSocketServer, type WebSocket } from 'ws';
import {
  CLOSE,
  MAX_FRAME_BYTES,
  PROTOCOL_VERSION,
  WS_PATH,
  parseClientMessage,
  type ClientMessage,
  type ServerMessage,
} from './protocol.ts';
import { EditorTurns } from './turns.ts';
import type { AgentRuntime } from './runtime.ts';
import type { AIAccess, RuntimeStatus } from '../src/host/ai.ts';
import { Telemetry } from './telemetry.ts';

export const BRIDGE_VERSION = 'den-kit-bridge/1';
export const TOKEN_PATH = '/__kit/token';
const MAX_TELEMETRY_BYTES = 64 * 1024;

export interface BridgeOptions {
  runtime?: AgentRuntime;
  access?: AIAccess;
  port?: number;
  token?: string;
  /** Page origins allowed to connect, e.g. http://127.0.0.1:5180 (both 127.0.0.1 and localhost are added for each port). */
  origins?: string[];
  telemetry?: Telemetry;
  helloTimeoutMs?: number;
  heartbeatMs?: number;
  /** Keep a tab's turns alive for a brief interruption of its connection. */
  llmGraceMs?: number;
  log?: (line: string) => void;
  /** Packaged desktop app: serve its built renderer from the same loopback origin. */
  handleHttp?: (req: IncomingMessage, res: ServerResponse) => void;
}

interface Tab {
  turns: EditorTurns | null;
  socket: WebSocket;
  id: string;
  tab: string;
  alive: boolean;
}

export interface Bridge {
  readonly port: number;
  readonly token: string;
  readonly server: Server;
  /** Replace the allowed page origins (the e2e harness learns Vite's port after listening). */
  setOrigins(origins: string[]): void;
  tabs(): Array<{ id: string; tab: string }>;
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

const requestPath = (req: IncomingMessage) =>
  URL.parse(req.url ?? '/', 'http://127.0.0.1')?.pathname;

export async function createBridge(options: BridgeOptions = {}): Promise<Bridge> {
  const token = options.token ?? randomBytes(24).toString('base64url');
  const telemetry = options.telemetry;
  const helloTimeoutMs = options.helloTimeoutMs ?? 5000;
  const log = options.log ?? (() => {});
  let origins = expandOrigins(options.origins ?? []);
  const tabs = new Map<string, Tab>();
  const away = new Map<string, { turns: EditorTurns; timer: ReturnType<typeof setTimeout> }>();
  let nextTab = 1;
  const status = (): RuntimeStatus =>
    options.runtime?.status ?? { state: 'setup', fix: 'Choose an AI connection.' };

  const send = (socket: WebSocket, message: ServerMessage) => {
    if (socket.readyState === socket.OPEN) socket.send(JSON.stringify(message));
  };
  const unsubscribe = options.runtime?.onStatus(value => {
    for (const tab of tabs.values()) send(tab.socket, { t: 'status', status: value });
  });
  const originAllowed = (origin: string | undefined) => !!origin && origins.has(origin);
  // The page reads its per-launch token from its own origin with fetch().
  const server = createServer((req, res) => {
    const path = requestPath(req);
    if (path === undefined) {
      res.writeHead(400).end();
      return;
    }
    if (options.handleHttp && !isLoopbackHost(req.headers.host)) {
      options.handleHttp(req, res);
      return;
    }
    if (req.method === 'GET' && path === TOKEN_PATH) {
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
    if (options.handleHttp) {
      options.handleHttp(req, res);
      return;
    }
    res.writeHead(404, { 'content-type': 'text/plain' }).end('not found');
  });

  const wss = new WebSocketServer({ noServer: true, maxPayload: MAX_FRAME_BYTES });
  server.on('upgrade', (req: IncomingMessage, socket, head) => {
    if (requestPath(req) !== WS_PATH || !isLoopbackHost(req.headers.host)) {
      // Node has handed us the socket. Don't wait for the peer to close its half.
      socket.once('error', () => socket.destroy());
      socket.end('HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n', () => socket.destroy());
      return;
    }
    wss.handleUpgrade(req, socket, head, ws => {
      ws.on('error', error => log(`socket error: ${error.message}`));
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
      if (tab && tabs.get(tab.tab) !== tab) return;
      if (isBinary) {
        send(socket, { t: 'error', message: 'binary frames are not supported' });
        return;
      }
      const parsed = parseClientMessage(data.toString());
      if ('error' in parsed) {
        if (tab && parsed.request)
          send(socket, {
            t: 'llm.event',
            id: parsed.request,
            event: {
              kind: 'done',
              status: 'failed',
              ms: 0,
              error: { message: parsed.error, code: 'refused' },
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
        const previous = tabs.get(parsed.tab);
        const held = away.get(parsed.tab);
        if (held) {
          clearTimeout(held.timer);
          away.delete(parsed.tab);
        }
        const deliver = (message: ServerMessage) => send(socket, message);
        const turns =
          previous?.turns ??
          held?.turns ??
          (options.runtime
            ? new EditorTurns(options.runtime, options.access ?? null, deliver)
            : null);
        tab = { turns, socket, id: `t${nextTab++}`, tab: parsed.tab, alive: true };
        tabs.set(tab.tab, tab);
        previous?.socket.close(CLOSE.replaced, 'replaced by a newer connection');
        socket.on('pong', () => {
          if (tab) tab.alive = true;
        });
        send(socket, {
          t: 'welcome',
          protocol: PROTOCOL_VERSION,
          bridge: BRIDGE_VERSION,
          status: status(),
          running: turns?.requests ?? [],
        });
        turns?.attach(deliver);
        return;
      }
      handle(tab, parsed);
    });
    socket.on('close', () => {
      clearTimeout(helloTimer);
      if (!tab || tabs.get(tab.tab) !== tab) return;
      const { tab: name, turns } = tab;
      tabs.delete(name);
      if (!turns?.detach()) return;
      const timer = setTimeout(() => {
        away.delete(name);
        turns.close();
      }, options.llmGraceMs ?? 30_000);
      timer.unref();
      away.set(name, { turns, timer });
    });
  }

  function handle(tab: Tab, message: ClientMessage) {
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
        telemetry?.write('trace', { tab: tab.tab, ...message.record });
        return;
      }
      default: {
        const ref = 'id' in message ? message.id : undefined;
        const refused = () => {
          if (message.t === 'llm.start' || message.t === 'llm.steer') {
            send(tab.socket, {
              t: 'llm.event',
              id: message.id,
              event: {
                kind: 'done',
                status: 'failed',
                ms: 0,
                error: { message: 'AI is unavailable.', code: 'refused' },
              },
            });
          } else
            send(tab.socket, {
              t: 'error',
              message: 'The AI operation could not be completed.',
              ref,
            });
        };
        if (tab.turns) void tab.turns.handle(message).catch(refused);
        else refused();
      }
    }
  }

  const heartbeat = setInterval(() => {
    for (const t of tabs.values()) {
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

  return {
    port,
    token,
    server,
    setOrigins(next) {
      origins = expandOrigins(next);
    },
    tabs: () => [...tabs.values()].map(({ id, tab }) => ({ id, tab })),
    async close() {
      clearInterval(heartbeat);
      unsubscribe?.();
      for (const { turns, timer } of away.values()) {
        clearTimeout(timer);
        turns.close();
      }
      away.clear();
      for (const t of tabs.values()) t.turns?.close();
      await options.runtime?.stop();
      // closeAllConnections skips upgraded sockets, including those still waiting for hello.
      for (const socket of wss.clients) socket.terminate();
      tabs.clear();
      wss.close();
      // Connections still open (such as kept-alive requests) would hold the close forever.
      server.closeAllConnections();
      await new Promise<void>(resolve => server.close(() => resolve()));
    },
  };
}
