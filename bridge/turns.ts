// Request IDs on the wire belong to an authenticated editor tab across reconnects.
// Internal IDs belong to the runtime across all editor windows.
import { randomUUID } from 'node:crypto';
import type { AIAccess } from '../src/host/ai.ts';
import type { ClientMessage, ServerMessage } from './protocol.ts';
import { steerAfterTurn, type AgentRuntime, type TurnSink } from './runtime.ts';

type Request = Exclude<ClientMessage, { t: 'hello' | 'telemetry' | 'status.get' }>;

type Send = (message: ServerMessage) => void;
type Call = Extract<ServerMessage, { t: 'tool.call' }>;
interface Turn {
  key: string;
  /** Null once stopped. Never replay an edit the person has cancelled. */
  pending: Map<string, Call> | null;
}

export class EditorTurns {
  private readonly running = new Map<string, Turn>();
  private away?: { requests: string[]; events: ServerMessage[] };
  private closed = false;
  private readonly runtime: AgentRuntime;
  private readonly access: AIAccess | null;
  private send: Send;

  constructor(runtime: AgentRuntime, access: AIAccess | null, send: Send) {
    this.runtime = runtime;
    this.access = access;
    this.send = send;
  }

  /** Include requests that finished while away until the editor gets their final events. */
  get requests() {
    return this.away?.requests ?? [...this.running.keys()];
  }

  detach() {
    if (!this.running.size) {
      this.close();
      return false;
    }
    const events: ServerMessage[] = [];
    this.away = { requests: this.requests, events };
    this.send = message => {
      if (message.t !== 'llm.event') return;
      // A new work must receive its thread and start before the pending tools.
      // Only transient progress can be discarded, never a reply or state change.
      const { kind } = message.event;
      if (events.length >= 5000 && (kind === 'delta' || kind === 'activity' || kind === 'retrying'))
        return;
      events.push(message);
    };
    return true;
  }

  /** Send the welcome first. A tool's call ID lets the editor reuse its previous answer. */
  attach(send: Send) {
    this.send = send;
    for (const message of this.away?.events ?? []) send(message);
    this.away = undefined;
    for (const { pending } of this.running.values()) {
      if (!pending) continue;
      for (const [id, message] of pending) {
        if (message.deadline === undefined || message.deadline > Date.now()) send(message);
        else pending.delete(id);
      }
    }
  }

  async handle(m: Request) {
    const runtime = this.runtime;
    // Only turns survive a disconnect. One-off replies belong to the asking socket.
    const send = this.send;
    if (m.t === 'llm.start') {
      if (this.running.has(m.id)) return;
      const key = randomUUID();
      this.running.set(m.id, { key, pending: new Map() });
      const sink = this.sink(m.id);
      try {
        runtime.startTurn({ ...m, id: key }, sink);
      } catch {
        sink.event({
          kind: 'done',
          status: 'failed',
          ms: 0,
          error: { message: 'The request could not start.' },
        });
      }
      return;
    }
    switch (m.t) {
      case 'llm.steer': {
        const target = this.running.get(m.target)?.key;
        const sink = this.sink(m.id);
        if (!target) return steerAfterTurn(sink);
        runtime.steer({ ...m, id: randomUUID(), target }, sink);
        return;
      }
      case 'llm.stop': {
        const turn = this.running.get(m.id);
        if (turn?.pending) {
          turn.pending = null;
          runtime.stopTurn(turn.key);
        }
        return;
      }
      case 'tool.result': {
        const turn = this.running.get(m.id);
        if (turn?.pending?.delete(m.callId)) runtime.toolResult(turn.key, m.callId, m.output);
        return;
      }
      case 'llm.conversation':
        send({ t: 'conversation', id: m.id, lines: await runtime.conversation(m.thread) });
        return;
      case 'llm.forget':
        await runtime.forget(m.thread);
        if (m.id) this.send({ t: 'forgotten', id: m.id });
        return;
      case 'runtime.restart':
        await runtime.restart();
        send({ t: 'status', id: m.id, status: runtime.status });
        return;
      case 'settings.get':
        send({ t: 'settings', id: m.id, info: await runtime.settings.info() });
        return;
      case 'settings.save':
        send({ t: 'settings', id: m.id, info: await runtime.settings.save(m.settings) });
        return;
    }

    const access = this.access;
    if (!access) throw Error('Connections are configured outside the editor.');
    switch (m.t) {
      case 'access.turnOn':
        await access.turnOn(m.way);
        break;
      case 'access.remove':
        await access.remove(m.way);
        break;
      case 'access.cancel':
        await access.cancel(m.way);
        break;
      case 'access.use':
        await access.use(m.way);
        break;
      case 'access.openUsage':
        await access.openUsage(m.way);
        break;
      case 'access.reconnect':
        await access.reconnect();
        break;
    }
    send({ t: 'access', id: m.id, info: await access.info() });
  }

  private sink(id: string): TurnSink {
    return {
      event: (event, agent) => {
        if (event.kind === 'done' && !agent) this.running.delete(id);
        if (event.kind === 'steered') {
          const internal = event.target;
          const target = [...this.running].find(([, turn]) => turn.key === internal)?.[0];
          if (target) event = { ...event, target };
        }
        if (!this.closed) this.send({ t: 'llm.event', id, event, agent });
      },
      call: (callId, tool, args, agent, deadline) => {
        const pending = this.running.get(id)?.pending;
        if (!pending || (deadline !== undefined && deadline <= Date.now())) return;
        const message: Call = { t: 'tool.call', id, callId, tool, args, agent, deadline };
        pending.set(callId, message);
        this.send(message);
      },
    };
  }

  close() {
    this.closed = true;
    this.away = undefined;
    this.send = () => {};
    for (const { key, pending } of this.running.values()) if (pending) this.runtime.stopTurn(key);
    this.running.clear();
  }
}
