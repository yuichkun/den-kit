// The LLM path in the browser against a scripted bridge: edits land on the live
// patch step by step and undo together, the user's edits in between stay their
// own, steer/stop, edits that do not compile,
// lost requests, and short prompts using the same LLM path.
import { beforeEach, describe, expect, it, vi } from 'vite-plus/test';
import { AiRequests, type Outcome } from '../../../src/ai/requests.ts';
import { LlmController, type LlmOptions, type LlmTransport } from '../../../src/ai/llm.ts';
import {
  MAX_LLM_TEXT,
  type AIWording,
  type LlmEvent,
  type LlmInbound,
  type ToolOutput,
} from '../../../src/host/ai.ts';
import { FakeConnection, testWording } from '../../helpers/fake-llm-transport.ts';
import type { WorkspaceDeps } from '../../../src/ai/llm-workspace.ts';
import { analyse } from '../../../src/sound/analysis.ts';
import type { Artifact } from '../../../src/sound/compile/protocol.ts';
import { clone, randomId } from '../../../src/work/schema.ts';
import { starter } from '../../../src/work/starters.ts';
import { catalog } from '../../../src/sound/blocks/index.ts';
import type { KitSession } from '../../../src/editor/session.ts';
import { testSession } from '../../helpers/test-session.ts';

class FakeTransport extends FakeConnection {
  wording: AIWording = testWording;
  sent: Array<Record<string, unknown>> = [];
  results: Array<{ id: string; callId: string; output: ToolOutput }> = [];
  telemetryRecords: Array<Record<string, unknown>> = [];
  private listeners = new Set<(m: LlmInbound) => void>();
  get ready() {
    return this.online && this.status.value.state === 'ok';
  }
  onLlm(l: (m: LlmInbound) => void) {
    this.listeners.add(l);
    return () => {
      this.listeners.delete(l);
    };
  }
  llmStart(
    id: string,
    text: string,
    instructions: string,
    thread?: string,
    options: { context?: string; images?: string[] } = {},
  ) {
    this.sent.push({ t: 'llm.start', id, text, instructions, thread, ...options });
    return this.online;
  }
  llmSteer(
    id: string,
    target: string,
    text: string,
    options: { context?: string; images?: string[] } = {},
  ) {
    this.sent.push({ t: 'llm.steer', id, target, text, ...options });
    return this.online;
  }
  conversation() {
    return Promise.resolve(null);
  }
  llmStop(id: string) {
    this.sent.push({ t: 'llm.stop', id });
    return this.online;
  }
  llmForget(thread: string) {
    this.sent.push({ t: 'llm.forget', thread });
    return Promise.resolve();
  }
  toolResult(id: string, callId: string, output: ToolOutput) {
    this.results.push({ id, callId, output });
    return true;
  }
  telemetry(record: Record<string, unknown>) {
    this.telemetryRecords.push(record);
  }
  emit(m: LlmInbound) {
    for (const l of this.listeners) l(m);
  }
  event(id: string, event: LlmEvent) {
    this.emit({ t: 'llm.event', id, event });
  }
  done(
    id: string,
    status: 'completed' | 'interrupted' | 'failed' = 'completed',
    error?: { message: string; fix?: string; code?: string },
  ) {
    this.event(
      id,
      status === 'failed'
        ? { kind: 'done', status, error: error ?? { message: 'Request failed' }, ms: 10 }
        : { kind: 'done', status, ms: 10 },
    );
  }
  /** Send a tool call and wait for its result. */
  async call(id: string, callId: string, tool: string, args: unknown): Promise<ToolOutput> {
    const before = this.results.filter(r => r.callId === callId).length;
    this.emit({ t: 'tool.call', id, callId, tool, args });
    for (let i = 0; i < 500; i++) {
      const found = this.results.filter(r => r.callId === callId);
      if (found.length > before) return found.at(-1)!.output;
      await new Promise(r => setTimeout(r, 2));
    }
    throw new Error(`no result for ${callId}`);
  }
  last(t: string) {
    return [...this.sent].reverse().find(m => m.t === t);
  }
}

const WOBBLE = {
  ops: [
    { op: 'addNode', node: { id: 'lfo2', type: 'den.lfo', values: { rate: 5 } } },
    { op: 'addNode', node: { id: 'wob1', type: 'kit.mul', values: { b: 1.5 } } },
    { op: 'addNode', node: { id: 'sum2', type: 'kit.add' } },
    { op: 'connect', from: { node: 'lfo2', port: 'out' }, to: { node: 'wob1', port: 'a' } },
    { op: 'connect', from: { node: 'fdepth1', port: 'out' }, to: { node: 'sum2', port: 'a' } },
    { op: 'connect', from: { node: 'wob1', port: 'out' }, to: { node: 'sum2', port: 'b' } },
    {
      op: 'connect',
      from: { node: 'sum2', port: 'out' },
      to: { node: 'cut1', port: 'octaves' },
      replace: true,
    },
  ],
};

