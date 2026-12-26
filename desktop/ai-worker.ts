// The utility process speaks only to its parent. It receives the selected
// connection for a turn and opens conversations in the host's private directory.
import { randomUUID } from 'node:crypto';
import { ConversationEngine, type PlanToken } from '../bridge/pi/engine.ts';
import type { WorkerRequest, WorkerReply } from './ai-process.ts';
const engine = new ConversationEngine(process.argv[2]!);
const port = process.parentPort;
const send = (message: WorkerReply) => port.postMessage(message);
const tokens = new Map<string, (result: PlanToken) => void>();
function planToken(id: string, rejected?: string) {
  const key = randomUUID();
  return new Promise<PlanToken>(resolve => {
    tokens.set(key, resolve);
    send({ t: 'token', id, key, rejected });
  });
}
port.on('message', ({ data: m }: { data: WorkerRequest }) => {
  const sink = (id: string) => ({
    event: (...args: Parameters<import('../bridge/runtime.ts').TurnSink['event']>) =>
      send({ t: 'event', id, args }),
    call: (...args: Parameters<import('../bridge/runtime.ts').TurnSink['call']>) =>
      send({ t: 'call', id, args }),
  });
  async function handle() {
    switch (m.t) {
      case 'start':
        engine.start(m.request, m.connection, m.settings, {
          ...sink(m.request.id),
          planToken:
            m.connection.route === 'plan'
              ? rejected => planToken(m.request.id, rejected)
              : undefined,
        });
        return;
      case 'token':
        tokens.get(m.key)?.(m.result);
        tokens.delete(m.key);
        return;
      case 'steer':
        await engine.steer(m.request, sink(m.request.id));
        return;
      case 'stop':
        await engine.stop(m.turn);
        return;
      case 'result':
        engine.result(...m.args);
        return;
      case 'history':
        return engine.conversation(m.thread);
      case 'forget':
        await engine.forget(m.thread);
        return;
      case 'close':
        await engine.close();
        return;
    }
  }
  void handle()
    .then(lines => {
      if ('rpc' in m) send({ t: 'answer', rpc: m.rpc, lines: lines ?? null });
    })
    .catch(() => {
      if ('rpc' in m) send({ t: 'failed', rpc: m.rpc });
      else if (m.t === 'start')
        sink(m.request.id).event({
          kind: 'done',
          status: 'failed',
          ms: 0,
          error: { message: 'The request could not start.' },
        });
    });
});
