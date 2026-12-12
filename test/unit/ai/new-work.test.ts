import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { expect, it, vi } from 'vite-plus/test';
import { ConversationEngine } from '../../../bridge/pi/engine.ts';
import { parseClientMessage } from '../../../bridge/protocol.ts';
import type { LlmEvent } from '../../../src/host/ai.ts';
import { AiRequests } from '../../../src/ai/requests.ts';
import { LlmController, type LlmTransport } from '../../../src/ai/llm.ts';
import { FakeLlmTransport } from '../../helpers/fake-llm-transport.ts';
import { testSession } from '../../helpers/test-session.ts';

it('opens only an accepted new work and keeps the previous conversation, tools and selections separate', async () => {
  const session = testSession();
  session.loadStarter('bass');
  const bass = session.doc.value;
  session.keepConversation('private-thread');
  session.selection.value = ['cut1'];
  const requests = new AiRequests(session);
  const transport = new FakeLlmTransport();
  const llm = new LlmController(session, requests, transport as unknown as LlmTransport);
  const failures: string[] = [];
  const progress: string[] = [];
  const submit = () => {
    llm.startWork('Create a soft pad.', undefined, {
      open: () => session.loadStarter('pad'),
      progress: text => progress.push(text),
      failed: reason => failures.push(reason),
    });
    const sent = transport.last('llm.start')!;
    expect(sent.newWork).toBe(true);
    expect(sent.thread).toBeUndefined();
    expect(sent.context).not.toMatch(/cut1|bass/i);
    expect(sent.images ?? []).toHaveLength(0);
    const id = String(sent.id);
    transport.event(id, { kind: 'thread', thread: 'new-thread', fresh: false });
    return id;
  };
  const stopped = submit();
  transport.event(stopped, { kind: 'retrying', message: 'Trying again.' });
  transport.event(stopped, { kind: 'delta', text: 'First words' });
  expect(progress).toEqual([transport.wording.retrying('Trying again.'), 'responding…']);
  expect(requests.history.value).toHaveLength(0);
  expect((await transport.call(stopped, 'early', 'kit_get_patch', {})).success).toBe(false);
  llm.stop();
  transport.event(stopped, { kind: 'started', turn: stopped });
  transport.done(stopped, 'interrupted');
  expect(session.doc.value).toBe(bass);
  expect(session.conversation.value).toBe('private-thread');
  expect(transport.all('llm.forget')).toEqual([{ t: 'llm.forget', thread: 'new-thread' }]);
  expect(requests.history.value).toHaveLength(0);
  const accepted = submit();
  transport.event(accepted, { kind: 'started', turn: accepted });
  expect(session.doc.value.name).toBe('Pad');
  expect(session.conversation.value).toBe('new-thread');
  expect(requests.history.value.map(line => line.id)).toEqual([accepted]);
  expect(transport.last('llm.stop', accepted)).toBeUndefined();
  transport.done(accepted);
  // The bridge can go offline after the interrupted turn. Cleanup must not
  // break the editor's new work or leave the request pending.
  const cleanup = vi.spyOn(transport, 'llmForget').mockRejectedValueOnce(new Error('Offline'));
  const replaced = submit();
  session.loadStarter('chorus');
  transport.event(replaced, { kind: 'started', turn: replaced });
  transport.done(replaced, 'interrupted');
  expect(cleanup).toHaveBeenCalledWith('new-thread');
  expect(llm.busy.value).toBe(false);
  expect(session.doc.value.name).toBe('Chorus');
  expect(failures).toHaveLength(2);
  llm.dispose();
});

it.each([
  { code: 'auth', status: 401, message: 'invalid_api_key' },
  { code: 'quota', status: 429, message: 'insufficient_quota' },
  { code: 'timeout', status: 504, message: 'Gateway timeout' },
  { code: 'connection', status: 0, message: 'Network error' },
])(
  'keeps Bass and its pending edits after a real Pi $code failure',
  async ({ code, status, message }) => {
    const dir = await mkdtemp(join(tmpdir(), 'kit-new-work-'));
    const engine = new ConversationEngine(dir);
    const session = testSession();
    session.loadStarter('bass');
    session.keepConversation('original');
    session.selection.value = ['cut1'];
    const requests = new AiRequests(session);
    const transport = new FakeLlmTransport();
    const llm = new LlmController(session, requests, transport as unknown as LlmTransport);
    const failures: string[] = [];
    const events: LlmEvent[] = [];
    const fetch = vi.fn(async () => {
      if (!status) throw new TypeError(message);
      return Response.json({ error: { message, code: message } }, { status });
    });
    vi.stubGlobal('fetch', fetch);
    // Let Pi exhaust its normal transport retries without waiting for real backoffs.
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
    try {
      llm.startWork('Create a soft pad.', undefined, {
        open: () => session.loadStarter('pad'),
        failed: reason => failures.push(reason),
      });
      const wire = transport.last('llm.start')!;
      expect(parseClientMessage(JSON.stringify({ ...wire, thread: 'original' }))).toHaveProperty(
        'error',
      );
      const request = parseClientMessage(JSON.stringify(wire));
      if ('error' in request || request.t !== 'llm.start') throw Error('Expected a turn.');
      const model = 'gpt-6.2-astra';
      engine.start(
        request,
        {
          route: 'openai',
          credential: 'fixture',
          catalog: [{ id: model, name: model, images: true, contextWindow: 32000 }],
        },
        { model, effort: '', speed: '' },
        {
          event: e => {
            events.push(e);
            transport.event(request.id, e);
          },
          call: () => {
            throw Error('A rejected request must not call the editor.');
          },
        },
      );
      session.commit([{ op: 'setName', name: 'My bass' }]);
      const before = session.doc.value;
      const step = session.history.peek();
      expect(before.name).toBe('My bass');
      expect(Object.keys(before.nodes)).toHaveLength(12);
      for (let i = 0; llm.running && i < 300; i++) {
        await wait(5);
        await vi.advanceTimersByTimeAsync(30_000);
      }
      expect(fetch).toHaveBeenCalled();
      expect(events.at(-1)).toMatchObject({ kind: 'done', status: 'failed', error: { code } });
      expect(events.some(e => e.kind === 'thread' || e.kind === 'started')).toBe(false);
      expect(failures).toHaveLength(1);
      expect(llm.running).toBe(false);
      expect(session.doc.value).toBe(before);
      expect(session.history.peek()).toBe(step);
      expect(session.selection.value).toEqual(['cut1']);
      expect(session.conversation.value).toBe('original');
      expect(requests.history.value).toHaveLength(0);
      expect(await readdir(dir)).toEqual([]);
      session.undo();
      expect(session.doc.value.name).toBe('Bass');
    } finally {
      vi.useRealTimers();
      vi.unstubAllGlobals();
      llm.dispose();
      await engine.close();
      await rm(dir, { recursive: true, force: true });
    }
  },
);