let session: KitSession, requests: AiRequests, t: FakeTransport, llm: LlmController;
let compileResult: Awaited<ReturnType<WorkspaceDeps['compile']>>;
function connect(options: LlmOptions) {
  session = testSession();
  session.loadStarter('bass');
  requests = new AiRequests(session);
  t = new FakeTransport();
  llm = new LlmController(session, requests, t as unknown as LlmTransport, options);
  session.llm = llm;
}
function setup(options: { stopGraceMs?: number; beforeRender?: Promise<void> } = {}) {
  compileResult = { ok: true, ms: 300 };
  connect({
    stopGraceMs: options.stopGraceMs,
    deps: {
      compile: async () => compileResult,
      render: async () => {
        if (options.beforeRender) await options.beforeRender;
        const s = new Float32Array(9600).map((_, i) => Math.sin(i / 9) * 0.3);
        return { report: analyse([s, s], 48000), renderMs: 5 };
      },
      look: async () => ({ issues: [], png: null, width: 320, height: 180, ms: 1 }),
    },
  });
}
beforeEach(() => setup());
const line = (id: string) => requests.history.value.find(o => o.id === id)!;
/** The patch's content, independent of key order (undo re-adds a removed cable at the end). */
const snapshot = () => {
  const d = clone(session.doc.value);
  const sort = <T>(o: Record<string, T>) =>
    Object.fromEntries(Object.entries(o).sort(([a], [b]) => a.localeCompare(b)));
  return JSON.stringify({ ...d, revision: 0, nodes: sort(d.nodes), edges: sort(d.edges) });
};

describe("the workers that check the AI's edits", () => {
  function workers(afterReply?: (hash: string) => void) {
    const stopCompiler = vi.fn();
    const stopRenderer = vi.fn();
    const render = vi.fn();
    connect({
      createCompileWorker: () => ({
        onmessage: null,
        onerror: null,
        postMessage({ id, hash }) {
          const result = { hash, compileMs: 1 } as Artifact;
          this.onmessage?.({ data: { id, result } });
          afterReply?.(hash);
        },
        terminate: stopCompiler,
      }),
      createRenderWorker: () => ({
        onmessage: null,
        onerror: null,
        postMessage({ id }) {
          render();
          const report = analyse([new Float32Array(9600)], 48000);
          this.onmessage?.({ data: { id, report, renderMs: 1 } });
        },
        terminate: stopRenderer,
      }),
    });
    return { stopCompiler, stopRenderer, render };
  }

  it('shares the checked sound with the live work and drops both idle workers on a switch', async () => {
    const { stopCompiler, stopRenderer } = workers();
    const { id } = llm.run('Wobble the cutoff');
    expect((await t.call(id, 'edit', 'kit_apply_ops', WOBBLE)).success).toBe(true);
    expect((await t.call(id, 'listen', 'kit_listen', {})).success).toBe(true);
    t.done(id);
    const hash = session.generated.value.hash;
    expect(session.compiler.cached(hash)).toBeDefined();
    session.loadStarter('pad');
    expect(stopCompiler).toHaveBeenCalledOnce();
    expect(stopRenderer).toHaveBeenCalledOnce();
    expect(session.compiler.cached(hash)).toBeUndefined();
  });

  it('ignores a compile that resolved just before switching works', async () => {
    let checked = '';
    workers(hash => {
      checked = hash;
      session.loadStarter('pad');
    });
    const { id } = llm.run('Wobble the cutoff');
    const edit = await t.call(id, 'edit', 'kit_apply_ops', WOBBLE);
    t.done(id, 'interrupted');
    expect(edit.success).toBe(false);
    expect(checked).toBeTruthy();
    expect(session.compiler.cached(checked)).toBeUndefined();
  });

  it('cancels a listen if the work changes while its inputs are being prepared', async () => {
    const { render } = workers();
    const { id } = llm.run('Listen');
    const listening = t.call(id, 'listen', 'kit_listen', {});
    session.loadStarter('pad');
    const result = await listening;
    t.done(id, 'interrupted');
    expect(render).not.toHaveBeenCalled();
    expect(result.success).toBe(false);
  });

  it('refuses a late sub-agent call while the previous request is stopping', () => {
    const { id } = llm.run('Listen');
    session.loadStarter('pad');
    t.emit({ t: 'tool.call', id, agent: 'late', callId: 'listen', tool: 'kit_listen', args: {} });
    expect(t.results.at(-1)?.output).toMatchObject({ success: false });
    t.done(id, 'interrupted');
  });
});

