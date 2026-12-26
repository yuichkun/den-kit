import { utilityProcess } from 'electron';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import type { EngineSink, PlanToken } from '../bridge/pi/engine.ts';
import type { Engine } from '../bridge/pi/host.ts';
import type { Connection } from '../bridge/pi/providers.ts';
import type { TurnRequest, SteerRequest, TurnSink } from '../bridge/runtime.ts';
import type { AISettings, ConversationLine } from '../src/host/ai.ts';

type Command =
  | { t: 'close' }
  | { t: 'stop'; turn: string }
  | { t: 'steer'; request: SteerRequest }
  | { t: 'history' | 'forget'; thread: string };
export type WorkerRequest =
  | ({ rpc: string } & Command)
  | { t: 'start'; request: TurnRequest; connection: Connection; settings: AISettings }
  | { t: 'token'; key: string; result: PlanToken }
  | { t: 'result'; args: Parameters<Engine['result']> };
export type WorkerReply =
  | { t: 'token'; id: string; key: string; rejected?: string }
  | { t: 'event'; id: string; args: Parameters<TurnSink['event']> }
  | { t: 'call'; id: string; args: Parameters<TurnSink['call']> }
  | { t: 'answer'; rpc: string; lines: ConversationLine[] | null }
  | { t: 'failed'; rpc: string };

export function workerEngine(root: string, directory: string, crashed: () => void): Engine {
  const child = utilityProcess.fork(join(root, 'ai-worker.mjs'), [directory], {
    serviceName: 'den-kit AI',
    stdio: 'ignore',
    env: {},
  });
  const sinks = new Map<string, EngineSink>();
  const waits = new Map<
    string,
    { ok: (lines: ConversationLine[] | null) => void; fail: () => void }
  >();
  let closing = false,
    exited = false;
  child.on('message', (m: WorkerReply) => {
    if (m.t === 'token') {
      const access = sinks.get(m.id)?.planToken;
      const fail = { error: 'The connection is unavailable.' };
      const reply = (result: PlanToken) => {
        if (!exited)
          child.postMessage({
            t: 'token',
            key: m.key,
            result: sinks.get(m.id)?.planToken === access ? result : fail,
          } satisfies WorkerRequest);
      };
      if (access) void access(m.rejected).then(reply, () => reply(fail));
      else reply(fail);
      return;
    }
    if (m.t === 'call') {
      sinks.get(m.id)?.call(...m.args);
      return;
    }
    if (m.t === 'event') {
      sinks.get(m.id)?.event(...m.args);
      if ((m.args[0].kind === 'done' && !m.args[1]) || m.args[0].kind === 'steered')
        sinks.delete(m.id);
      return;
    }
    const wait = waits.get(m.rpc);
    if (!wait) return;
    waits.delete(m.rpc);
    if (m.t === 'answer') wait.ok(m.lines);
    else wait.fail();
  });
  child.once('exit', () => {
    exited = true;
    for (const waiter of waits.values()) waiter.fail();
    waits.clear();
    sinks.clear();
    if (!closing) crashed();
  });
  function ask(command: Command) {
    return new Promise<ConversationLine[] | null>((resolve, reject) => {
      if (exited) {
        reject(Error('AI process ended.'));
        return;
      }
      const rpc = randomUUID();
      waits.set(rpc, { ok: resolve, fail: () => reject(Error('AI operation failed.')) });
      child.postMessage({ ...command, rpc } satisfies WorkerRequest);
    });
  }
  return {
    start: (request, connection, settings, sink) => {
      sinks.set(request.id, sink);
      child.postMessage({ t: 'start', request, connection, settings } satisfies WorkerRequest);
    },
    steer: async (request, sink) => {
      sinks.set(request.id, sink);
      try {
        await ask({ t: 'steer', request });
      } finally {
        sinks.delete(request.id);
      }
    },
    result: (...args) => child.postMessage({ t: 'result', args } satisfies WorkerRequest),
    stop: async turn => {
      await ask({ t: 'stop', turn });
    },
    conversation: thread => ask({ t: 'history', thread }),
    forget: async thread => {
      await ask({ t: 'forget', thread });
    },
    close: async () => {
      if (exited) return;
      closing = true;
      const timeout = setTimeout(() => child.kill(), 3000);
      try {
        await ask({ t: 'close' });
      } finally {
        clearTimeout(timeout);
        child.kill();
      }
    },
  };
}
