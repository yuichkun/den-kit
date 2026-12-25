// One conversation per work, kept by the runtime: den-kit keeps only which
// conversation (the runtime's id) is the work's, in the host's storage, goes on
// with it after a reload or an undone fresh start (a starter loaded or a work file
// imported), shows what was said earlier by reading it from the runtime, and tells
// the AI what the person did by hand since its last turn.
import { afterEach, describe, expect, it, vi } from 'vite-plus/test';
import { AiRequests, earlierLines } from '../../../src/ai/requests.ts';
import { LlmController, type LlmTransport } from '../../../src/ai/llm.ts';
import { handEditsSince } from '../../../src/ai/conversation.ts';
import { KitSession } from '../../../src/editor/session.ts';
import type { Host, Storage } from '../../../src/host/index.ts';
import type { ConversationLine } from '../../../src/host/ai.ts';
import type { Transaction } from '../../../src/work/history.ts';
import { FakeLlmTransport } from '../../helpers/fake-llm-transport.ts';
import { catalog } from '../../../src/sound/blocks/index.ts';
import { starter } from '../../../src/work/starters.ts';
import { writeWorkFile } from '../../../src/work/work-file.ts';

class HostStorage implements Storage {
  data = new Map<string, string>();
  async read(key: string) {
    return this.data.get(key) ?? null;
  }
  async write(key: string, value: string) {
    this.data.set(key, value);
  }
  async remove(key: string) {
    this.data.delete(key);
  }
  async keys(prefix: string) {
    return [...this.data.keys()].filter(k => k.startsWith(prefix));
  }
  async readContent() {
    return null;
  }
  async writeContent() {}
  async listContents() {
    return [];
  }
  async removeContent() {}
}
function session(storage: HostStorage, bridge?: FakeLlmTransport) {
  const s = new KitSession({
    storage: null,
    host: { storage, workspace: { kind: null, create: () => Promise.reject() } } as unknown as Host,
    createWorker: () =>
      ({
        postMessage() {},
        terminate() {},
        onmessage: null,
        onerror: null,
        onmessageerror: null,
      }) as never,
    engine: { setParam() {}, setAssets() {}, unload() {}, running: false } as never,
  });
  if (bridge) s.bridge = bridge as unknown as KitSession['bridge'];
  return s;
}
const tick = () => new Promise(r => setTimeout(r, 0));
afterEach(() => {
  vi.useRealTimers();
});