describe('checking music edits', () => {
  it('reports parallel checks once and keeps showing the remaining activity', async () => {
    let resume!: () => void;
    setup({
      beforeRender: new Promise<void>(resolve => {
        resume = resolve;
      }),
    });
    const { id } = llm.run('Check this instrument');
    const listen = t.call(id, 'sound', 'kit_listen', {});
    const look = await t.call(id, 'screen', 'kit_look', {});
    const activity = line(id).activity;
    resume();
    expect((await listen).success).toBe(true);
    expect(look.success).toBe(true);
    expect(line(id).steps).toEqual([
      'looked at the screen (fine)',
      expect.stringMatching(/^listened /),
    ]);
    expect(activity).toBe('listening…');
    expect(line(id).activity).toBe('thinking…');
    t.done(id);
  });

  beforeEach(() => {
    const status = t.status.value;
    if (status.state !== 'ok') throw Error('Expected the fixture connection.');
    t.status.value = { ...status, capabilities: { ...status.capabilities, verifyEdits: true } };
  });

  it('asks for both missing checks together and only accepts a listen after the last sound edit', async () => {
    const { id } = llm.run('Wobble the cutoff');
    const edit = await t.call(id, 'edit', 'kit_apply_ops', {
      ops: [...WOBBLE.ops, { op: 'setLook', look: { tokens: { accent: '#ff8844' } } }],
    });
    expect(edit.success, edit.text).toBe(true);
    const early = await t.call(id, 'early', 'kit_finish', { summary: 'Too early' });
    expect(early.success).toBe(false);
    expect(early.text).toContain('kit_listen');
    expect(early.text).toContain('kit_look');
    expect((await t.call(id, 'audio', 'kit_listen', {})).success).toBe(true);
    const change = await t.call(id, 'change', 'kit_apply_ops', {
      ops: [{ op: 'setValue', node: 'lfo2', port: 'rate', value: 7 }],
    });
    expect(change.success).toBe(true);
    expect(change.text).toContain('kit_listen');
    expect(change.text).not.toContain('sound is unchanged');
    expect((await t.call(id, 'again', 'kit_finish', {})).success).toBe(false);
    expect((await t.call(id, 'last', 'kit_listen', {})).success).toBe(true);
    t.done(id);
    expect(line(id).note).toBeUndefined();
  });

  it('marks an applied sound edit as unchecked if the model ends without a listen', async () => {
    const { id } = llm.run('Wobble the cutoff');
    expect((await t.call(id, 'edit', 'kit_apply_ops', WOBBLE)).success).toBe(true);
    t.done(id);
    expect(line(id)).toMatchObject({ status: 'applied', note: expect.stringMatching(/sound/) });
    const follow = llm.run('Describe the instrument');
    expect((await t.call(follow.id, 'reply', 'kit_finish', { summary: 'A bass.' })).success).toBe(
      true,
    );
    t.done(follow.id);
    expect(line(follow.id).note).toBeUndefined();
  });
});

