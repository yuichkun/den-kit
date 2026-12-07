// The web host's AI: the page of web/page.ts reaches the agent runtime on a server,
// because nothing that runs it or pays for it can live in a page. This server
// runs the AI bridge (bridge/server.ts) and Codex beside it on 127.0.0.1, as the
// development host does, and puts a gate in front of them for people on the
// internet. The page speaks the bridge's protocol (bridge/protocol.ts) to the
// gate, with an access code where the bridge's token goes; the gate relays to the
// bridge only what web/ai-gate.ts allows.
//
// The provider's key is in Codex's own store on the server (`vp run codex:login --
// --with-api-key`), never in a page. A ChatGPT sign-in is one person's own, so
// with one the gate keeps the AI off. The gate holds no work and records nothing
// people say: it logs a code's label, never the code.
//
// What the bridge leaves open, because it serves one person, the gate closes:
// - each code has its own tab ids and conversations, so nobody takes over or reads another's;
// - a request stops when its page goes away, so none runs unseen and uncounted;
// - what would act on everyone's AI (restarting Codex, its settings, telemetry) is dropped;
// - Codex's state reaches the page without the server's details.
//
// `vp run web:ai` runs it with the web host's files (web/server.ts) on one origin.
// KIT_WEB_ORIGIN, KIT_WEB_PORT and KIT_WEB_BIND are web/server.ts's;
// KIT_WEB_AI_ACCESS names the access file (default .web-ai/access.json; `vp run
// web:ai-codes` makes it), read again whenever it changes, and the counts are kept
// beside it in usage.json.
import { existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { dirname, join, resolve } from 'node:path';
import type { Duplex } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { WebSocket, WebSocketServer } from 'ws';
import {
  CLOSE,
  MAX_FRAME_BYTES,
  PROTOCOL_VERSION,
  WS_PATH,
  parseClientMessage,
  type BridgeStatus,
  type ClientMessage,
  type LlmError,
  type ServerMessage,
} from '../bridge/protocol.ts';
import { Gate, parseAccess, type GateState, type Refusal } from './ai-gate.ts';

/** Where the page asks whether this server has an AI (web/ai.ts). */
export const AI_PATH = '/__kit/ai';
/** The origin the gate names to the bridge. */
export const GATE_ORIGIN = 'http://127.0.0.1';
const GATE_VERSION = 'den-kit-web-ai/1';

const REFUSALS: Record<Refusal, string> = {
  closed: 'The AI is closed.',
  limit: 'The limit for this access code was reached.',
  busy: 'This access code already runs a request.',
};
const refusal = (code: Refusal): LlmError => ({ message: REFUSALS[code], code });

export interface WebAIOptions {
  /** The address people open (https://kit.example): the only origin whose pages may connect. */
  origin: string;
  /** The bridge on 127.0.0.1, which allows GATE_ORIGIN. */
  bridge: { port: number; token: string };
  gate: Gate;
  /** False keeps the AI off whatever the access file says (a sign-in that must not be shared). */
  usable?: () => boolean;
  log?: (line: string) => void;
  helloTimeoutMs?: number;
  /** Sockets open at once, and for one code. */
  maxSockets?: number;
  maxSocketsPerCode?: number;
  /** Messages one socket may send in ten seconds. */
  maxMessages?: number;
}
export interface WebAI {
  /** Answers GET AI_PATH; false for any other request. */
  handle(req: IncomingMessage, res: ServerResponse): boolean;
  /** Takes the upgrade at WS_PATH; false for any other. */
  upgrade(req: IncomingMessage, socket: Duplex, head: Buffer): boolean;
  /** The access file changed: people who lost access, or whose AI opened or closed, connect again. */
  refresh(): void;
  close(): void;
}

interface Connection {
  socket: WebSocket;
  person: string;
  label: string;
  /** The bridge's side; null while the AI is closed. */
  upstream: WebSocket | null;
  /** Messages for the bridge, until its socket opens. */
  waiting: string[];
  running: Set<string>;
  /** Requests stopped for a limit: their end says so. */
  limited: Set<string>;
  /** Requests whose conversation was not the person's: they began a new one. */
  fresh: Set<string>;
  open: boolean;
  times: number[];
  /** Names this connection's requests among the person's. */
  n: number;
}

/** Codex's state for a page on the internet: whether requests can run, never why not. */
function publicStatus(status: BridgeStatus | null, usedPercent: number): BridgeStatus {
  const c = status?.codex;
  return {
    codex: {
      state: c?.state === 'ok' || c?.state === 'starting' ? c.state : 'off',
      ...(c?.state === 'ok' && c.model ? { model: c.model } : {}),
      ...(c?.images !== undefined ? { images: c.images } : {}),
      rateLimit: { usedPercent, resetsAt: null },
    },
  };
}

/** The path a request asks for; null for a target that is no URL, which is nothing of the gate's. */
function pathOf(req: IncomingMessage): string | null {
  try {
    return new URL(req.url ?? '/', GATE_ORIGIN).pathname;
  } catch {
    return null;
  }
}

export function webAI(options: WebAIOptions): WebAI {
  const { gate } = options;
  const origin = new URL(options.origin).origin;
  const host = new URL(options.origin).host;
  const log = options.log ?? (() => {});
  const usable = () => options.usable?.() !== false;
  const isOpen = () => usable() && gate.isOpen();
  const connections = new Set<Connection>();
  let sockets = 0;
  const wss = new WebSocketServer({ noServer: true, maxPayload: MAX_FRAME_BYTES });
  const send = (socket: WebSocket, message: ServerMessage) => {
    if (socket.readyState === socket.OPEN) socket.send(JSON.stringify(message));
  };
  const key = (c: Connection, id: string) => `${c.n}:${id}`;
  let opened = 0;
  /** Codex's state as the bridge last reported it. */
  let last: BridgeStatus | null = null;

  function accept(socket: WebSocket) {
    sockets++;
    let c: Connection | null = null;
    const helloTimer = setTimeout(() => {
      if (!c) socket.close(CLOSE.helloTimeout, 'no hello');
    }, options.helloTimeoutMs ?? 5000);
    socket.on('close', () => {
      sockets--;
      clearTimeout(helloTimer);
      if (!c) return;
      connections.delete(c);
      // Its requests stop, and stay counted until the bridge says they ended.
      for (const id of c.running) toBridge(c, { t: 'llm.stop', id });
      if (c.running.size) setTimeout(() => c?.upstream?.close(), 15_000).unref();
      else c.upstream?.close();
    });
    socket.on('error', error => log(`socket error: ${error.message}`));
    socket.on('message', (data, isBinary) => {
      if (isBinary) {
        socket.close(1003, 'text only');
        return;
      }
      const parsed = parseClientMessage(data.toString());
      if ('error' in parsed) {
        send(socket, { t: 'error', message: parsed.error });
        return;
      }
      if (c) {
        const now = Date.now();
        c.times = c.times.filter(t => now - t < 10_000);
        c.times.push(now);
        if (c.times.length > (options.maxMessages ?? 600)) {
          socket.close(1008, 'too many messages');
          return;
        }
        fromPage(c, parsed);
        return;
      }
      if (parsed.t !== 'hello') {
        socket.close(CLOSE.protocol, 'hello first');
        return;
      }
      if (parsed.protocol !== PROTOCOL_VERSION) {
        send(socket, { t: 'error', message: `protocol ${parsed.protocol} is not supported` });
        socket.close(CLOSE.protocol, 'protocol mismatch');
        return;
      }
      const person = gate.admit(parsed.token);
      if (!person) {
        // A wrong code is answered slowly, so guessing codes is slower still.
        clearTimeout(helloTimer);
        setTimeout(() => socket.close(CLOSE.badToken, 'unknown code'), 400).unref();
        return;
      }
      let own = 0;
      for (const other of connections) if (other.person === person.id) own++;
      if (own >= (options.maxSocketsPerCode ?? 6)) {
        socket.close(1013, 'too many pages');
        return;
      }
      clearTimeout(helloTimer);
      c = {
        socket,
        person: person.id,
        label: person.label,
        upstream: null,
        waiting: [],
        running: new Set(),
        limited: new Set(),
        fresh: new Set(),
        open: isOpen(),
        times: [],
        n: ++opened,
      };
      connections.add(c);
      if (!c.open) {
        send(socket, {
          t: 'welcome',
          protocol: PROTOCOL_VERSION,
          bridge: GATE_VERSION,
          status: publicStatus(null, gate.usedPercent(c.person)),
          running: [],
        });
        return;
      }
      connect(c, parsed.tab);
    });
  }

  /** Open the person's side of the bridge, under a tab id nobody else can name. */
  function connect(c: Connection, tab: string) {
    const upstream = new WebSocket(`ws://127.0.0.1:${options.bridge.port}${WS_PATH}`, {
      origin: GATE_ORIGIN,
      maxPayload: MAX_FRAME_BYTES,
    });
    c.upstream = upstream;
    upstream.on('open', () => {
      upstream.send(
        JSON.stringify({
          t: 'hello',
          protocol: PROTOCOL_VERSION,
          token: options.bridge.token,
          tab: `${c.person}.${tab}`.slice(0, 64),
        } satisfies ClientMessage),
      );
      for (const m of c.waiting.splice(0)) upstream.send(m);
    });
    upstream.on('message', data => {
      let message: ServerMessage;
      try {
        message = JSON.parse(data.toString()) as ServerMessage;
      } catch {
        return;
      }
      fromBridge(c, message);
    });
    upstream.on('error', error => log(`bridge socket error: ${error.message}`));
    upstream.on('close', () => {
      for (const id of c.running) gate.end(c.person, key(c, id));
      c.running.clear();
      // The page connects again by itself.
      c.socket.close(1012, 'AI restarting');
    });
  }
  const toBridge = (c: Connection, message: ClientMessage) => {
    const text = JSON.stringify(message);
    if (c.upstream?.readyState === WebSocket.OPEN) c.upstream.send(text);
    // The bridge's socket opens within moments: what a page sends before that is kept only up to one frame's size.
    else if (c.upstream && c.waiting.reduce((n, m) => n + m.length, text.length) <= MAX_FRAME_BYTES)
      c.waiting.push(text);
  };
  const failed = (c: Connection, id: string, why: Refusal) =>
    send(c.socket, {
      t: 'llm.event',
      id,
      event: { kind: 'done', status: 'failed', error: refusal(why), ms: 0 },
    });

  function fromPage(c: Connection, message: ClientMessage) {
    switch (message.t) {
      case 'hello':
        send(c.socket, { t: 'error', message: 'already said hello' });
        return;
      // These would act on everyone's AI, or record what one person does.
      case 'codex.retry':
      case 'telemetry':
        return;
      case 'settings.get':
      case 'settings.save':
        send(c.socket, { t: 'error', message: 'Settings are not offered here.', ref: message.id });
        return;
      case 'llm.start': {
        const why = usable() ? gate.begin(c.person, key(c, message.id)) : 'closed';
        if (why) {
          failed(c, message.id, why);
          return;
        }
        c.running.add(message.id);
        if (message.thread && !gate.owns(c.person, message.thread)) {
          c.fresh.add(message.id);
          const rest = { ...message };
          delete rest.thread;
          toBridge(c, rest);
        } else toBridge(c, message);
        return;
      }
      case 'llm.steer':
        // Its answer comes under its own id: one that names a running request would end that request here.
        if (c.running.has(message.id))
          send(c.socket, { t: 'error', message: 'That id names a running request.' });
        else toBridge(c, message);
        return;
      case 'llm.conversation':
        if (gate.owns(c.person, message.thread)) toBridge(c, message);
        else send(c.socket, { t: 'conversation', id: message.id, lines: null });
        return;
      case 'llm.forget':
        if (gate.owns(c.person, message.thread)) toBridge(c, message);
        return;
      default:
        toBridge(c, message);
    }
  }

  function fromBridge(c: Connection, message: ServerMessage) {
    const status = (s: BridgeStatus) => publicStatus((last = s), gate.usedPercent(c.person));
    switch (message.t) {
      case 'welcome':
        for (const id of message.running ?? []) {
          c.running.add(id);
          gate.resume(c.person, key(c, id));
        }
        send(c.socket, { ...message, bridge: GATE_VERSION, status: status(message.status) });
        return;
      case 'status':
        send(c.socket, { ...message, status: status(message.status) });
        return;
      case 'llm.event': {
        let event = message.event;
        const own = !message.agent;
        if (event.kind === 'thread' && own) {
          gate.own(c.person, event.thread);
          if (c.fresh.delete(message.id)) event = { ...event, fresh: true };
        }
        if (
          event.kind === 'usage' &&
          c.running.has(message.id) &&
          !gate.usage(
            c.person,
            key(c, message.id),
            message.agent ?? '',
            event.total.total,
            event.last.total,
          ) &&
          !c.limited.has(message.id)
        ) {
          c.limited.add(message.id);
          log(`${c.label}: stopped at a limit`);
          toBridge(c, { t: 'llm.stop', id: message.id });
        }
        if (event.kind === 'done' && own) {
          c.running.delete(message.id);
          c.fresh.delete(message.id);
          gate.end(c.person, key(c, message.id));
          if (!c.running.size && !connections.has(c)) c.upstream?.close();
          if (c.limited.delete(message.id) && event.status !== 'completed')
            event = { ...event, status: 'failed', error: refusal('limit') };
          // The person sees how much of their share is left.
          send(c.socket, { t: 'status', status: publicStatus(last, gate.usedPercent(c.person)) });
          send(c.socket, { ...message, event });
          return;
        }
        send(c.socket, { ...message, event });
        return;
      }
      default:
        send(c.socket, message);
    }
  }

  return {
    handle(req, res) {
      if (pathOf(req) !== AI_PATH) return false;
      if (req.headers.host !== host || req.method !== 'GET') {
        res.writeHead(403).end();
        return true;
      }
      res
        .writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' })
        .end(JSON.stringify({ protocol: PROTOCOL_VERSION }));
      return true;
    },
    upgrade(req, socket, head) {
      if (pathOf(req) !== WS_PATH) return false;
      if (req.headers.host !== host || sockets >= (options.maxSockets ?? 400)) {
        socket.end('HTTP/1.1 503 Service Unavailable\r\n\r\n');
        return true;
      }
      wss.handleUpgrade(req, socket, head, ws => {
        if (req.headers.origin !== origin) {
          ws.close(CLOSE.badOrigin, 'origin not allowed');
          return;
        }
        accept(ws);
      });
      return true;
    },
    refresh() {
      const open = isOpen();
      for (const c of connections) {
        const admitted = gate.admitted(c.person);
        if (admitted && c.open === open) continue;
        for (const id of c.running) toBridge(c, { t: 'llm.stop', id });
        log(`${c.label}: ${admitted ? (open ? 'opened' : 'closed') : 'access removed'}`);
        c.socket.close(admitted ? 1012 : CLOSE.badToken, admitted ? 'AI changed' : 'unknown code');
      }
    },
    close() {
      for (const c of connections) c.socket.terminate();
      wss.close();
    },
  };
}

/** The access file, read again when it changes, and the counts saved beside it. */
export function accessFile(path: string, log: (line: string) => void) {
  const usage = join(dirname(path), 'usage.json');
  const read = () => parseAccess(readFileSync(path, 'utf8'));
  const state = existsSync(usage)
    ? (JSON.parse(readFileSync(usage, 'utf8')) as GateState)
    : undefined;
  const gate = new Gate(read(), state);
  let changed = statSync(path).mtimeMs;
  let dirty = false;
  gate.onChange = () => {
    dirty = true;
  };
  const save = () => {
    if (!dirty) return;
    dirty = false;
    writeFileSync(`${usage}.tmp`, JSON.stringify(gate.state()));
    renameSync(`${usage}.tmp`, usage);
  };
  return {
    gate,
    save,
    /** True when the file changed and was read; a file that cannot be read keeps the rules as they were. */
    reload() {
      let at: number;
      try {
        at = statSync(path).mtimeMs;
        if (at === changed) return false;
        changed = at;
        gate.setAccess(read());
        return true;
      } catch (error) {
        log(`access file not read: ${error instanceof Error ? error.message : String(error)}`);
        return false;
      }
    },
  };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { createBridge } = await import('../bridge/server.ts');
  const { CodexClient } = await import('../bridge/codex/client.ts');
  const { webServer } = await import('./server.ts');
  const root = fileURLToPath(new URL('..', import.meta.url));
  const log = (line: string) => console.log(`[web-ai] ${line}`);
  const origin = new URL(process.env.KIT_WEB_ORIGIN ?? 'http://127.0.0.1:5190').origin;
  const port = Number(
    process.env.KIT_WEB_PORT ?? (new URL(origin).port || (origin.startsWith('https:') ? 443 : 80)),
  );
  const path = resolve(process.env.KIT_WEB_AI_ACCESS ?? join(root, '.web-ai', 'access.json'));
  if (!existsSync(path)) {
    console.error(`No access file at ${path}. Make one with \`vp run web:ai-codes\`.`);
    process.exit(1);
  }
  mkdirSync(dirname(path), { recursive: true });
  const access = accessFile(path, log);
  const codex = new CodexClient({
    kitRoot: root,
    model: process.env.KIT_CODEX_MODEL,
    effort: process.env.KIT_CODEX_EFFORT,
    // The gate counts the requests running at once, by the access file as it is now.
    maxTurns: Infinity,
    log,
  });
  const bridge = await createBridge({ origins: [GATE_ORIGIN], codex, log });
  const ai = webAI({
    origin,
    bridge,
    gate: access.gate,
    usable: () => !codex.chatGPTSignedIn,
    log,
  });
  const files = webServer(join(root, 'dist'), origin);
  const server = createServer((req, res) => {
    if (!ai.handle(req, res)) files(req, res);
  });
  server.on('upgrade', (req, socket, head) => {
    if (!ai.upgrade(req, socket, head)) socket.end('HTTP/1.1 404 Not Found\r\n\r\n');
  });
  codex.onStatus(s => {
    log(
      codex.chatGPTSignedIn
        ? 'AI off: Codex is signed in with ChatGPT, which is one person’s own. Sign out and use an API key.'
        : `Codex: ${s.state}${s.model ? ` (${s.model})` : ''}`,
    );
    ai.refresh();
  });
  setInterval(() => {
    access.reload();
    // Also when nothing was read: the time the AI closes may have come.
    ai.refresh();
    access.save();
  }, 2000);
  server.listen(port, process.env.KIT_WEB_BIND ?? '127.0.0.1', () => {
    log(`den-kit with AI → ${origin}/ (listening on port ${port}); access file ${path}`);
    void codex.start();
  });
  const stop = async () => {
    ai.close();
    access.save();
    await bridge.close();
    process.exit(0);
  };
  process.on('SIGINT', () => void stop());
  process.on('SIGTERM', () => void stop());
}