describe("a work's conversation", () => {
  it('reports when the host cannot read or save the conversation link', async () => {
    const storage = new HostStorage();
    storage.read = storage.write = async () => {
      throw new Error('private host details');
    };
    const s = session(storage);
    s.loadStarter('bass');
    await tick();
    expect(s.toasts.value.at(-1)?.text).toMatch(/previous conversation/);
    s.keepConversation('new-thread');
    await tick();
    expect(s.toasts.value.at(-1)?.text).toMatch(/confirm the conversation was saved/);
    expect(s.conversation.value).toBe('new-thread');
    expect(JSON.stringify(s.toasts.value)).not.toContain('private host details');
  });

  it("is the runtime's: den-kit keeps only its id, by work, in the host's storage", async () => {
    const storage = new HostStorage();
    const t = new FakeLlmTransport();
    const s = session(storage, t);
    const requests = new AiRequests(s);
    const llm = new LlmController(s, requests, t as unknown as LlmTransport);
    const o = llm.run('make a bass');
    t.event(o.id, { kind: 'thread', thread: 'th-work', fresh: false });
    t.event(o.id, { kind: 'message', text: 'A bass it is.' });
    t.done(o.id);
    await tick();
    expect([...storage.data]).toEqual([[`den-kit:conversation:${s.doc.value.id}`, 'th-work']]);
    llm.dispose();
  });

  it('goes on after a reload: the next request continues it, and what was said shows again', async () => {
    const storage = new HostStorage();
    const first = session(storage);
    const work = first.doc.value;
    storage.data.set(`den-kit:conversation:${work.id}`, 'th-work');
    const said: ConversationLine[] = [
      { who: 'person', text: 'make a bass' },
      { who: 'ai', text: 'A bass it is.' },
      { who: 'person', text: 'darker' },
      { who: 'ai', text: 'Lowered the cutoff.' },
    ];
    const t = new FakeLlmTransport();
    t.conversations.set('th-work', said);
    // A new window opens the same work (as a reload does).
    const s = session(storage, t);
    s.replace(work, 'Restored autosave', false);
    const requests = new AiRequests(s);
    const llm = new LlmController(s, requests, t as unknown as LlmTransport);
    await tick();
    await tick();
    expect(s.conversation.value).toBe('th-work');
    expect(requests.earlier.value.map(o => [o.text, o.reply])).toEqual([
      ['make a bass', 'A bass it is.'],
      ['darker', 'Lowered the cutoff.'],
    ]);
    llm.run('brighter again');
    expect(t.last('llm.start')).toMatchObject({ thread: 'th-work', text: 'brighter again' });
    llm.dispose();
  });

  it('shows shared history until a new conversation starts, keeping its request and additions', async () => {
    const storage = new HostStorage();
    const t = new FakeLlmTransport();
    const s = session(storage, t);
    const requests = new AiRequests(s);
    const llm = new LlmController(s, requests, t as unknown as LlmTransport);
    const key = `den-kit:conversation:${s.doc.value.id}`;
    t.conversations.set('original', [{ who: 'person', text: 'old bass' }]);
    s.keepConversation('original');
    await tick();
    const shared = llm.run('shared request');
    t.event(shared.id, { kind: 'thread', thread: 'original', fresh: false });
    t.done(shared.id);
    const current = llm.run('make a lead');
    const addition = llm.run('more attack');
    expect(requests.earlier.value.map(o => o.text)).toEqual(['old bass']);
    expect(requests.history.value.map(o => o.id)).toEqual([shared.id, current.id, addition.id]);
    // A deliberate new conversation starts without a database recovery warning.
    t.event(current.id, { kind: 'thread', thread: 'new', fresh: false });
    await tick();
    expect(requests.earlier.value).toEqual([]);
    expect(requests.history.value.map(o => o.id)).toEqual([current.id, addition.id]);
    expect(requests.outcome.value?.id).toBe(addition.id);
    t.event(addition.id, { kind: 'steered', target: current.id });
    t.done(current.id);
    expect(requests.history.value.map(o => o.text)).toEqual(['make a lead', 'more attack']);
    expect(storage.data.get(key)).toBe('new');
    expect(t.all('llm.forget')).toEqual([]);
    llm.dispose();
  });

  it('says why the AI starts without what was said, and keeps showing it when it was too long for the model', () => {
    const t = new FakeLlmTransport();
    const s = session(new HostStorage(), t);
    const requests = new AiRequests(s);
    const llm = new LlmController(s, requests, t as unknown as LlmTransport);
    const start = (text: string, thread: string, fresh: false | 'unopened' | 'too-long') => {
      const { id } = llm.run(text);
      t.event(id, { kind: 'thread', thread, fresh });
      return id;
    };
    const steps = () => requests.outcome.value?.steps;
    const failed = start('make a bass', 'th-1', false);
    expect(steps()).toEqual([]);
    t.done(failed, 'failed', { message: 'The conversation is too long.', code: 'context' });
    const again = start('make a bass', 'th-1', 'too-long');
    expect(steps()).toEqual([
      'started a new conversation (the earlier one was too long for this model)',
    ]);
    expect(requests.history.value.map(o => o.id)).toEqual([failed, again]);
    t.done(again);
    const moved = start('darker', 'th-2', 'unopened');
    expect(steps()).toEqual(['started a new conversation (the earlier one could not be opened)']);
    expect(requests.history.value.map(o => o.id)).toEqual([moved]);
    llm.dispose();
  });

  it('a fresh start (a starter loaded) talks afresh, and the work before keeps its own; an AI replacing the patch keeps it', async () => {
    const storage = new HostStorage();
    const t = new FakeLlmTransport();
    const s = session(storage, t);
    const before = s.doc.value.id;
    s.keepConversation('th-1');
    s.replace(s.doc.value, 'AI template', true, { kind: 'ai-llm', take: 'rq' });
    expect([s.doc.value.id, s.conversation.value]).toEqual([before, 'th-1']);
    s.loadStarter('pad');
    expect(s.conversation.value).toBeNull();
    await tick();
    expect(s.conversation.value).toBeNull();
    expect([...storage.data]).toEqual([[`den-kit:conversation:${before}`, 'th-1']]);
  });

  it('undoing a fresh start goes back to the conversation before it, and redoing it to the one after', async () => {
    const storage = new HostStorage();
    const t = new FakeLlmTransport();
    t.conversations.set('th-1', [
      { who: 'person', text: 'make a bass' },
      { who: 'ai', text: 'A bass it is.' },
    ]);
    t.conversations.set('th-2', [
      { who: 'person', text: 'a slow pad' },
      { who: 'ai', text: 'Slowed the attack.' },
    ]);
    const s = session(storage, t);
    const requests = new AiRequests(s);
    const llm = new LlmController(s, requests, t as unknown as LlmTransport);
    const key = `den-kit:conversation:${s.doc.value.id}`;
    s.keepConversation('th-1');
    s.loadStarter('pad'); // a starter loaded over the work…
    const o = llm.run('a slow pad'); // …and a request about it, in another conversation
    t.event(o.id, { kind: 'thread', thread: 'th-2', fresh: false });
    t.event(o.id, { kind: 'message', text: 'Slowed the attack.' });
    t.done(o.id);
    await tick();
    s.undo();
    await tick();
    expect([s.conversation.value, storage.data.get(key)]).toEqual(['th-1', 'th-1']);
    expect(requests.history.value).toEqual([]);
    expect(requests.earlier.value.map(e => e.text)).toEqual(['make a bass']);
    s.redo();
    await tick();
    expect([s.conversation.value, storage.data.get(key)]).toEqual(['th-2', 'th-1']);
    expect(requests.earlier.value.map(e => e.text)).toEqual(['a slow pad']);
    s.undo();
    await tick();
    expect([s.conversation.value, storage.data.get(key)]).toEqual(['th-1', 'th-1']);
    llm.run('darker');
    expect(t.last('llm.start')).toMatchObject({ thread: 'th-1', text: 'darker' });
    llm.dispose();
  });

  it("a request sent at once after a fresh start is undone or redone goes on in that work's conversation", async () => {
    const storage = new HostStorage();
    const t = new FakeLlmTransport();
    const s = session(storage, t);
    const llm = new LlmController(s, new AiRequests(s), t as unknown as LlmTransport);
    s.keepConversation('th-1');
    s.loadStarter('pad');
    const o = llm.run('a slow pad');
    t.event(o.id, { kind: 'thread', thread: 'th-2', fresh: false });
    t.done(o.id);
    await tick();
    // Before the storage can answer, the conversation of the work that comes back is there.
    s.undo();
    const back = llm.run('darker');
    expect(t.last('llm.start')).toMatchObject({ thread: 'th-1', text: 'darker' });
    t.done(back.id);
    await tick();
    s.redo();
    llm.run('slower');
    expect(t.last('llm.start')).toMatchObject({ thread: 'th-2', text: 'slower' });
    llm.dispose();
  });

  it('a work file imported over the work talks afresh, and the work before keeps its own; undoing the import goes back to the conversation before it', async () => {
    const storage = new HostStorage();
    const t = new FakeLlmTransport();
    t.conversations.set('th-1', [
      { who: 'person', text: 'make a bass' },
      { who: 'ai', text: 'A bass it is.' },
    ]);
    const s = session(storage, t);
    const requests = new AiRequests(s);
    const llm = new LlmController(s, requests, t as unknown as LlmTransport);
    const key = `den-kit:conversation:${s.doc.value.id}`;
    s.keepConversation('th-1');
    await tick();
    const file = await writeWorkFile(
      { ...starter('pad', catalog), id: 'from-elsewhere', name: 'From elsewhere' },
      async () => null,
    );
    expect(await s.importWork(file.bytes)).toBe(true);
    expect(s.doc.value.name).toBe('From elsewhere');
    expect(s.conversation.value).toBeNull();
    await tick();
    expect(storage.data.get(key)).toBe('th-1');
    s.undo();
    await tick();
    expect([s.conversation.value, storage.data.get(key)]).toEqual(['th-1', 'th-1']);
    expect(requests.earlier.value.map(e => e.text)).toEqual(['make a bass']);
    s.redo();
    await tick();
    expect(s.conversation.value).toBeNull();
    llm.run('explain');
    expect(t.last('llm.start')!.thread).toBeUndefined();
    llm.dispose();
  });

  it('a request running when a fresh start is undone stops, and leaves the conversation that comes back alone', async () => {
    const storage = new HostStorage();
    const t = new FakeLlmTransport();
    const s = session(storage, t);
    const llm = new LlmController(s, new AiRequests(s), t as unknown as LlmTransport);
    const key = `den-kit:conversation:${s.doc.value.id}`;
    s.keepConversation('th-1');
    s.loadStarter('pad');
    const o = llm.run('a slow pad'); // a request about the starter…
    s.undo(); // …taken back before the runtime said which conversation it opened
    expect(t.last('llm.stop')).toEqual({ t: 'llm.stop', id: o.id });
    t.event(o.id, { kind: 'thread', thread: 'th-2', fresh: false });
    t.done(o.id, 'interrupted');
    await tick();
    expect([s.conversation.value, storage.data.get(key)]).toEqual(['th-1', 'th-1']);
    llm.dispose();
  });

  it('a conversation read back pairs what the person said with what the AI said', () => {
    expect(
      earlierLines([
        { who: 'ai', text: 'stray' },
        { who: 'person', text: 'hi' },
        { who: 'ai', text: 'Hello.' },
        { who: 'ai', text: 'What shall we make?' },
        { who: 'person', text: 'a pad' },
      ]).map(o => [o.text, o.reply]),
    ).toEqual([
      ['hi', 'Hello.\nWhat shall we make?'],
      ['a pad', undefined],
    ]);
  });
});