describe('a request', () => {
  it('replaces reconnecting progress when output resumes and clears loading after a failed connection', () => {
    const o = llm.run('make a sequencer');
    t.event(o.id, { kind: 'retrying', message: 'Connection refused' });
    expect(line(o.id)).toMatchObject({
      live: true,
      activity: expect.stringMatching(/reconnecting/),
    });
    t.event(o.id, { kind: 'delta', text: 'Working on the sequencer.' });
    expect(line(o.id)).toMatchObject({
      activity: 'responding…',
      reply: 'Working on the sequencer.',
    });
    t.done(o.id, 'failed', { code: 'connection-timeout', message: 'The AI could not reconnect.' });
    expect(line(o.id)).toMatchObject({ live: false, status: 'failed' });
    expect(llm.busy.value).toBe(false);
    const again = llm.run('try again');
    expect(t.last('llm.start')!.id).toBe(again.id);
    t.done(again.id);
  });

  it('lands on the live patch step by step; one ⌘Z takes the whole request back', async () => {
    const before = snapshot();
    const undoSteps = session.history.size;
    const o = llm.run('wobble the cutoff');
    expect(o).toMatchObject({ status: 'thinking', route: 'llm', live: true });
    const start = t.last('llm.start')!;
    // The person's words go as they are; den-kit's notes about the moment come with them.
    expect(start.text).toBe('wobble the cutoff');
    expect(String(start.context)).toMatch(
      /^\[den-kit\] You edit the live work; each edit that checks out lands at once\./,
    );
    expect(String(start.instructions)).toContain('kit_get_patch');
    expect(String(start.instructions)).toContain('den.lfo');
    t.event(o.id, { kind: 'thread', thread: 'th1', fresh: false });
    const edit = await t.call(o.id, 'c1', 'kit_apply_ops', WOBBLE);
    expect(edit.text).toMatch(/Applied 7 edits.*live now.*Compiled OK/s);
    // Live at once, while the request is still running.
    expect(session.doc.value.nodes.lfo2).toBeDefined();
    expect(line(o.id).live).toBe(true);
    expect(session.history.peek()!.author).toMatchObject({ kind: 'ai-llm', take: o.id });
    // A call sent again after a reconnect gets the same answer and is not applied twice.
    const again = await t.call(o.id, 'c1', 'kit_apply_ops', WOBBLE);
    expect(again).toBe(edit);
    const second = await t.call(o.id, 'c2', 'kit_apply_ops', {
      ops: [{ op: 'setValue', node: 'lfo2', port: 'rate', value: 7 }],
    });
    expect(second.success).toBe(true);
    expect(session.history.size).toBe(undoSteps + 1); // both steps are one undo step
    expect(line(o.id).steps!.join(' ')).toMatch(/\+ lfo2.*✓/);
    await t.call(o.id, 'c3', 'kit_finish', { summary: 'Added an LFO wobbling the cutoff' });
    t.done(o.id);
    expect(line(o.id)).toMatchObject({
      status: 'applied',
      label: 'Added an LFO wobbling the cutoff',
      live: false,
    });
    expect(llm.busy.value).toBe(false);
    session.undo();
    expect(snapshot()).toBe(before);
    expect(line(o.id).undone).toBe(true);
  });

  it('an edit by the user in between stays their own step; one undo takes the whole request back', async () => {
    const before = snapshot();
    const undoSteps = session.history.size;
    const o = llm.run('wobble and open it');
    await t.call(o.id, 'c1', 'kit_apply_ops', WOBBLE);
    session.commit([{ op: 'setValue', node: 'filter1', port: 'resonance', value: 2 }]); // the user, meanwhile
    await t.call(o.id, 'c2', 'kit_apply_ops', {
      ops: [{ op: 'setValue', node: 'cut1', port: 'hz', value: 900 }],
    });
    t.done(o.id);
    expect(line(o.id).status).toBe('applied');
    expect(session.history.size).toBe(undoSteps + 2);
    session.undo(); // the whole request, both parts
    expect(session.doc.value.nodes.cut1!.values.hz).not.toBe(900);
    expect(session.doc.value.nodes.lfo2).toBeUndefined();
    expect(session.doc.value.nodes.filter1!.values.resonance).toBe(2);
    session.undo(); // the user's own edit
    expect(snapshot()).toBe(before);
  });

  it('an AI edit on something the person changed after the AI read the work fails and says what changed', async () => {
    const o = llm.run('open the resonance');
    session.commit([{ op: 'setValue', node: 'filter1', port: 'resonance', value: 2 }]); // the user, meanwhile
    const refused = await t.call(o.id, 'c1', 'kit_apply_ops', {
      ops: [{ op: 'setValue', node: 'filter1', port: 'resonance', value: 6 }],
    });
    expect(refused.success).toBe(false);
    expect(refused.text).toMatch(/module filter1 \(resonance\) was changed by the person/);
    expect(session.doc.value.nodes.filter1!.values.resonance).toBe(2);
    // What the person did not touch, the AI may still change.
    const other = await t.call(o.id, 'c2', 'kit_apply_ops', {
      ops: [{ op: 'setValue', node: 'cut1', port: 'hz', value: 900 }],
    });
    expect(other.success).toBe(true);
    // Once it has read the work again, it decides with the change in sight.
    await t.call(o.id, 'c3', 'kit_get_patch', {});
    const again = await t.call(o.id, 'c4', 'kit_apply_ops', {
      ops: [{ op: 'setValue', node: 'filter1', port: 'resonance', value: 6 }],
    });
    expect(again.success).toBe(true);
    t.done(o.id);
  });

  it('a reply without changes shows the words; a follow-up continues the conversation', async () => {
    const o = llm.run('how does this work?');
    t.event(o.id, { kind: 'thread', thread: 'th1', fresh: false });
    await t.call(o.id, 'c1', 'kit_get_patch', {});
    t.event(o.id, { kind: 'delta', text: 'An oscillator ' });
    expect(line(o.id).reply).toBe('An oscillator ');
    t.event(o.id, { kind: 'message', text: 'An oscillator goes through a filter.' });
    t.done(o.id);
    expect(line(o.id)).toMatchObject({
      status: 'reply',
      reply: 'An oscillator goes through a filter.',
    });
    llm.run('make it darker');
    expect(t.last('llm.start')!.thread).toBe('th1');
    expect(String(t.last('llm.start')!.context)).toMatch(/may have changed since your last turn/);
  });

  it('a long reply shows whole once it is written; while it streams, its end shows', () => {
    const o = llm.run('explain every module');
    const said = Array.from({ length: 30 }, (_, i) => `Sentence ${i + 1} explains a module.`).join(
      ' ',
    );
    t.event(o.id, { kind: 'delta', text: said });
    expect(line(o.id).reply).toBe(`…${said.slice(-700)}`);
    t.event(o.id, { kind: 'message', text: said });
    t.done(o.id);
    expect(line(o.id)).toMatchObject({ status: 'reply', reply: said });
  });

  it('a new conversation starts when the person loads another patch', async () => {
    const o = llm.run('explain');
    t.event(o.id, { kind: 'thread', thread: 'th1', fresh: false });
    t.done(o.id);
    expect(session.conversation.value).toBe('th1');
    session.loadStarter('pad');
    expect(session.conversation.value).toBeNull();
    llm.run('explain again');
    expect(t.last('llm.start')!.thread).toBeUndefined();
  });
});

