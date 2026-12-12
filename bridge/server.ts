// Loopback server for the editor, work sandboxes and page telemetry.
// Trust model: a connection must come from den-kit's page's Origin and present
// the per-launch token in its first message within a few seconds; otherwise it
// is closed with a code that says why (see CLOSE in bridge/protocol.ts).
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
  type ClientMessage,
  type ServerMessage,
} from './protocol.ts';
import { EditorTurns } from './turns.ts';
import type { AgentRuntime } from './runtime.ts';
import type { AIAccess, RuntimeStatus } from '../src/host/ai.ts';
import { Telemetry } from './telemetry.ts';
import type { SandboxServer, SandboxWork } from '../desktop/sandbox.ts';

export const BRIDGE_VERSION = 'den-kit-bridge/1';
export const TOKEN_PATH = '/__kit/token';
export const SANDBOX_PATH = '/__kit/sandbox';
const MAX_TELEMETRY_BYTES = 64 * 1024;

export interface BridgeOptions {
  timing?: AiTimingLog;
  runtime?: AgentRuntime;
  access?: AIAccess;
  port?: number;
  token?: string;
  /** Page origins allowed to connect, e.g. http://127.0.0.1:5180 (both 127.0.0.1 and localhost are added for each port). */
  origins?: string[];
  telemetry?: Telemetry;
  helloTimeoutMs?: number;
  heartbeatMs?: number;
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

export async function createBridge(options: BridgeOptions = {}): Promise<Bridge> {
  const token = options.token ?? randomBytes(24).toString('base64url');
  const telemetry = options.telemetry;
  const helloTimeoutMs = options.helloTimeoutMs ?? 5000;
  const log = options.log ?? (() => {});
  let origins = expandOrigins(options.origins ?? []);
  const tabs = new Set<Tab>();
  let nextTab = 1;
  const status = (): RuntimeStatus =>
    options.runtime?.status ?? { state: 'setup', fix: 'Choose an AI connection.' };

  const send = (socket: WebSocket, message: ServerMessage) => {
    if (socket.readyState === socket.OPEN) {
      options.timing?.sent(message);
      socket.send(JSON.stringify(message));
    }
  };
  const unsubscribe = options.runtime?.onStatus(value => {
    for (const tab of tabs) send(tab.socket, { t: 'status', status: value });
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

  // The page reads its per-launch token from its own origin with fetch().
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
        const previous = [...tabs].find(other => other.tab === parsed.tab);
        if (previous) {
          tabs.delete(previous);
          previous.socket.close(CLOSE.replaced, 'replaced by a newer connection');
        }
        const turns = options.runtime
          ? new EditorTurns(
              options.runtime,
              options.access ?? null,
              message => send(socket, message),
              options.timing,
            )
          : null;
        tab = { turns, socket, id: `t${nextTab++}`, tab: parsed.tab, alive: true };
        tabs.add(tab);
        socket.on('pong', () => {
          if (tab) tab.alive = true;
        });
        send(socket, {
          t: 'welcome',
          protocol: PROTOCOL_VERSION,
          bridge: BRIDGE_VERSION,
          status: status(),
          running: [],
        });
        return;
      }
      handle(tab, parsed);
    });
    socket.on('close', () => {
      clearTimeout(helloTimer);
      if (tab) {
        tab.turns?.close();
        tabs.delete(tab);
      }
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

  return {
    port,
    token,
    server,
    setOrigins(next) {
      origins = expandOrigins(next);
    },
    tabs: () => [...tabs].map(({ id, tab }) => ({ id, tab })),
    async close() {
      clearInterval(heartbeat);
      unsubscribe?.();
      for (const t of tabs) t.turns?.close();
      await options.runtime?.stop();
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
