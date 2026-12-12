// One authenticated editor connection. Request IDs on the wire belong to this
// connection; internal IDs belong to the runtime across all editor windows.
import type { AiTimingLog } from './ai-timing.ts';
import { randomUUID } from 'node:crypto';
import type { AIAccess } from '../src/host/ai.ts';
import type { ClientMessage, ServerMessage } from './protocol.ts';
import { steerAfterTurn, type AgentRuntime, type TurnSink } from './runtime.ts';

type Request = Exclude<ClientMessage, { t: 'hello' | 'telemetry' | 'status.get' }>;

export class EditorTurns {
  private readonly running = new Map<string, string>();
  private closed = false;
  private readonly runtime: AgentRuntime;
  private readonly access: AIAccess | null;
  private readonly timing?: AiTimingLog;
  private readonly send: (message: ServerMessage) => void;

  constructor(
    runtime: AgentRuntime,
    access: AIAccess | null,
    send: (message: ServerMessage) => void,
    timing?: AiTimingLog,
  ) {
    this.runtime = runtime;
    this.access = access;
    this.send = send;
    this.timing = timing;
  }

  async handle(m: Request) {
    const runtime = this.runtime;
    if (m.t === 'llm.start') {
      if (this.running.has(m.id)) return;
      const key = randomUUID();
      this.running.set(m.id, key);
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
        const target = this.running.get(m.target);
        const sink = this.sink(m.id);
        if (!target) return steerAfterTurn(sink);
        runtime.steer({ ...m, id: randomUUID(), target }, sink);
        return;
      }
      case 'llm.stop': {
        const key = this.running.get(m.id);
        if (key) runtime.stopTurn(key);
        return;
      }
      case 'tool.result': {
        const key = this.running.get(m.id);
        if (key) runtime.toolResult(key, m.callId, m.output);
        return;
      }
      case 'llm.conversation':
        this.send({ t: 'conversation', id: m.id, lines: await runtime.conversation(m.thread) });
        return;
      case 'llm.forget':
        return runtime.forget(m.thread);
      case 'runtime.restart':
        return runtime.restart();
      case 'settings.get':
        this.send({ t: 'settings', id: m.id, info: await runtime.settings.info() });
        return;
      case 'settings.save':
        this.send({ t: 'settings', id: m.id, info: await runtime.settings.save(m.settings) });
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
    this.send({ t: 'access', id: m.id, info: await access.info() });
  }

  private sink(id: string): TurnSink {
    return {
      modelTiming: this.timing?.modelObserver(id),
      event: (event, agent) => {
        if (event.kind === 'done' && !agent) this.running.delete(id);
        if (event.kind === 'steered') {
          const internal = event.target;
          const target = [...this.running].find(([, key]) => key === internal)?.[0];
          if (target) event = { ...event, target };
        }
        if (!this.closed) this.send({ t: 'llm.event', id, event, agent });
      },
      call: (callId, tool, args, agent) => {
        if (!this.closed) this.send({ t: 'tool.call', id, callId, tool, args, agent });
      },
    };
  }

  close() {
    this.closed = true;
    for (const id of this.running.values()) this.runtime.stopTurn(id);
    this.running.clear();
  }
}