describe('while it works', () => {
  it('another request is steered in; one that arrives too late runs next', async () => {
    const first = llm.run('slow please');
    const steer = llm.run('make it darker');
    expect(t.last('llm.steer')).toMatchObject({
      id: steer.id,
      target: first.id,
      text: 'make it darker',
      context: expect.stringMatching(/adds this while you work/),
    });
    t.event(steer.id, { kind: 'steered', target: first.id });
    expect(line(steer.id)).toMatchObject({ status: 'merged', live: false });
    expect(line(first.id).steps!.at(-1)).toMatch(/you added: “make it darker”/);
    const late = llm.run('and wider');
    t.event(late.id, {
      kind: 'done',
      status: 'failed',
      error: { message: 'That request has already finished.', code: 'not-steerable' },
      ms: 0,
    });
    expect(line(late.id)).toMatchObject({
      status: 'thinking',
      message: expect.stringMatching(/waits/),
    });
    t.done(first.id);
    expect(t.last('llm.start')).toMatchObject({
      id: late.id,
      text: expect.stringMatching(/and wider$/),
    });
    expect(llm.busy.value).toBe(true);
  });

  it('Esc stops it; what already landed stays and one ⌘Z takes it back; if the runtime never confirms, it ends anyway', async () => {
    const before = snapshot();
    const o = llm.run('wobble');
    await t.call(o.id, 'c1', 'kit_apply_ops', WOBBLE);
    expect(llm.stop()).toBe(true);
    expect(t.last('llm.stop')).toEqual({ t: 'llm.stop', id: o.id });
    expect(line(o.id).activity).toBe('stopping…');
    // A tool call racing the stop does not land.
    const late = await t.call(o.id, 'c2', 'kit_apply_ops', {
      ops: [{ op: 'setValue', node: 'cut1', port: 'hz', value: 50 }],
    });
    expect(late.success).toBe(false);
    t.done(o.id, 'interrupted');
    expect(line(o.id)).toMatchObject({
      status: 'stopped',
      message: 'Stopped.',
      note: expect.stringMatching(/stays; ⌘Z takes it back/),
    });
    expect(session.doc.value.nodes.lfo2).toBeDefined();
    session.undo();
    expect(snapshot()).toBe(before);

    setup({ stopGraceMs: 30 });
    const p = llm.run('wobble');
    llm.stop();
    await new Promise(r => setTimeout(r, 60));
    expect(line(p.id)).toMatchObject({ status: 'stopped', note: 'Nothing was changed.' });
    expect(llm.busy.value).toBe(false);
  });

  it('⌘Z on what the running request did stops it; its line says it was undone, and redo takes that back', async () => {
    const o = llm.run('wobble');
    await t.call(o.id, 'c1', 'kit_apply_ops', WOBBLE);
    session.undo();
    expect(t.last('llm.stop')).toEqual({ t: 'llm.stop', id: o.id });
    expect(line(o.id)).toMatchObject({ undone: true, activity: 'stopping…' });
    t.done(o.id, 'interrupted');
    expect(line(o.id)).toMatchObject({
      status: 'stopped',
      message: 'You undid its edit, so it stopped.',
      undone: true,
    });
    // Its edits do not stay: nothing tells the person to press ⌘Z for them.
    expect(line(o.id).note).toBeUndefined();
    expect(session.doc.value.nodes.lfo2).toBeUndefined();
    session.redo();
    expect(line(o.id).undone).toBe(false);
    expect(session.doc.value.nodes.lfo2).toBeDefined();
  });

  it('undo and redo while it is stopping: the line ends as the edits stand', async () => {
    const o = llm.run('wobble');
    await t.call(o.id, 'c1', 'kit_apply_ops', WOBBLE);
    session.undo();
    session.redo();
    t.done(o.id, 'interrupted');
    expect(line(o.id)).toMatchObject({
      status: 'stopped',
      undone: false,
      note: expect.stringMatching(/stays; ⌘Z takes it back/),
    });
  });

  async function expectStoppedAfterSwitch(id: string) {
    expect(t.last('llm.stop')).toEqual({ t: 'llm.stop', id });
    expect(requests.history.value).toEqual([]);
    const r = await t.call(id, 'c1', 'kit_apply_ops', WOBBLE);
    expect(r.success).toBe(false);
    expect(session.doc.value.nodes.lfo2).toBeUndefined();
    t.done(id, 'interrupted');
    expect(llm.running).toBe(false);
    // The stop belongs to the previous work, so check its recorded outcome outside the open panel.
    const record = t.telemetryRecords.find(entry => entry.kind === 'llm' && entry.id === id);
    expect(record).toMatchObject({
      status: 'stopped',
      message: 'A different patch was loaded, so it stopped.',
    });
    expect(requests.history.value).toEqual([]);
    expect(requests.outcome.value).toBeNull();
  }

  it('loading another patch stops it, and nothing more lands on the new patch', async () => {
    const o = llm.run('wobble');
    t.event(o.id, { kind: 'thread', thread: 'bass-thread', fresh: false });
    session.loadStarter('pad');
    await expectStoppedAfterSwitch(o.id);
    expect(session.conversation.value).toBeNull();
  });

  it('undoing a load stops it, and nothing more lands on the patch that comes back', async () => {
    session.keepConversation('bass-thread');
    session.loadStarter('pad');
    const o = llm.run('wobble');
    t.event(o.id, { kind: 'thread', thread: 'pad-thread', fresh: false });
    session.undo();
    await expectStoppedAfterSwitch(o.id);
    expect(session.conversation.value).toBe('bass-thread');
  });

  it('opening another work stops it; that work shows none of it, and what waited for it does not run', async () => {
    const o = llm.run('wobble');
    await t.call(o.id, 'c1', 'kit_apply_ops', WOBBLE);
    const add = llm.run('and make it darker');
    expect(t.last('llm.steer')).toMatchObject({ id: add.id, target: o.id });
    session.replace({ ...starter('bass', catalog), id: randomId('patch') }, 'Open', false);
    expect(t.last('llm.stop')).toEqual({ t: 'llm.stop', id: o.id });
    t.done(add.id, 'failed', {
      message: 'That request has already finished.',
      code: 'not-steerable',
    });
    t.done(o.id, 'interrupted');
    expect(requests.history.value).toEqual([]);
    expect(t.sent.filter(m => m.t === 'llm.start').map(m => m.id)).toEqual([o.id]);
    expect(llm.running).toBe(false);

    // A request sent while it was stopping waited for it: it was about the old work too.
    const p = llm.run('wobble');
    llm.stop();
    const next = llm.run('brighter');
    expect(line(next.id).message).toMatch(/waits for the running request to stop/);
    session.replace({ ...starter('pad', catalog), id: randomId('patch') }, 'Open', false);
    t.done(p.id, 'interrupted');
    expect(requests.history.value).toEqual([]);
    expect(t.sent.filter(m => m.t === 'llm.start').map(m => m.id)).toEqual([o.id, p.id]);
  });

  it('Esc while something is still being added: the addition does not run afterwards, and its line says so', () => {
    const o = llm.run('wobble the cutoff');
    const add = llm.run('and make it darker');
    expect(t.last('llm.steer')).toMatchObject({ id: add.id, target: o.id });
    llm.stop();
    t.done(add.id, 'failed', {
      message: 'That request has already finished.',
      code: 'not-steerable',
    });
    t.done(o.id, 'interrupted');
    expect(line(o.id).status).toBe('stopped');
    expect(line(add.id)).toMatchObject({
      status: 'stopped',
      live: false,
      message: 'Not added: the request was stopped first.',
    });
    expect(t.sent.filter(m => m.t === 'llm.start').map(m => m.id)).toEqual([o.id]);
    expect(llm.running).toBe(false);

    // Stopped while the bridge is out of reach: the addition still waiting ends with the request.
    const p = llm.run('wobble the cutoff');
    const more = llm.run('and wider');
    t.online = false;
    llm.stop();
    expect(line(more.id)).toMatchObject({ status: 'stopped', live: false });
    t.online = true;
    t.done(more.id, 'failed', {
      message: 'That request has already finished.',
      code: 'not-steerable',
    });
    expect(t.sent.filter(m => m.t === 'llm.start').map(m => m.id)).toEqual([o.id, p.id]);
  });

  it('Esc again while it is stopping: a request that waits for it is not started, and its line says so', () => {
    const o = llm.run('wobble the cutoff');
    expect(llm.stop()).toBe(true);
    const next = llm.run('brighter');
    expect(line(next.id).message).toMatch(/waits for the running request to stop/);
    expect(llm.stop()).toBe(true);
    expect(line(next.id)).toMatchObject({
      status: 'stopped',
      live: false,
      message: 'Not started: it was stopped before it began.',
    });
    // Nothing more to stop.
    expect(llm.stop()).toBe(false);
    t.done(o.id, 'interrupted');
    expect(line(o.id).status).toBe('stopped');
    expect(t.sent.filter(m => m.t === 'llm.start').map(m => m.id)).toEqual([o.id]);
    expect(llm.running).toBe(false);

    // An addition that came too late waits for the request: Esc stops it too.
    const p = llm.run('wobble the cutoff');
    const late = llm.run('and wider');
    t.done(late.id, 'failed', {
      message: 'That request has already finished.',
      code: 'not-steerable',
    });
    expect(line(late.id).message).toMatch(/waits for the running request/);
    llm.stop();
    expect(line(late.id)).toMatchObject({ status: 'stopped', live: false });
    t.done(p.id, 'interrupted');
    expect(t.sent.filter(m => m.t === 'llm.start').map(m => m.id)).toEqual([o.id, p.id]);
  });

  it('a request the bridge refused fails at once and says why; the next one starts', () => {
    const o = llm.run('hello');
    t.done(o.id, 'failed', {
      message: 'llm.start instructions must be up to 60000 characters',
      code: 'refused',
    });
    expect(line(o.id)).toMatchObject({
      status: 'failed',
      live: false,
      message: expect.stringMatching(/instructions must be up to/),
    });
    expect(llm.busy.value).toBe(false);
    const p = llm.run('hello again');
    expect(t.last('llm.start')).toMatchObject({ id: p.id });

    // A refused addition fails too, instead of running again as a request of its own.
    const add = llm.run('and this');
    t.done(add.id, 'failed', { message: 'llm.steer context is too long', code: 'refused' });
    expect(line(add.id)).toMatchObject({ status: 'failed', live: false });
    t.done(p.id);
    expect(t.sent.filter(m => m.t === 'llm.start').map(m => m.id)).toEqual([o.id, p.id]);

    // The marks of a refused addition are new marks again: the request ending does not take them.
    const q = llm.run('hello once more');
    const sketched = llm.run('and this sketch', {
      sketch: { parts: [{ view: 'patch', marks: 1, text: 'a circle' }], ids: ['m1'] },
    });
    expect(session.sentMarks.value).toMatchObject({ m1: q.id });
    t.done(sketched.id, 'failed', { message: 'llm.steer images are too large', code: 'refused' });
    expect(session.sentMarks.value.m1).toBeUndefined();
    t.done(q.id);
    expect(line(sketched.id).status).toBe('failed');
  });

  it("den-kit's notes too long to send are cut to fit, and the AI and the request's line are told", () => {
    const note = 'lyrics '.repeat(6430);
    const o = llm.run('hello with note', {
      sketch: { parts: [{ view: 'patch', marks: 1, text: `A sticky note says: ${note}` }] },
    });
    const sent = t.last('llm.start') as { context: string };
    expect(sent.context.length).toBeLessThanOrEqual(MAX_LLM_TEXT);
    expect(sent.context).toMatch(/You edit the live work/);
    expect(sent.context).toMatch(/A sticky note says: lyrics lyrics .* …\[cut\]/);
    expect(sent.context).toMatch(/too long to send: only its start is here/);
    expect(line(o.id).steps).toContain('skipped the end of long text to fit what the AI can take');

    const add = llm.run('and this', {
      sketch: { parts: [{ view: 'patch', marks: 1, text: note }] },
    });
    const steer = t.last('llm.steer') as { context: string };
    expect(steer.context.length).toBeLessThanOrEqual(MAX_LLM_TEXT);
    expect(steer.context).toMatch(/adds this while you work/);
    expect(line(add.id).steps).toEqual([
      'skipped the end of long text to fit what the AI can take',
    ]);

    // Notes that fit go as they are.
    t.done(o.id);
    llm.run('short');
    expect((t.last('llm.start') as { context: string }).context).not.toMatch(/\[cut\]/);
  });

  it('a long sticky note is cut alone: the marks after it, and what it is about, still reach the AI', () => {
    const marks = [
      'The person sketched on the patch; the marks are numbered on the picture:',
      `① yellow note “${'lyrics '.repeat(6430)}” on osc1 (Oscillator) (x 10, y 20, 180×120)`,
      '② yellow note “shorter” in empty space (x 300, y 20, 180×60)',
      '③ red arrow from osc1 (Oscillator) to filter1 (Lowpass)',
    ];
    const o = llm.run('hello with notes', {
      sketch: { parts: [{ view: 'patch', marks: 3, text: marks.join('\n') }] },
    });
    const sent = t.last('llm.start') as { context: string };
    expect(sent.context.length).toBeLessThanOrEqual(MAX_LLM_TEXT);
    const lines = sent.context.split('\n');
    expect(lines).toContain(marks[2]);
    expect(lines).toContain(marks[3]);
    expect(sent.context).toMatch(
      /① yellow note “lyrics lyrics .* …\[cut\]” on osc1 \(Oscillator\) \(x 10, y 20, 180×120\)\n/,
    );
    expect(sent.context).toMatch(/too long to send: only its start is here/);
    expect(line(o.id).steps).toContain('skipped the end of long text to fit what the AI can take');
    t.done(o.id);
  });

  it('stopped while the bridge could not hear it: once back, the request is stopped there too', () => {
    const o = llm.run('wobble the cutoff');
    t.online = false;
    expect(llm.stop()).toBe(true);
    expect(line(o.id).status).toBe('stopped');
    t.online = true;
    // The bridge still runs it; the page runs nothing now.
    t.emit({ t: 'welcome', running: [o.id] });
    expect(t.sent.filter(m => m.t === 'llm.stop')).toEqual([{ t: 'llm.stop', id: o.id }]);
    // A request the page still runs is left alone.
    const p = llm.run('wobble again');
    t.emit({ t: 'welcome', running: [p.id] });
    expect(t.sent.filter(m => m.t === 'llm.stop')).toHaveLength(1);
    expect(line(p.id).status).toBe('thinking');
  });

  it('a tool call for a request that already ended gets no answer', async () => {
    const o = llm.run('explain');
    t.done(o.id);
    t.emit({ t: 'tool.call', id: o.id, callId: 'late', tool: 'kit_get_patch', args: {} });
    await new Promise(r => setTimeout(r, 20));
    expect(t.results.filter(r => r.callId === 'late')).toEqual([]);
  });
});

