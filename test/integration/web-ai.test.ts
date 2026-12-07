// The web host's AI below the browser: pages on the internet (WebSocket clients)
// ↔ the gate (web/ai-server.ts) ↔ the bridge ↔ CodexClient ↔ the fake app-server.
import { createServer } from 'node:http';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vite-plus/test';
import { createBridge } from '../../bridge/server.ts';
import { CLOSE, PROTOCOL_VERSION, WS_PATH, type LlmEvent } from '../../bridge/protocol.ts';
import { AI_PATH, GATE_ORIGIN, accessFile, webAI } from '../../web/ai-server.ts';
import { codeHash } from '../../web/ai-gate.ts';
import type { TestSocket } from '../helpers/ws-client.ts';
import { fakeCodex } from '../helpers/fake-codex.ts';

const ORIGIN = 'https://kit.example';
const ANA = 'ANAA-0000-0000-0001';
const BEN = 'BENN-0000-0000-0002';
const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()!();
});

async function setup(
  options: {
    limits?: Record<string, number>;
    open?: boolean;
    usable?: () => boolean;
    signedIn?: boolean;
  } = {},
) {
  const dir = mkdtempSync(join(tmpdir(), 'den-kit-web-ai-'));
  const path = join(dir, 'access.json');
  const write = (over: Record<string, unknown> = {}) =>
    writeFileSync(
      path,
      JSON.stringify({
        open: options.open ?? true,
        limits: {
          requests: 20,
          tokens: 100_000,
          totalTokens: 1_000_000,
          turns: 8,
          ...options.limits,
        },
        codes: { [codeHash(ANA)]: 'ana', [codeHash(BEN)]: 'ben' },
        ...over,
      }),
    );
  write();
  const logs: string[] = [];
  const access = accessFile(path, line => logs.push(line));
  const fake = fakeCodex({ signedIn: options.signedIn, client: { maxTurns: Infinity } });
  const bridge = await createBridge({ origins: [GATE_ORIGIN], codex: fake.client });
  const ai = webAI({
    origin: ORIGIN,
    bridge,
    gate: access.gate,
    usable: options.usable,
    log: line => logs.push(line),
    helloTimeoutMs: 300,
    maxSocketsPerCode: 2,
  });
  const server = createServer((req, res) => {
    if (!ai.handle(req, res)) res.writeHead(404).end();
  });
  server.on('upgrade', (req, socket, head) => {
    if (!ai.upgrade(req, socket, head)) socket.destroy();
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as { port: number }).port;
  cleanups.push(async () => {
    ai.close();
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
    await bridge.close();
    await fake.cleanup();
    rmSync(dir, { recursive: true, force: true });
  });
  await fake.client.start();
  /** A page: the proxy that ends TLS passes its requests on with the public host. */
  const page = async (code: string, tab = 'tab1', origin = ORIGIN) => {
    const s = await connectAs(port, origin);
    s.send({ t: 'hello', protocol: PROTOCOL_VERSION, token: code, tab });
    return s;
  };
  return { access, ai, bridge, fake, logs, page, path, port, write, dir };
}
async function connectAs(port: number, origin: string, host = 'kit.example') {
  const { WebSocket } = await import('ws');
  // A page behind the proxy that ends TLS arrives with the public host.
  const ws = new WebSocket(`ws://127.0.0.1:${port}${WS_PATH}`, { origin, headers: { host } });
  ws.on('error', () => {});
  return wrap(ws);
}
/** test/helpers/ws-client.ts's socket around one that is already being opened. */
function wrap(ws: import('ws').WebSocket): Promise<TestSocket> {
  const queue: unknown[] = [];
  const waiters: Array<(m: unknown) => void> = [];
  ws.on('message', data => {
    const m = JSON.parse(data.toString());
    const w = waiters.shift();
    if (w) w(m);
    else queue.push(m);
  });
  const closed = new Promise<{ code: number; reason: string }>(resolve =>
    ws.on('close', (code, reason) => resolve({ code, reason: reason.toString() })),
  );
  const socket = {
    ws,
    closed,
    send: (message: unknown) => ws.send(JSON.stringify(message)),
    next: (timeoutMs = 5000) =>
      queue.length
        ? Promise.resolve(queue.shift())
        : new Promise((resolve, reject) => {
            const t = setTimeout(() => reject(new Error('no message within timeout')), timeoutMs);
            waiters.push(m => {
              clearTimeout(t);
              resolve(m);
            });
          }),
    async nextOf(t: string, timeoutMs = 5000) {
      const end = Date.now() + timeoutMs;
      for (;;) {
        const m = (await socket.next(Math.max(1, end - Date.now()))) as { t: string };
        if (m.t === t) return m;
      }
    },
  } as unknown as TestSocket;
  return new Promise((resolve, reject) => {
    ws.once('open', () => resolve(socket));
    ws.once('unexpected-response', (_req, res) => reject(new Error(`HTTP ${res.statusCode}`)));
  });
}
const start = (s: TestSocket, id: string, text: string, thread?: string) =>
  s.send({ t: 'llm.start', id, text, thread, instructions: 'You edit a synth patch.' });
/** A request's events up to its end, answering every tool call. */
async function run(s: TestSocket, id: string) {
  const events: LlmEvent[] = [];
  const statuses: Array<{ codex: Record<string, unknown> }> = [];
  for (;;) {
    const m = await s.next(15000);
    if (m.t === 'tool.call')
      s.send({ t: 'tool.result', id, callId: m.callId, output: { success: true, text: '{}' } });
    if (m.t === 'status') statuses.push(m.status as never);
    if (m.t !== 'llm.event' || m.id !== id) continue;
    events.push(m.event);
    if (m.event.kind === 'done' && !m.agent) {
      const done = m.event;
      const thread = events.find(e => e.kind === 'thread');
      return { events, done, statuses, thread: thread?.kind === 'thread' ? thread : undefined };
    }
  }
}

describe('who gets in', () => {
  it('tells a page that the server has an AI, at its own address only', async () => {
    const { port } = await setup();
    const { request } = await import('node:http');
    const get = (host: string) =>
      new Promise<number>(resolve =>
        request({ hostname: '127.0.0.1', port, path: AI_PATH, headers: { Host: host } }, res => {
          res.resume();
          resolve(res.statusCode!);
        }).end(),
      );
    expect(await get('kit.example')).toBe(200);
    expect(await get('evil.example')).toBe(403);
  });

  it('leaves a request whose target is no URL to the rest of the server', async () => {
    const { ai } = await setup();
    const req = { url: 'http://[', method: 'GET', headers: { host: 'kit.example' } };
    expect(ai.handle(req as never, {} as never)).toBe(false);
    expect(ai.upgrade(req as never, {} as never, Buffer.alloc(0))).toBe(false);
  });

  it('refuses another site, another host name, an unknown code and a silent socket', async () => {
    const { page, port, bridge } = await setup();
    expect((await (await page(ANA, 'tab1', 'https://evil.example')).closed).code).toBe(
      CLOSE.badOrigin,
    );
    await expect(connectAs(port, ORIGIN, 'evil.example')).rejects.toThrow('HTTP 503');
    expect((await (await page('NOPE-0000-0000-0000')).closed).code).toBe(CLOSE.badToken);
    // The bridge's own token opens nothing here.
    expect((await (await page(bridge.token)).closed).code).toBe(CLOSE.badToken);
    expect((await (await connectAs(port, ORIGIN)).closed).code).toBe(CLOSE.helloTimeout);
    const first = await connectAs(port, ORIGIN);
    first.send({ t: 'llm.start', id: 'r1', text: 'hi', instructions: '' });
    expect((await first.closed).code).toBe(CLOSE.protocol);
  });

  it('opens only so many pages for one code', async () => {
    const { page } = await setup();
    await (await page(ANA, 'a')).nextOf('welcome');
    await (await page(ANA, 'b')).nextOf('welcome');
    expect((await (await page(ANA, 'c')).closed).code).toBe(1013);
    await (await page(BEN, 'a')).nextOf('welcome');
  });
});

describe('a request through the gate', () => {
  it('reaches Codex and comes back, with the server’s details left out of the status', async () => {
    const { page, fake } = await setup();
    const s = await page(ANA);
    const welcome = await s.nextOf('welcome');
    expect(welcome.bridge).toBe('den-kit-web-ai/1');
    expect(Object.keys(welcome.status.codex).sort()).toEqual(
      ['images', 'model', 'rateLimit', 'state'].filter(k => k in welcome.status.codex),
    );
    expect(welcome.status.codex.state).toBe('ok');
    start(s, 'r1', 'explain this');
    const { done, statuses } = await run(s, 'r1');
    expect(done.status).toBe('completed');
    // The person sees how much of their share is used: 1 of 20 requests.
    expect(statuses.at(-1)?.codex.rateLimit).toEqual({ usedPercent: 5, resetsAt: null });
    expect(fake.violations()).toEqual([]);
  });

  it('keeps each code to its own pages and conversations', async () => {
    const { page } = await setup();
    const ana = await page(ANA, 'same');
    await ana.nextOf('welcome');
    start(ana, 'r1', 'explain this');
    const first = await run(ana, 'r1');
    expect(first.thread?.fresh).toBe(false);
    // Ben names Ana's tab: Ana's socket stays, and Ben is welcomed with nothing of hers running.
    const ben = await page(BEN, 'same');
    expect((await ben.nextOf('welcome')).running).toEqual([]);
    expect(ana.ws.readyState).toBe(ana.ws.OPEN);
    // Ben asks for Ana's conversation: he cannot read it, and a request in it begins a new one.
    ben.send({ t: 'llm.conversation', id: 'c1', thread: first.thread!.thread });
    expect((await ben.nextOf('conversation')).lines).toBeNull();
    start(ben, 'r1', 'explain this', first.thread!.thread);
    const other = await run(ben, 'r1');
    expect(other.thread).toMatchObject({ fresh: true });
    expect(other.thread!.thread).not.toBe(first.thread!.thread);
    // Ana reads hers and goes on with it.
    ana.send({ t: 'llm.conversation', id: 'c2', thread: first.thread!.thread });
    expect((await ana.nextOf('conversation')).lines?.length).toBeGreaterThan(0);
    start(ana, 'r2', 'explain this', first.thread!.thread);
    const second = await run(ana, 'r2');
    expect(second.done.status).toBe('completed');
    expect(second.thread?.fresh ?? false).toBe(false);
  });

  it('drops what would act on everyone’s AI', async () => {
    const { page, fake } = await setup();
    const s = await page(ANA);
    await s.nextOf('welcome');
    const restarts = fake.sent('initialize').length;
    s.send({ t: 'codex.retry' });
    s.send({ t: 'telemetry', record: { a: 1 } });
    s.send({ t: 'settings.save', id: 's1', settings: { model: 'x', effort: 'low', speed: '' } });
    expect(await s.nextOf('error')).toMatchObject({ ref: 's1' });
    start(s, 'r1', 'explain this');
    expect((await run(s, 'r1')).done.status).toBe('completed');
    expect(fake.sent('initialize').length).toBe(restarts);
  });
});

describe('limits', () => {
  it('runs one request at a time for a code, and refuses the one past its count', async () => {
    const { page } = await setup({ limits: { requests: 2 } });
    const s = await page(ANA);
    await s.nextOf('welcome');
    start(s, 'r1', 'slow');
    start(s, 'r2', 'explain this');
    const busy = await s.nextOf('llm.event');
    expect(busy).toMatchObject({ id: 'r2', event: { status: 'failed', error: { code: 'busy' } } });
    s.send({ t: 'llm.stop', id: 'r1' });
    expect((await run(s, 'r1')).done.status).toBe('interrupted');
    start(s, 'r3', 'explain this');
    expect((await run(s, 'r3')).done.status).toBe('completed');
    start(s, 'r4', 'explain this');
    expect((await run(s, 'r4')).done).toMatchObject({ status: 'failed', error: { code: 'limit' } });
    // Another code still has its own share.
    const ben = await page(BEN);
    await ben.nextOf('welcome');
    start(ben, 'r1', 'explain this');
    expect((await run(ben, 'r1')).done.status).toBe('completed');
  });

  it('keeps a request running, and counted, when a steer names its id', async () => {
    const { page } = await setup();
    const s = await page(ANA);
    await s.nextOf('welcome');
    start(s, 'r1', 'slow');
    await s.nextOf('tool.call');
    s.send({ t: 'llm.steer', id: 'r1', target: 'nothing', text: 'x' });
    expect(await s.nextOf('error')).toMatchObject({ message: 'That id names a running request.' });
    start(s, 'r2', 'explain this');
    expect(await s.nextOf('llm.event')).toMatchObject({
      id: 'r2',
      event: { status: 'failed', error: { code: 'busy' } },
    });
    s.send({ t: 'llm.stop', id: 'r1' });
  });

  it('stops a request whose page goes away, and counts it until it has stopped', async () => {
    const { page, fake, access } = await setup({ limits: { turns: 1 } });
    const s = await page(ANA, 'one');
    await s.nextOf('welcome');
    start(s, 'r1', 'slow');
    await s.nextOf('tool.call');
    s.ws.close();
    await s.closed;
    // Under another tab id, and for another code, the request still counts while it runs.
    if (fake.client.busy) expect(access.gate.begin('someone', 'x')).toBe('busy');
    // It ends long before the bridge would give up on the page (30 s).
    await expect.poll(() => fake.client.busy, { timeout: 5000 }).toBe(false);
    const again = await page(ANA, 'two');
    expect((await again.nextOf('welcome')).running).toEqual([]);
    await expect
      .poll(async () => {
        start(again, `r${Math.random()}`, 'explain this');
        return (await again.nextOf('llm.event')).event.kind;
      })
      .not.toBe('done');
  });

  it('counts the tokens Codex reports, refuses the next request at the limit, and keeps the count', async () => {
    const { page, access, path } = await setup({ limits: { tokens: 1000 } });
    const s = await page(ANA);
    await s.nextOf('welcome');
    start(s, 'r1', 'count my tokens');
    expect((await run(s, 'r1')).events.some(e => e.kind === 'usage')).toBe(true);
    const used = Object.values(access.gate.state().people)[0]!.tokens;
    expect(used).toBeGreaterThanOrEqual(1000);
    start(s, 'r2', 'explain this');
    expect((await run(s, 'r2')).done).toMatchObject({ status: 'failed', error: { code: 'limit' } });
    access.save();
    expect(Object.values(accessFile(path, () => {}).gate.state().people)[0]!.tokens).toBe(used);
  });

  it('stops a running request that passes the limit', async () => {
    const { page, logs } = await setup({ limits: { tokens: 1000 } });
    const s = await page(ANA);
    await s.nextOf('welcome');
    // The first count is over the limit while the request still runs.
    start(s, 'r1', 'count my tokens');
    const { done } = await run(s, 'r1');
    if (done.status !== 'completed')
      expect(done).toMatchObject({ status: 'failed', error: { code: 'limit' } });
    expect(logs).toContain('ana: stopped at a limit');
    expect(logs.join('\n')).not.toContain(ANA);
  });
});

describe('stopping', () => {
  it('takes one code’s access away while others go on', async () => {
    const { page, write, access, ai } = await setup();
    const ana = await page(ANA);
    const ben = await page(BEN);
    await ana.nextOf('welcome');
    await ben.nextOf('welcome');
    start(ana, 'r1', 'slow');
    await ana.nextOf('tool.call');
    await new Promise(r => setTimeout(r, 20));
    write({ codes: { [codeHash(BEN)]: 'ben' } });
    expect(access.reload()).toBe(true);
    ai.refresh();
    expect((await ana.closed).code).toBe(CLOSE.badToken);
    expect((await (await page(ANA)).closed).code).toBe(CLOSE.badToken);
    start(ben, 'r1', 'explain this');
    expect((await run(ben, 'r1')).done.status).toBe('completed');
  });

  it('closes for everyone, and opens again', async () => {
    const { page, write, access, ai, fake } = await setup();
    const s = await page(ANA);
    await s.nextOf('welcome');
    start(s, 'r1', 'slow');
    await s.nextOf('tool.call');
    await new Promise(r => setTimeout(r, 20));
    write({ open: false });
    access.reload();
    ai.refresh();
    expect((await s.closed).code).toBe(1012);
    // The request was stopped, not left running for nobody.
    await expect.poll(() => fake.client.busy, { timeout: 5000 }).toBe(false);
    const closed = await page(ANA);
    expect((await closed.nextOf('welcome')).status.codex.state).toBe('off');
    start(closed, 'r2', 'explain this');
    expect((await run(closed, 'r2')).done).toMatchObject({ error: { code: 'closed' } });
    await new Promise(r => setTimeout(r, 20));
    write({ open: true });
    access.reload();
    ai.refresh();
    expect((await closed.closed).code).toBe(1012);
    const open = await page(ANA);
    expect((await open.nextOf('welcome')).status.codex.state).toBe('ok');
  });

  it('stays off while Codex runs on a sign-in that is one person’s own', async () => {
    const { page } = await setup({ usable: () => false });
    const s = await page(ANA);
    expect((await s.nextOf('welcome')).status.codex.state).toBe('off');
    start(s, 'r1', 'explain this');
    expect((await run(s, 'r1')).done).toMatchObject({ error: { code: 'closed' } });
  });

  it('keeps the rules it has when the access file breaks', async () => {
    const { access, path, logs, page } = await setup();
    await new Promise(r => setTimeout(r, 20));
    writeFileSync(path, '{ "open": true }');
    expect(access.reload()).toBe(false);
    expect(logs.join('\n')).toContain('access file not read');
    await (await page(ANA)).nextOf('welcome');
  });
});