describe('what the AI is told when a request goes on', () => {
  it("the person's own edits since its last turn, in a few words", () => {
    const tx = (label: string, at: number, kind: 'human' | 'ai-llm' = 'human'): Transaction =>
      ({
        id: label,
        label,
        at,
        author: kind === 'human' ? { kind } : { kind, take: 'rq' },
        ops: [],
      }) as unknown as Transaction;
    expect(
      handEditsSince(
        [
          tx('Panel Cutoff', 5),
          tx('Panel Cutoff', 20),
          tx('Panel Cutoff', 30),
          tx('Move', 40),
          tx('AI: edit', 50, 'ai-llm'),
        ],
        10,
      ),
    ).toBe('Panel Cutoff ×2, Move');
    expect(handEditsSince([tx('Move', 5)], 10)).toBeNull();
  });

  it('what a code part or canvas moved, with its element', () => {
    const moved = (at: number): Transaction =>
      ({
        id: `p${at}`,
        label: 'Panel Cutoff',
        at,
        author: { kind: 'part', element: 'reels1' },
        ops: [],
      }) as unknown as Transaction;
    expect(handEditsSince([moved(20), moved(30)], 10)).toBe('Panel Cutoff by reels1 ×2');
  });

  it('not the edits made before a load: they were made to the patch it replaced', () => {
    const tx = (label: string, at: number, replaced = false): Transaction =>
      ({
        id: label,
        label,
        at,
        author: { kind: 'human' },
        ops: [],
        ...(replaced ? { replaced } : {}),
      }) as unknown as Transaction;
    expect(
      handEditsSince([tx('Add LFO', 5), tx('Start from a starter', 10, true), tx('Move', 20)], 0),
    ).toBe('Move');
    expect(handEditsSince([tx('Add LFO', 5), tx('Start from a starter', 10, true)], 0)).toBeNull();
  });

  it('the request after one that was too long for the model hears of every edit by hand, as in a new conversation', () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const t = new FakeLlmTransport();
    const s = session(new HostStorage(), t);
    const llm = new LlmController(s, new AiRequests(s), t as unknown as LlmTransport);
    s.loadStarter('bass');
    const byHand = (value: 'sine' | 'saw') => {
      vi.advanceTimersByTime(1);
      s.commit([{ op: 'setConfig', node: 'osc1', key: 'waveform', value }], { label: value });
    };
    const ask = (text: string) => {
      vi.advanceTimersByTime(1);
      const { id } = llm.run(text);
      const told = /edited by hand.*?: (.*)\./.exec(String(t.last('llm.start')!.context));
      return { id, told: told?.[1] };
    };
    byHand('sine');
    const first = ask('make a bass');
    t.event(first.id, { kind: 'thread', thread: 'th-1', fresh: false });
    t.done(first.id);
    byHand('saw');
    const failed = ask('more of that');
    t.done(failed.id, 'failed', { message: 'The conversation is too long.', code: 'context' });
    const again = ask('more of that');
    t.done(again.id);
    const next = ask('and darker');
    expect([first.told, failed.told, again.told, next.told]).toEqual([
      'sine',
      'saw',
      'sine, saw',
      undefined,
    ]);
    llm.dispose();
  });

  it('a new conversation after a starter is loaded hears nothing of the edits to the patch before', () => {
    const t = new FakeLlmTransport();
    const s = session(new HostStorage(), t);
    const requests = new AiRequests(s);
    const llm = new LlmController(s, requests, t as unknown as LlmTransport);
    s.loadStarter('bass');
    const edit = s.commit([{ op: 'setConfig', node: 'osc1', key: 'waveform', value: 'sine' }], {
      label: 'Waveform of osc1',
    });
    expect(edit.ok).toBe(true);
    s.loadStarter('pad');
    llm.run('a slow pad');
    expect(String(t.last('llm.start')!.context)).not.toMatch(/edited by hand/);
    llm.dispose();
  });
});