describe('when something does not work', () => {
  it('describes a refused edit and keeps the successful retry in the request steps', async () => {
    const before = snapshot();
    const o = llm.run('add an output gain');
    await t.call(o.id, 'read', 'kit_get_patch', {});
    const ops = [
      { op: 'addNode', node: { id: 'chop1', type: 'kit.mul', values: { b: 1 } } },
      { op: 'connect', from: { node: 'gain1', port: 'out' }, to: { node: 'chop1', port: 'a' } },
      { op: 'connect', from: { node: 'chop1', port: 'out' }, to: { node: 'out1', port: 'left' } },
    ];
    const refused = await t.call(o.id, 'refused', 'kit_apply_ops', { ops });
    expect(refused.success).toBe(false);
    expect(refused.text).toMatch(/already connected/);
    expect(snapshot()).toBe(before);
    expect(line(o.id).steps).toEqual(['read the patch', 'an edit was refused']);

    const retry = await t.call(o.id, 'retry', 'kit_apply_ops', {
      ops: ops.map(op => (op.op === 'connect' ? { ...op, replace: true } : op)),
    });
    expect(retry.success).toBe(true);
    await t.call(o.id, 'finish', 'kit_finish', { summary: 'Added an output gain.' });
    t.done(o.id);
    expect(line(o.id).status).toBe('applied');
    expect(line(o.id).steps).toEqual([
      'read the patch',
      'an edit was refused',
      expect.stringMatching(/^\+ chop1.*✓$/),
    ]);
    expect(session.doc.value.nodes.chop1).toBeDefined();
  });

  it('describes a failed step without naming the tool', async () => {
    const o = llm.run('write code');
    const result = await t.call(o.id, 'write', 'kit_write_codebox', {
      node: 'missing',
      code: '',
    });
    expect(result.success).toBe(false);
    expect(line(o.id).steps).toEqual(['a step did not work']);
    t.done(o.id);
  });

  it('uses ordinary progress and failure words for an unknown tool', async () => {
    const o = llm.run('try a step');
    const result = t.call(o.id, 'unknown', 'kit_unknown', {});
    expect(line(o.id).activity).toBe('working…');
    expect((await result).success).toBe(false);
    expect(line(o.id).steps).toEqual(['a step did not work']);
    t.done(o.id);
  });

  it('an edit that does not compile lands nothing; the runtime gets the problem and can fix it', async () => {
    compileResult = {
      ok: false,
      message: 'boom',
      issues: [{ severity: 'error', code: 'compile', message: 'boom', node: 'lfo2' }],
    };
    const o = llm.run('wobble');
    const r = await t.call(o.id, 'c1', 'kit_apply_ops', WOBBLE);
    expect(r).toMatchObject({
      success: false,
      text: expect.stringMatching(/would not compile: boom[\s\S]*Nothing was applied/),
    });
    expect(session.doc.value.nodes.lfo2).toBeUndefined();
    compileResult = { ok: true, ms: 10 };
    expect((await t.call(o.id, 'c2', 'kit_apply_ops', WOBBLE)).success).toBe(true);
    t.done(o.id);
    expect(line(o.id).status).toBe('applied');
    expect(session.doc.value.nodes.lfo2).toBeDefined();
  });

  it('a failure says why and what to do (and that what landed stays)', async () => {
    const o = llm.run('wobble');
    await t.call(o.id, 'c1', 'kit_apply_ops', WOBBLE);
    t.done(o.id, 'failed', {
      message: 'The usage limit is reached.',
      fix: 'Wait for the limit to reset.',
      code: 'usageLimitExceeded',
    });
    expect(line(o.id)).toMatchObject({
      status: 'failed',
      message: expect.stringMatching(/usage limit/),
      fix: 'Wait for the limit to reset.',
      note: expect.stringMatching(/stays/),
    });
  });

  it('a request the bridge lost (it restarted) fails instead of waiting forever', () => {
    const o = llm.run('wobble');
    t.emit({ t: 'welcome', running: [] });
    expect(line(o.id)).toMatchObject({
      status: 'failed',
      message: expect.stringMatching(/restarted and lost/),
    });
    const p = llm.run('wobble again');
    t.emit({ t: 'welcome', running: [p.id] });
    expect(line(p.id).status).toBe('thinking');
  });

  it('what was being added to a request the bridge lost fails with it and does not run on its own', () => {
    const o = llm.run('make a pad');
    const add = llm.run('and make it darker');
    expect(t.last('llm.steer')).toMatchObject({ id: add.id, target: o.id });
    const starts = t.sent.filter(m => m.t === 'llm.start').length;
    t.emit({ t: 'welcome', running: [] });
    expect(line(o.id)).toMatchObject({
      status: 'failed',
      message: expect.stringMatching(/restarted and lost this request and what you added/),
    });
    expect(line(add.id)).toMatchObject({
      status: 'failed',
      live: false,
      message: expect.stringMatching(/Not added.*restarted/),
      fix: expect.stringMatching(/together with the request/),
    });
    expect(t.sent.filter(m => m.t === 'llm.start').length).toBe(starts);
    expect(llm.running).toBe(false);
  });
});

describe('the prompt sends every request to the LLM', () => {
  it.each([
    'write a granular codebox',
    'brighter',
    'longer release',
    'undo that',
    'more',
    'make it a part',
    'layer eight copies',
  ])('%s waits for the LLM instead of editing locally', text => {
    const before = snapshot();
    const undoSteps = session.history.size;
    const o: Outcome = requests.run(text);
    expect(o).toMatchObject({ route: 'llm', status: 'thinking' });
    expect(t.last('llm.start')!.text).toBe(text);
    expect(snapshot()).toBe(before);
    expect(session.history.size).toBe(undoSteps);
  });

  it('a short request while the LLM works steers the running request and preserves the patch', () => {
    const before = snapshot();
    const busy = requests.run('slow please');
    const added = requests.run('longer release');
    expect(added).toMatchObject({ status: 'thinking', route: 'llm' });
    expect(t.last('llm.steer')).toMatchObject({
      id: added.id,
      target: busy.id,
      text: expect.stringMatching(/longer release$/),
    });
    t.event(added.id, { kind: 'steered', target: busy.id });
    expect(line(added.id)).toMatchObject({ status: 'merged', route: 'llm' });
    expect(line(busy.id).status).toBe('thinking');
    expect(snapshot()).toBe(before);
  });

  it('an unavailable LLM explains the failure without interpreting the phrase or changing the patch', () => {
    t.status.value = {
      state: 'error',
      detail: 'Runtime stopped unexpectedly.',
      fix: 'Run `vp run doctor`.',
    };
    const before = snapshot();
    const undoSteps = session.history.size;
    const o = requests.run('brighter');
    expect(o).toMatchObject({
      status: 'failed',
      route: 'llm',
      message: expect.stringMatching(/not available: Runtime stopped unexpectedly.*doctor/),
    });
    expect(t.sent).toEqual([]);
    expect(snapshot()).toBe(before);
    expect(session.history.size).toBe(undoSteps);
  });

  it('a missing LLM controller fails without changing the patch; blank input sends no request', () => {
    session.llm = null;
    const before = snapshot();
    expect(requests.run('undo that')).toMatchObject({
      status: 'failed',
      route: 'llm',
      message: expect.stringMatching(/AI is not available/),
    });
    expect(requests.run('  ')).toMatchObject({ status: 'nothing', route: 'none', text: '' });
    expect(t.sent).toEqual([]);
    expect(snapshot()).toBe(before);
  });
});
