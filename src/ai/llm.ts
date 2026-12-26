// The LLM request controller. A request goes to the agent runtime through the
// host's AI; the runtime works on the live work with the kit_* tools, which run
// here in the page (src/ai/llm-workspace.ts). Each edit to the patch or the screen
// is tried on a copy first; one that validates and compiles lands at once, so the person sees and hears the
// request being built. The person keeps playing and editing meanwhile; an edit
// that no longer fits goes back to the runtime.
//
// One request runs at a time; another one sent while it works is added to the
// running turn. Each work has one conversation, which the runtime keeps: den-kit
// keeps only which conversation is the work's (src/ai/session.ts), and a request
// goes on with it. What the person attached, sketched and looks at comes along as
// den-kit's notes; text in them too long to send is cut, and the request says so.
// Stopping the request also drops what was still being added to it and what
// is waiting for it to stop (what already landed stays, ⌘Z takes it back);
// loading another work, or undoing the request's edit while it runs, stops it
// too. A request the bridge refuses fails at once with the reason. A request is
// shown only in the panel of the work it is about. A request this page stopped
// while the bridge could not hear it is stopped there once the page is back; one
// the bridge lost (it restarted) fails, with what was being added to it, and none
// of it runs on its own.
//
// Sub-agents are the runtime's: the request's AI starts them, and den-kit knows
// them by the runtime's id on their tool calls. A sub-agent says what it will
// change with kit_claim_scope before it edits; den-kit holds every agent to its
// scope on every edit (src/ai/scope.ts), and scopes of agents working at the same
// time do not overlap. All their edits land in the same request: one ⌘Z.
import { assetsOf } from '../work/ui.ts';
import { shippedPath } from '../work/files.ts';
import { ref, shallowRef, watch } from 'vue';
import type { AiSession } from './session.ts';
import { randomId } from '../work/schema.ts';
import type { Intent } from '../work/ops.ts';
import type { ChangeKey, ReadAt } from '../work/changes.ts';
import {
  CompileClient,
  CompileFailure,
  compileInputs,
  type WorkerLike,
} from '../sound/compile/compile-client.ts';
import { RenderClient, type RenderWorkerLike } from '../sound/compile/render-client.ts';
import type { AI, LlmInbound } from '../host/ai.ts';
import type { KeyNames } from '../host/keys.ts';
import { MAX_REQUEST, type AgentLane, type AiRequests, type Outcome } from './requests.ts';
import { developerInstructions } from './llm-spec.ts';
import { availableBlocks, LlmWorkspace, type WorkspaceDeps } from './llm-workspace.ts';
import { handEdits } from './plugin-tools.ts';
import { describeAttachments } from './attachments.ts';
import type { Attachment } from './attachments.ts';
import { handEditsSince } from './conversation.ts';
import { viewPicture } from '../screen/picture.ts';
import { SHOWCASE_ASSETS } from '../screen/showcase/assets.ts';
import {
  changes,
  describeScope,
  heldByOthers,
  made,
  outside,
  parseScope,
  scopesOverlap,
  seamOf,
  shortScope,
  touched,
  type Holding,
} from './scope.ts';
import {
  MAX_LLM_IMAGES,
  MAX_LLM_TEXT,
  MAX_TOOL_IMAGE,
  type LlmEvent,
  type TokenUsage,
  type ToolOutput,
} from '../host/ai.ts';
import { seeingText, VIEW_TARGET } from './seeing.ts';
import type { SentSketch, SketchPart } from './sketch.ts';
import CompilerWorker from '../sound/compile/compiler.worker.ts?worker';

export type LlmTransport = Pick<
  AI,
  | 'llmStart'
  | 'llmSteer'
  | 'llmStop'
  | 'llmForget'
  | 'toolResult'
  | 'conversation'
  | 'onLlm'
  | 'telemetry'
  | 'state'
  | 'wording'
>;

export interface LlmOptions {
  /** Replace workspace dependencies (tests). */
  deps?: Partial<WorkspaceDeps>;
  createCompileWorker?: () => WorkerLike;
  createRenderWorker?: () => RenderWorkerLike;
  /** After Esc, how long to wait for the runtime to confirm before ending the request here. */
  stopGraceMs?: number;
}

/** What an AI just changed: the views outline it in the AI's colour for a moment. */
export interface Touch {
  ids: string[];
  color: string;
  /** The colour of text drawn on `color`, such as the AI's name. */
  ink: string;
  name: string;
  at: number;
}
export const TOUCH_MS = 2000;

/** Lane colours of sub-agents, from the editor's tokens (the request's own AI uses the accent). */
export const AGENT_COLORS = [
  'var(--lane-1)',
  'var(--lane-2)',
  'var(--lane-3)',
  'var(--lane-4)',
] as const;
/** Text on a sub-agent's lane colour, and on the accent. */
const LANE_INK = 'var(--text-on-lane)';
const LEAD_INK = 'var(--text-on-accent)';

type AgentStatus = AgentLane['status'];
interface Agent {
  /** "request" for the AI the person asked; a sub-agent: the runtime's id for it. */
  id: string;
  name: string;
  color: string;
  ink: string;
  ws: LlmWorkspace;
  calls: Map<string, Promise<ToolOutput>>;
  activeTools: Map<string, string>;
  reportedSteps: number;
  started: number;
  firstLanded: number | null;
  ended: number | null;
  status: AgentStatus;
  message: string;
  activity?: string;
  steps: string[];
  tools: number;
  usage: TokenUsage | null;
  /** What this request used of it, when the runtime says. */
  spent: TokenUsage | null;
  /** What it made: always its own to change. */
  owned: Set<string>;
  /** A sub-agent's claimed scope. */
  holding?: Holding;
  error?: string;
}

interface NewWork {
  open: () => void;
  failed: (message: string) => void;
  progress?: (message: string) => void;
  thread?: string;
  opening?: boolean;
}

interface Turn {
  /** The request's id (its line in the history). */
  id: string;
  line: Outcome;
  started: number;
  epoch: number;
  /** The work it is about. */
  work: string;
  /** Keep the previous work open until the runtime accepts this new request. */
  newWork?: NewWork;
  /** The AI the person asked. */
  lead: Agent;
  /** Sub-agents, by the runtime's id for them. */
  agents: Map<string, Agent>;
  /** The person's sketches in this request: with the request and what they added while it ran. */
  sketch: SketchPart[];
  /** Exact addresses from the person's own words, shared by all agents on this request. */
  assetUrls: Set<string>;
  stopping: boolean;
  stopTimer: ReturnType<typeof setTimeout> | null;
  /** Why it was stopped by something other than Esc. */
  stopNote?: string;
  firstChange: number | null;
  /** It runs in a new conversation because the work's earlier one could not be opened or was too long. */
  fresh: boolean;
  /** How full the context window was at the last model call, in percent; null until the runtime says. */
  windowPercent: number | null;
}

/** Only whole URLs in the request itself. Work context and attachments travel separately. */
function requestAssetUrls(text: string) {
  return text.split(/\s+/).filter(word => {
    if (!/^https?:\/\//i.test(word)) return false;
    const url = URL.parse(word);
    return url && !url.username && !url.password;
  });
}

const MAX_STEPS = 12;
const MAX_AGENT_STEPS = 30;
/** What the panel shows while a tool runs (every tool has one; a unit test checks). */
export const TOOL_ACTIVITY: Record<string, string> = {
  kit_get_patch: 'reading the patch…',
  kit_list_blocks: 'looking up modules…',
  kit_describe_block: 'looking up a module…',
  kit_apply_ops: 'editing…',
  kit_write_codebox: 'writing code…',
  kit_listen: 'listening…',
  kit_finish: 'finishing…',
  kit_bash: 'running a command…',
  kit_read_file: 'reading a file…',
  kit_write_file: 'writing a file…',
  kit_get_plugin: 'reading the plugin screen…',
  kit_ui_reference: 'looking up how screens are built…',
  kit_look: 'looking at the screen…',
  kit_view_picture: 'looking at a picture…',
  kit_import_asset: 'importing a file…',
  kit_claim_scope: 'claiming its part…',
  kit_feedback_draft: 'drafting feedback…',
};
const TOOL_DONE: Record<string, string> = {
  kit_get_patch: 'read the patch',
  kit_list_blocks: 'looked up modules',
  kit_describe_block: 'looked up a module',
  kit_get_plugin: 'read the plugin screen',
  kit_ui_reference: 'looked up the screen reference',
  kit_read_file: 'read a file',
};
const keptNote = (keys: KeyNames) =>
  `What it already changed stays; ${keys.name('mod+Z')} takes it back.`;
const CUT_STEP = 'skipped the end of long text to fit what the AI can take';
const CUT = ' …[cut]';
const CUT_NOTE =
  '[den-kit] Text that ends in “…[cut]” was too long to send: only its start is here.';

/** How much of a line after its last closing quote stays when the line is cut. */
const CUT_TAIL = 200;

/**
 * den-kit's notes, within what the runtime takes (MAX_LLM_TEXT): when they are longer, their longest
 * lines are cut to the same length, and a note says so. A sketch has a line for each mark, so a long
 * sticky note is cut alone and the marks after it stay; a line that quotes text is cut inside the
 * quote, so what follows it (what the mark is about, and where it is) stays too.
 */
function fitNotes(notes: string, max = MAX_LLM_TEXT): { text: string; cut: boolean } {
  if (notes.length <= max) return { text: notes, cut: false };
  const lines = notes.split('\n').map(line => {
    const quote = line.lastIndexOf('”');
    const tail = quote >= 0 && line.length - quote <= CUT_TAIL ? line.slice(quote) : '';
    return { text: line.slice(0, line.length - tail.length), tail };
  });
  // The lines and CUT_NOTE, one per line.
  const room = max - CUT_NOTE.length - lines.length;
  const size = (cap: number) =>
    lines.reduce(
      (n, l) => n + (l.text.length > cap ? cap + CUT.length : l.text.length) + l.tail.length,
      0,
    );
  let lo = 0;
  let hi = lines.reduce((n, l) => Math.max(n, l.text.length), 0);
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (size(mid) <= room) lo = mid;
    else hi = mid - 1;
  }
  const text = [
    ...lines.map(l => (l.text.length > lo ? l.text.slice(0, lo) + CUT : l.text) + l.tail),
    CUT_NOTE,
  ].join('\n');
  return { text: text.slice(0, max), cut: true };
}

/** Pictures that go with a message (at most MAX_LLM_IMAGES). */
const pictures = (images: readonly string[]): string[] | undefined =>
  images.length ? images.slice(0, MAX_LLM_IMAGES) : undefined;
/** The pictures of sketches. */
const imagesOf = (parts: readonly SketchPart[] | undefined) =>
  pictures((parts ?? []).flatMap(p => (p.image ? [p.image] : [])));
/** Sketches in words, one [den-kit] note per view. */
const sketchLines = (parts: readonly SketchPart[] | undefined) =>
  (parts ?? [])
    .filter(p => p.text)
    .map(p => `[den-kit] ${p.text}`)
    .join('\n');

export class LlmController {
  /** A request is running. */
  readonly busy = ref(false);
  /** What the AIs of the running request just changed (newest last). */
  readonly touches = shallowRef<Touch[]>([]);
  private turn: Turn | null = null;
  /** Requests waiting for the running request to end (an addition that came too late). */
  private queue: Outcome[] = [];
  private steering = new Map<string, Outcome>();
  /**
   * When the request's AI last started a turn of this work's conversation (for "since your last
   * turn"). Unset after one that was too long, as the next may start without what was said.
   */
  private lastStarted = new Map<string, number>();
  /** Each agent checks its edits on its own compiler (the request's AI keeps one between requests). */
  private compilers = new Map<string, CompileClient>();
  private renderer: RenderClient | null = null;
  readonly session: AiSession;
  private readonly requests: AiRequests;
  private readonly bridge: LlmTransport;
  private readonly options: LlmOptions;
  private readonly stopWatching: Array<() => void> = [];

  constructor(
    session: AiSession,
    requests: AiRequests,
    bridge: LlmTransport,
    options: LlmOptions = {},
  ) {
    this.session = session;
    this.requests = requests;
    this.bridge = bridge;
    this.options = options;
    bridge.onLlm(m => this.inbound(m));
    // Another work was loaded: the request was about the old one.
    this.stopWatching.push(
      watch(
        () => session.loadEpoch.value,
        () => {
          const turn = this.turn;
          if (!turn || turn.newWork?.opening) return;
          // What waited for the request was about the old work too.
          if (session.doc.value.id !== turn.work) {
            this.steering.clear();
            this.queue = [];
          }
          this.stop('A different patch was loaded, so it stopped.');
        },
        { flush: 'sync' },
      ),
    );
    // ⌘Z on what the running request just did: the person does not want it to go on.
    this.stopWatching.push(
      session.onHistory((kind, tx) => {
        const turn = this.turn;
        if (!turn || tx.author.kind !== 'ai-llm' || tx.author.take !== turn.id) return;
        this.update(turn, { undone: kind === 'undo' });
        if (kind === 'undo') this.stop('You undid its edit, so it stopped.');
      }),
    );
  }

  get ready() {
    return this.runtime?.state === 'ok';
  }
  private get runtime() {
    const state = this.bridge.state.value;
    return state.connection === 'online' ? state.runtime : null;
  }
  get off() {
    return !this.runtime || this.runtime.state === 'setup';
  }
  get running() {
    return this.turn !== null;
  }

  /** Why the LLM cannot take a request right now. */
  reason(): string {
    return this.bridge.wording.unavailable(this.bridge.state.value);
  }

  startWork(text: string, where: Outcome['where'], pending: NewWork) {
    if (this.turn) return pending.failed('Finish the current request first.');
    if (!this.ready) return pending.failed(this.reason());
    this.start(
      {
        id: randomId('rq'),
        text: text.trim().slice(0, MAX_REQUEST),
        via: 'typed',
        status: 'thinking',
        route: 'llm',
        ms: 0,
        where,
      },
      pending,
    );
  }

  /** Send a request with its attachments. Always returns its history line. */
  run(
    text: string,
    options: {
      via?: 'typed' | 'voice';
      attached?: Attachment[];
      /** The person's rough sketch. */ sketch?: SentSketch;
    } = {},
  ): Outcome {
    const line: Outcome = {
      id: randomId('rq'),
      text: text.trim().slice(0, MAX_REQUEST),
      via: options.via,
      status: 'thinking',
      route: 'llm',
      ms: 0,
      attached: options.attached?.length ? options.attached : undefined,
      where: this.requests.where(),
      ...(options.sketch ? { sketch: options.sketch } : {}),
    };
    // The marks stay (dimmed) while the request runs.
    if (options.sketch?.ids?.length) this.session.markSent(options.sketch.ids, line.id);
    const taken = this.take(line);
    if (taken) return taken;
    this.session.releaseSent(line.id, true);
    const failed: Outcome = { ...line, status: 'failed', message: this.reason() };
    this.requests.upsert(failed);
    this.requests.tell({ kind: 'refused', line: failed });
    return failed;
  }

  /** Send a prompt with its attachments and sketch; null when the LLM is not available. */
  take(line: Outcome): Outcome | null {
    if (!line.text || !this.ready || this.turn?.newWork) return null;
    if (this.turn && !this.turn.stopping) return this.steer(line);
    if (this.turn) {
      const waiting = {
        ...line,
        status: 'thinking' as const,
        route: 'llm' as const,
        live: true,
        message: 'waits for the running request to stop…',
      };
      this.queue.push(waiting);
      this.requests.upsert(waiting);
      return waiting;
    }
    return this.start(line);
  }

  /**
   * A user stop (no `note`): stop the running request, sub-agents included, and the requests waiting for it;
   * what already landed stays (⌘Z takes it back). `note`: why something else stopped it.
   */
  stop(note?: string): boolean {
    const turn = this.turn;
    if (!turn) return false;
    const dropped = note === undefined ? this.dropQueue() : 0;
    if (turn.stopping) return dropped > 0;
    turn.stopping = true;
    turn.stopNote = note;
    this.update(turn, { activity: 'stopping…' });
    if (this.bridge.state.value.connection !== 'online' || !this.bridge.llmStop(turn.id)) {
      this.finish(turn, { kind: 'done', status: 'interrupted', ms: 0 });
      return true;
    }
    turn.stopTimer = setTimeout(() => {
      if (this.turn === turn) this.finish(turn, { kind: 'done', status: 'interrupted', ms: 0 });
    }, this.options.stopGraceMs ?? 15000);
    return true;
  }

  /** The requests waiting for the running one end without starting. */
  private dropQueue(): number {
    const queue = this.queue;
    this.queue = [];
    for (const line of queue) {
      this.session.releaseSent(line.id, true);
      this.requests.upsert({
        ...line,
        status: 'stopped',
        live: false,
        message: 'Not started: it was stopped before it began.',
      });
    }
    return queue.length;
  }

  dispose() {
    for (const stop of this.stopWatching) stop();
    for (const c of this.compilers.values()) c.dispose();
    this.compilers.clear();
    this.renderer?.dispose();
    this.renderer = null;
  }

  // ---- turns ----------------------------------------------------------------------------
  private agentsOf(turn: Turn): Agent[] {
    return [turn.lead, ...turn.agents.values()];
  }

  private start(line: Outcome, newWork?: NewWork): Outcome {
    const started = performance.now();
    const work = this.session.doc.value.id;
    const turn: Turn = {
      id: line.id,
      started,
      epoch: this.session.loadEpoch.value,
      work,
      newWork,
      line: {
        ...line,
        status: 'thinking',
        route: 'llm',
        live: true,
        steps: [],
        activity: 'starting…',
        message: undefined,
      },
      lead: null as unknown as Agent,
      agents: new Map(),
      sketch: [...(line.sketch?.parts ?? [])],
      assetUrls: new Set(requestAssetUrls(line.text)),
      stopping: false,
      stopTimer: null,
      firstChange: null,
      fresh: false,
      windowPercent: null,
    };
    turn.lead = this.makeAgent(turn, {
      id: 'request',
      name: 'AI',
      color: 'var(--accent)',
      ink: LEAD_INK,
    });
    this.turn = turn;
    this.busy.value = true;
    this.show(turn);
    this.requests.tell({ kind: 'started', request: turn.id, line: turn.line });
    this.send(turn, line);
    return turn.line;
  }

  /** Send the request in the work's conversation (the runtime opens it again by its id). */
  private send(turn: Turn, line: Outcome) {
    const thread = turn.newWork ? null : this.session.conversation.value;
    // The previous patch, its conversation, selections and edits stay out of a new request.
    const context = fitNotes(
      turn.newWork
        ? '[den-kit] Start a new patch.' + (line.where ? ' ' + this.whereText(line) : '')
        : this.context(line, !!thread, turn.work),
    );
    if (context.cut) this.step(turn, turn.lead, CUT_STEP);
    if (!turn.newWork) this.lastStarted.set(turn.work, Date.now());
    const ctx = {
      subAgents: this.runtime?.state === 'ok' ? this.runtime.capabilities.subAgents : 0,
      workspace: !!this.session.pod?.available,
    };
    const sent = this.bridge.llmStart(
      turn.id,
      line.text,
      // Instructions are sent every time: a new conversation starts with them.
      developerInstructions(this.blocks(), ctx),
      thread ?? undefined,
      {
        context: context.text,
        images: imagesOf(line.sketch?.parts),
        workspace: ctx.workspace,
        ...(turn.newWork ? { newWork: true } : {}),
      },
    );
    if (!sent)
      this.finish(turn, {
        kind: 'done',
        status: 'failed',
        error: { message: 'The AI bridge is not connected.' },
        ms: 0,
      });
  }

  private makeAgent(
    turn: Turn,
    spec: { id: string; name: string; color: string; ink: string },
  ): Agent {
    const agent: Agent = {
      ...spec,
      ws: null as unknown as LlmWorkspace,
      calls: new Map(),
      activeTools: new Map(),
      reportedSteps: 0,
      started: performance.now(),
      firstLanded: null,
      ended: null,
      status: 'working',
      message: '',
      steps: [],
      tools: 0,
      usage: null,
      spent: null,
      owned: new Set<string>(),
    };
    agent.ws = new LlmWorkspace(this.deps(turn, agent), turn.lead?.ws);
    return agent;
  }

  /** A sub-agent, known from its first event or tool call. */
  private subAgent(turn: Turn, id: string, name?: string): Agent {
    let agent = turn.agents.get(id);
    if (!agent) {
      const n = turn.agents.size;
      agent = this.makeAgent(turn, {
        id,
        name: name || `Agent ${n + 1}`,
        color: AGENT_COLORS[n % AGENT_COLORS.length]!,
        ink: LANE_INK,
      });
      turn.agents.set(id, agent);
      this.step(turn, turn.lead, `started ${agent.name}`);
      this.syncLanes(turn);
    } else if (name && agent.name !== name && !agent.holding) {
      // The runtime's name for it, unless it named itself when it claimed its scope.
      agent.name = name;
      this.syncLanes(turn);
    }
    return agent;
  }

  private steer(line: Outcome): Outcome {
    const turn = this.turn!;
    // A sketch added to the running request stays (dimmed) until the request ends.
    if (line.sketch?.parts.length) {
      turn.sketch.push(...line.sketch.parts);
      if (line.sketch.ids?.length) this.session.markSent(line.sketch.ids, turn.id);
    }
    const context = fitNotes(
      ['[den-kit] The person adds this while you work.', this.notes(line)]
        .filter(Boolean)
        .join('\n'),
    );
    const steer: Outcome = {
      ...line,
      status: 'thinking',
      route: 'llm',
      live: true,
      message: 'adding this to the running request…',
      ...(context.cut ? { steps: [CUT_STEP] } : {}),
    };
    this.steering.set(steer.id, steer);
    this.requests.upsert(steer);
    if (
      !this.bridge.llmSteer(steer.id, turn.id, line.text, {
        context: context.text,
        images: imagesOf(line.sketch?.parts),
      })
    )
      this.later(steer);
    return steer;
  }

  /** Run after the current request (an addition that arrived as it ended). */
  private later(line: Outcome) {
    this.steering.delete(line.id);
    if (line.sketch?.ids?.length) this.session.markSent(line.sketch.ids, line.id);
    const waiting: Outcome = {
      ...line,
      status: 'thinking',
      live: true,
      message: 'waits for the running request…',
    };
    this.queue.push(waiting);
    this.requests.upsert(waiting);
    if (!this.turn) this.next();
  }

  private next() {
    const line = this.queue.shift();
    if (!line) return;
    if (!this.ready) {
      this.session.releaseSent(line.id, true);
      this.requests.upsert({ ...line, status: 'failed', live: false, message: this.reason() });
      this.next();
      return;
    }
    this.start(line);
  }

  /** den-kit's notes about the moment of a request: what the person attached, where they are, what they look at, their sketch. */
  private notes(line: Outcome): string {
    const attached = line.attached?.length
      ? `[den-kit] The person attached (points at) these: ${describeAttachments(line.attached)}. The request is about them: change these unless they clearly ask for something new.`
      : '';
    return [
      attached,
      line.where ? `[den-kit] ${this.whereText(line)}` : '',
      `[den-kit] ${this.seeingLine()}`,
      sketchLines(line.sketch?.parts),
    ]
      .filter(Boolean)
      .join('\n');
  }

  /** The notes a new request comes with: the notes, and the person's own edits since the conversation's last turn. */
  private context(line: Outcome, goingOn: boolean, work: string): string {
    const parts = [
      `[den-kit] You edit the live work; each edit that checks out lands at once${goingOn ? '. It may have changed since your last turn, so read it again' : ''}.`,
    ];
    // The person's own edits: since the conversation's last turn, or (a new conversation) all of them.
    const since = goingOn ? (this.lastStarted.get(work) ?? 0) : 0;
    const hand = handEditsSince(this.session.history.entries(), since);
    if (hand)
      parts.push(
        `[den-kit] The person edited by hand${goingOn ? ' since your last turn' : ''}: ${hand}.`,
      );
    return [...parts, this.notes(line)].join('\n');
  }

  /** What the person is looking at now, in one line. */
  private seeingLine(): string {
    const s = this.session;
    return seeingText(s.seeingNow(), s.doc.value, s.catalog, {
      selection: s.selection.value,
      held: s.heldNotes.value,
      inside: s.scope.value,
      shared: !!s.screen.source,
    });
  }

  private whereText(line: Outcome): string {
    const w = line.where!;
    return `The person is inside part "${w.name}" (part ${w.part}, entered through ${w.path.join(' › ')}). The request is about this part unless they clearly say otherwise: add modules with "inside": "${w.part}", show knobs on it with addParam; the parameters of the use they came through are set on ${w.path.at(-1)}. An edit inside changes every use of the part.`;
  }

  private blocks(): string {
    return availableBlocks(this.session.catalog)
      .map(d => `${d.type} — ${d.title} (${d.category}): ${d.summary}`)
      .join('\n');
  }

  /** What the workspace of `agent` may do; landing works only while its request runs, on the work it started on. */
  private deps(turn: Turn, agent: Agent): WorkspaceDeps {
    const sub = agent !== turn.lead && agent.id !== 'request';
    return {
      catalog: this.session.catalog,
      verifyEdits: this.runtime?.state === 'ok' && this.runtime.capabilities.verifyEdits,
      images: this.runtime?.state === 'ok' && this.runtime.capabilities.images,
      read: () => this.session.doc.value,
      myParts: () => this.session.myParts.value,
      land: (intents, label, seen, reread) => this.land(turn, agent, intents, label, seen, reread),
      compile: async (generated, doc) => {
        try {
          const artifact = await this.compilerFor(agent).compile(
            generated,
            compileInputs(doc, generated),
          );
          this.session.compiler.prime(artifact); // the live work then swaps it in without compiling again
          return { ok: true, ms: artifact.compileMs };
        } catch (error) {
          if (error instanceof CompileFailure)
            return { ok: false, message: error.message, issues: error.issues };
          return {
            ok: false,
            message: error instanceof Error ? error.message : String(error),
            issues: [],
          };
        }
      },
      render: request => this.checkRenderer().render(request),
      readAsset: asset => this.session.assets.read(asset),
      // The picture goes as a PNG data URL (4 characters for every 3 bytes), which must fit the bridge.
      look: (doc, picture) =>
        this.session.look({
          doc,
          picture,
          maxBytes: Math.floor((MAX_TOOL_IMAGE - 'data:image/png;base64,'.length) / 4) * 3,
        }),
      viewPicture: async id => {
        const asset = assetsOf(this.session.doc.value.files)[id] ?? SHOWCASE_ASSETS[id];
        const url =
          this.session.assetUrls.value[id] ?? (asset?.url ? shippedPath(asset.url) : null);
        if (!url) return null;
        try {
          return await viewPicture(url);
        } catch {
          return null;
        }
      },
      handEdits: () =>
        handEdits(this.session.history.entries(), this.session.doc.value, this.session.catalog),
      feedback: this.session.feedback,
      pod: this.session.pod?.access(),
      scope: (before, after) => this.scopeCheck(turn, agent, before, after),
      project: () => this.projectCheck(turn, agent),
      claim: args => this.claim(turn, agent, args),
      working: sub
        ? undefined
        : () =>
            [...turn.agents.values()].filter(a => a.status === 'working').map(a => `“${a.name}”`),
      seen: async view => {
        const s = this.session;
        const looking = VIEW_TARGET[s.seeingNow().view] ?? 'other';
        const text = this.seeingLine();
        if (!s.screen.source)
          return {
            text,
            looking,
            reason: 'The person has not shared their screen with you (they can, in the AI panel).',
          };
        const which = view ?? (looking === 'other' ? 'window' : looking);
        if (which !== 'window' && which !== looking)
          return {
            text,
            looking,
            reason: `The person is not looking at the ${which} now, so it is not on their screen.`,
          };
        const rect = s.viewRect(which === 'window' ? 'window' : which);
        if (!rect) return { text, looking, reason: `The ${which} is not on the screen now.` };
        try {
          return { text, looking, picture: await s.screen.picture(rect, 1280) };
        } catch (error) {
          return {
            text,
            looking,
            reason: `The picture could not be taken (${error instanceof Error ? error.message : String(error)}).`,
          };
        }
      },
      canImport: url => !this.inactive(turn, agent) && turn.assetUrls.has(url),
      importFile: (url, name) => this.session.importFromUrl(url, name, 'same-origin'),
      ...this.options.deps,
    };
  }

  private inactive(turn: Turn, agent: Agent) {
    if (this.turn !== turn || turn.stopping || agent.status !== 'working')
      return 'This request was stopped.';
    if (this.session.loadEpoch.value !== turn.epoch) return 'A different patch was loaded.';
    return null;
  }

  private land(
    turn: Turn,
    agent: Agent,
    intents: Intent[],
    label: string,
    seen: ReadAt,
    reread?: (keys: ChangeKey[]) => string,
  ): { ok: true } | { ok: false; message: string; conflict?: true } {
    const inactive = this.inactive(turn, agent);
    if (inactive) return { ok: false, message: inactive };
    const before = this.session.doc.value;
    const r = this.session.commit(intents, {
      author: {
        kind: 'ai-llm',
        take: turn.id,
        trace: agent === turn.lead ? turn.id : `${turn.id}:${agent.id}`,
        // Calls of one agent can run side by side: only a call that runs alone is known to be the one.
        ...(agent.activeTools.size === 1 ? { call: [...agent.activeTools.keys()][0] } : {}),
      },
      label: `AI: ${label}`,
      group: turn.id,
      seen,
      reread,
    });
    if (!r.ok)
      return r.error.code === 'conflict'
        ? { ok: false, message: `${r.error.message} ${r.error.hint ?? ''}`.trim(), conflict: true }
        : {
            ok: false,
            message: `${r.error.message}${r.error.hint ? ` ${r.error.hint}` : ''} (the person may have changed the work meanwhile).`,
          };
    if (r.ops.length) {
      if (!turn.line.txId) this.update(turn, { txId: this.session.history.peek()?.id });
      const now = performance.now();
      agent.firstLanded ??= now;
      turn.firstChange ??= now;
      const list = changes(before, this.session.doc.value, this.session.catalog);
      for (const id of [...r.created, ...made(list)]) agent.owned.add(id);
      if (turn.agents.size) this.touch(agent, touched(list));
    }
    return { ok: true };
  }

  /** kit_claim_scope: an agent says what it will change; it may not overlap what another working agent holds. */
  private claim(turn: Turn, agent: Agent, args: unknown): ToolOutput {
    if (this.turn !== turn || turn.stopping)
      return { success: false, text: 'This request was stopped.' };
    const a = (args && typeof args === 'object' ? args : {}) as Record<string, unknown>;
    const doc = this.session.doc.value;
    const parsed = parseScope(a.scope, doc);
    if ('error' in parsed) return { success: false, text: parsed.error };
    for (const other of this.agentsOf(turn)) {
      if (other === agent || other.status !== 'working' || !other.holding) continue;
      const overlap = scopesOverlap(parsed.scope, other.holding.scope, doc);
      if (overlap)
        return {
          success: false,
          text: `It overlaps what “${other.name}” holds while it works (${overlap}). Its scope: ${describeScope(other.holding.scope)}. Claim another part, or wait until it is done.`,
        };
    }
    if (typeof a.name === 'string' && a.name.trim() && agent !== turn.lead)
      agent.name = a.name.trim().slice(0, 40);
    agent.holding = {
      scope: parsed.scope,
      owned: agent.owned,
      // What existed when it claimed its part stays as it is (others rely on those names).
      seam: seamOf(doc, this.session.catalog),
    };
    this.syncLanes(turn);
    return {
      success: true,
      text: `Your scope: ${describeScope(parsed.scope)}. Edits outside it are refused; while you work, nobody else changes it.`,
    };
  }

  /** Why an edit is outside what this agent may change now (a sub-agent: its scope; anyone: not what another working agent holds). */
  private scopeCheck(
    turn: Turn,
    agent: Agent,
    before: Parameters<typeof outside>[0],
    after: Parameters<typeof outside>[1],
  ): string | null {
    if (agent !== turn.lead) {
      if (!agent.holding)
        return 'Say what you will change first: call kit_claim_scope with your scope, then edit.';
      const reasons = outside(before, after, this.session.catalog, agent.holding);
      if (reasons.length)
        return `It is outside your scope: ${reasons.join('; ')}. Your scope: ${describeScope(agent.holding.scope)}. Change only that; say what you need elsewhere in your report.`;
    }
    const others = this.agentsOf(turn).filter(
      a => a !== agent && a.status === 'working' && a.holding,
    );
    if (!others.length) return null;
    const reasons = heldByOthers(
      before,
      after,
      this.session.catalog,
      others.map(a => ({ name: a.name, holding: a.holding! })),
    );
    return reasons.length
      ? `It touches what another agent holds while it works: ${reasons.join('; ')}. Wait until it is done, or ask it.`
      : null;
  }

  private projectCheck(turn: Turn, agent: Agent): string | null {
    if (agent !== turn.lead && !agent.holding?.scope.project)
      return 'The screen project is not in your scope. Claim it with kit_claim_scope ("project": "all") if your part needs it.';
    const holder = this.agentsOf(turn).find(
      a => a !== agent && a.status === 'working' && a.holding?.scope.project,
    );
    return holder
      ? `The screen project is held by “${holder.name}” while it works. Wait until it is done.`
      : null;
  }

  // Edits are checked and rendered on their own workers, so the live work never waits for them.
  // The request's AI keeps its compiler between requests; a sub-agent's goes when it ends.
  private compilerFor(agent: Agent): CompileClient {
    let compiler = this.compilers.get(agent.id);
    if (!compiler) {
      compiler = new CompileClient({
        createWorker:
          this.options.createCompileWorker ?? (() => new CompilerWorker() as unknown as WorkerLike),
      });
      this.compilers.set(agent.id, compiler);
    }
    return compiler;
  }
  private checkRenderer(): RenderClient {
    this.renderer ??= new RenderClient({
      createWorker:
        this.options.createRenderWorker ??
        (() => new CompilerWorker() as unknown as RenderWorkerLike),
    });
    return this.renderer;
  }

  // ---- from the host -------------------------------------------------------------------
  private inbound(m: LlmInbound) {
    if (m.t === 'welcome') {
      const turn = this.turn;
      // Back after a disconnect: a request the host still runs that this page does not (it was
      // stopped here while the host could not hear it) is stopped there too.
      for (const id of m.running) if (id !== turn?.id) this.bridge.llmStop(id);
      // A request the host no longer knows was lost (it restarted).
      if (turn && !m.running.includes(turn.id)) {
        // What was being added to it is lost with it and does not run on its own: the person sends
        // the request again with it. The host words it, as it words the request's failure.
        const steers = [...this.steering.values()];
        this.steering.clear();
        const lost = this.bridge.wording.failure({
          message: 'Not added: the AI bridge restarted and lost the request.',
          fix: 'Send it again together with the request.',
        });
        for (const line of steers)
          this.requests.upsert({
            ...line,
            status: 'failed',
            live: false,
            message: lost.message,
            fix: lost.fix,
          });
        this.finish(turn, {
          kind: 'done',
          status: 'failed',
          error: {
            message: steers.length
              ? 'The AI bridge restarted and lost this request and what you added to it. Send it again with what you added.'
              : 'The AI bridge restarted and lost this request. Send it again.',
          },
          ms: 0,
        });
      }
      return;
    }
    const turn = this.turn;
    if (m.t === 'error') {
      const message = this.bridge.wording.failure({ message: m.message }).message;
      if (turn && m.ref === turn.id) this.update(turn, { note: message });
      return;
    }
    if (m.t === 'tool.call') {
      if (turn && m.id === turn.id) {
        if (turn.newWork) {
          this.bridge.toolResult(turn.id, m.callId, {
            success: false,
            text: 'The new work is not open.',
          });
          return;
        }
        const agent = m.agent ? this.subAgent(turn, m.agent) : turn.lead;
        void this.toolCall(turn, agent, m.callId, m.tool, m.args);
      }
      return;
    }
    const steer = this.steering.get(m.id);
    if (steer) {
      this.steerEvent(steer, m.event);
      return;
    }
    if (!turn || m.id !== turn.id) return;
    if (m.agent) this.agentEvent(turn, m.agent, m.event);
    else this.event(turn, turn.lead, m.event);
  }

  private steerEvent(line: Outcome, event: LlmEvent) {
    if (event.kind === 'steered') {
      this.steering.delete(line.id);
      if (this.turn?.id === event.target)
        for (const url of requestAssetUrls(line.text)) this.turn.assetUrls.add(url);
      this.requests.upsert({
        ...line,
        status: 'merged',
        live: false,
        message: '→ added to the running request',
      });
      this.requests.tell({ kind: 'added', request: this.turn?.id ?? null, line });
      if (this.turn) this.step(this.turn, this.turn.lead, `you added: “${line.text.slice(0, 60)}”`);
    } else if (event.kind === 'done') {
      // The bridge refused it: it would be refused as a request of its own too.
      if (event.status === 'failed' && event.error.code === 'refused') {
        this.steering.delete(line.id);
        // Its sketch did not reach the AI: the marks are new marks again, not the request's.
        const turn = this.turn;
        if (turn && line.sketch?.parts.length)
          turn.sketch = turn.sketch.filter(p => !line.sketch!.parts.includes(p));
        if (line.sketch?.ids?.length) {
          this.session.markSent(line.sketch.ids, line.id);
          this.session.releaseSent(line.id, true);
        }
        const failure = this.bridge.wording.failure(
          event.status === 'failed' ? event.error : undefined,
        );
        this.requests.upsert({
          ...line,
          status: 'failed',
          live: false,
          message: failure.message,
          fix: failure.fix,
        });
        return;
      }
      // Too late for the request: it runs next, unless the request was stopped.
      if (this.turn?.stopping) this.notAdded(line);
      else this.later(line);
    }
  }

  /** An addition to a request that was stopped before it took the addition in: it does not run. */
  private notAdded(line: Outcome) {
    this.steering.delete(line.id);
    this.requests.upsert({
      ...line,
      status: 'stopped',
      live: false,
      message: 'Not added: the request was stopped first.',
    });
  }

  private async toolCall(turn: Turn, agent: Agent, callId: string, tool: string, args: unknown) {
    let pending = agent.calls.get(callId);
    if (!pending) {
      pending = this.runTool(turn, agent, callId, tool, args);
      agent.calls.set(callId, pending);
    }
    let output = await pending;
    // A picture too large for the bridge would lose the whole result: send the words without it.
    if (output.imageDataUrl && output.imageDataUrl.length > MAX_TOOL_IMAGE)
      output = {
        ...output,
        imageDataUrl: undefined,
        text: `${output.text}\n(The picture was too large to send.)`,
      };
    if (this.turn === turn) this.bridge.toolResult(turn.id, callId, output);
  }

  private async runTool(
    turn: Turn,
    agent: Agent,
    callId: string,
    tool: string,
    args: unknown,
  ): Promise<ToolOutput> {
    agent.tools++;
    const activity = TOOL_ACTIVITY[tool] ?? 'working…';
    agent.activeTools.set(callId, activity);
    this.activity(turn, agent, activity);
    this.requests.tell({
      kind: 'tool',
      request: turn.id,
      call: callId,
      tool,
      sub: agent !== turn.lead,
    });
    const output = await agent.ws.call(tool, args);
    agent.activeTools.delete(callId);
    this.requests.tell({ kind: 'tool.done', request: turn.id, call: callId, ok: output.success });
    if (this.turn !== turn) return output;
    // Parallel checks append to one history. Consume each finished step once.
    const added = agent.ws.steps.slice(agent.reportedSteps);
    agent.reportedSteps = agent.ws.steps.length;
    if (agent.ws.screenTouched && !turn.line.screen) this.update(turn, { screen: true });
    const step = added.length
      ? added.join(' · ')
      : (TOOL_DONE[tool] ??
        (output.success
          ? ''
          : tool === 'kit_apply_ops'
            ? 'an edit was refused'
            : 'a step did not work'));
    if (tool === 'kit_finish' && agent === turn.lead && agent.ws.summary)
      this.update(turn, { label: agent.ws.summary });
    if (step) this.step(turn, agent, step);
    if (!turn.stopping)
      this.activity(turn, agent, [...agent.activeTools.values()].at(-1) ?? 'thinking…');
    return output;
  }

  /** What the runtime says about a sub-agent. */
  private agentEvent(turn: Turn, id: string, event: LlmEvent) {
    if (event.kind === 'agent') {
      const agent = this.subAgent(turn, id, event.state === 'started' ? event.name : undefined);
      if (event.state === 'ended') this.agentEnded(turn, agent, event.status ?? 'completed');
      return;
    }
    this.event(turn, this.subAgent(turn, id), event);
  }

  private agentEnded(
    turn: Turn,
    agent: Agent,
    status: 'completed' | 'interrupted' | 'failed',
    error?: string,
  ) {
    if (agent.status !== 'working') return;
    agent.status =
      status === 'completed' ? 'done' : status === 'interrupted' ? 'stopped' : 'failed';
    agent.ended = performance.now();
    agent.activity = undefined;
    if (agent.status === 'failed') agent.error = error ?? 'It failed.';
    const seconds = ((agent.ended - agent.started) / 1000).toFixed(1);
    this.step(
      turn,
      turn.lead,
      `${agent.name} ${agent.status === 'done' ? 'finished' : agent.status === 'stopped' ? 'stopped' : 'failed'} (${seconds} s)`,
    );
    this.compilers.get(agent.id)?.dispose();
    this.compilers.delete(agent.id);
    this.bridge.telemetry({
      kind: 'llm-agent',
      request: turn.id,
      name: agent.name,
      status: agent.status,
      scope: agent.holding ? shortScope(agent.holding.scope) : undefined,
      startMs: Math.round(agent.started - turn.started),
      firstLandedMs:
        agent.firstLanded === null ? null : Math.round(agent.firstLanded - agent.started),
      ms: Math.round(agent.ended - agent.started),
      tools: agent.tools,
      landed: agent.ws.landed,
      refused: agent.ws.refused,
      tokens: agent.usage,
      error: agent.error,
    });
    this.syncLanes(turn);
  }

  private event(turn: Turn, agent: Agent, event: LlmEvent) {
    const lead = agent === turn.lead;
    switch (event.kind) {
      case 'thread':
        if (lead) {
          turn.fresh = event.fresh !== false;
          if (turn.newWork) {
            turn.newWork.thread = event.thread;
            return;
          }
          // A request about a patch that was replaced since (or brought back by an undo) leaves the conversation alone.
          if (
            this.session.doc.value.id === turn.work &&
            this.session.loadEpoch.value === turn.epoch
          )
            this.session.keepConversation(event.thread);
          if (event.fresh)
            this.step(
              turn,
              agent,
              `started a new conversation (the earlier one ${event.fresh === 'too-long' ? 'was too long for this model' : 'could not be opened'})`,
            );
        }
        return;
      case 'agent':
        return;
      case 'started':
        if (turn.newWork && lead) {
          if (turn.stopping) return;
          turn.newWork.opening = true;
          turn.newWork.open();
          turn.work = this.session.doc.value.id;
          turn.epoch = this.session.loadEpoch.value;
          if (turn.newWork.thread) this.session.keepConversation(turn.newWork.thread);
          turn.newWork = undefined;
          agent.ws = new LlmWorkspace(this.deps(turn, agent));
          this.lastStarted.set(turn.work, Date.now());
        }
        this.activity(turn, agent, 'thinking…');
        return;
      case 'delta':
        this.activity(turn, agent, 'responding…');
        agent.message += event.text;
        if (lead) this.update(turn, { reply: tail(agent.message) });
        return;
      case 'message':
        this.activity(turn, agent, 'responding…');
        if (lead) {
          agent.message = '';
          // The answer as written: only the stream while it comes in shows its end.
          this.update(turn, { reply: event.text });
        } else {
          agent.message = event.text;
          this.syncLanes(turn);
        }
        return;
      case 'activity':
        if (event.what === 'thinking') this.activity(turn, agent, 'thinking…');
        else {
          const said = this.bridge.wording.activity(event.what, event.detail);
          if (said) this.step(turn, agent, said);
        }
        return;
      case 'retrying':
        this.activity(turn, agent, this.bridge.wording.retrying(event.message));
        return;
      case 'usage':
        agent.usage = event.total;
        agent.spent = event.request ?? null;
        if (lead && event.window)
          turn.windowPercent = Math.min(
            100,
            Math.round(((event.last.input + event.last.cached) / event.window) * 100),
          );
        this.syncLanes(turn);
        return;
      case 'steered':
        return;
      case 'done':
        if (lead) this.finish(turn, event);
        else
          this.agentEnded(
            turn,
            agent,
            event.status,
            event.status === 'failed' ? event.error.message : undefined,
          );
        return;
    }
  }

  private finish(turn: Turn, done: Extract<LlmEvent, { kind: 'done' }>) {
    if (this.turn !== turn) return;
    // Stop can cross a successful first reply in transit. No work opened for
    // that conversation, so release it once the runtime has finished.
    if (turn.newWork?.thread && turn.newWork.thread !== this.session.conversation.value)
      void this.bridge.llmForget(turn.newWork.thread).catch(() => undefined);
    if (turn.stopping) for (const line of this.steering.values()) this.notAdded(line);
    // Sub-agents end with the request.
    for (const agent of turn.agents.values())
      if (agent.status === 'working')
        this.agentEnded(turn, agent, done.status === 'failed' ? 'failed' : 'interrupted');
    this.turn = null;
    this.busy.value = false;
    if (turn.stopTimer) clearTimeout(turn.stopTimer);
    for (const agent of turn.agents.values()) {
      this.compilers.get(agent.id)?.dispose();
      this.compilers.delete(agent.id);
    }
    const ms = Math.round(performance.now() - turn.started);
    const agents = this.agentsOf(turn);
    const landed = agents.some(a => a.ws.landed > 0);
    const steps = agents.flatMap(a => a.steps);
    const label = turn.lead.ws.summary ?? (landed ? describeSteps(steps) : undefined);
    // The screen project's changes of this request become one commit in the pod's git.
    if (agents.some(a => a.ws.projectTouched))
      void this.session.pod
        ?.commit(`den-kit AI: ${label ?? turn.line.text}`)
        .catch(() => undefined);
    const status = turn.stopping && done.status === 'completed' ? 'interrupted' : done.status;
    // What it changed stays, unless the person already took it back.
    const kept = landed && !turn.line.undone;
    // The request is over: its marks go, unless it did nothing with them (then they are new marks for another try).
    this.session.releaseSent(turn.id, status !== 'completed' && !landed);
    this.syncLanes(turn);
    if (status === 'completed')
      this.close(turn, {
        status: landed ? 'applied' : 'reply',
        ms,
        label,
        note:
          kept && turn.lead.ws.needsListen ? 'The AI did not check the final sound.' : undefined,
      });
    else if (status === 'interrupted')
      this.close(turn, {
        status: 'stopped',
        ms,
        label: landed ? label : undefined,
        message: turn.stopNote ?? this.bridge.wording.stopped(),
        note: kept ? keptNote(this.session.keys) : landed ? undefined : 'Nothing was changed.',
      });
    else {
      const error = done.status === 'failed' ? done.error : undefined;
      // The next request may start a new conversation, which has to hear of every edit by hand.
      if (error?.code === 'context') this.lastStarted.delete(turn.work);
      const failure = this.bridge.wording.failure(error);
      this.close(
        turn,
        {
          status: 'failed',
          ms,
          label: landed ? label : undefined,
          message: failure.message,
          fix: failure.fix,
          note: kept ? keptNote(this.session.keys) : undefined,
        },
        error?.code,
      );
    }
    this.next();
  }

  /** The request is over. `error`: the runtime's code for why it failed. */
  private close(turn: Turn, patch: Partial<Outcome>, error?: string) {
    const agents = this.agentsOf(turn);
    const tokens = agents.reduce((n, a) => n + (a.usage?.total ?? 0), 0);
    const line: Outcome = {
      ...turn.line,
      live: false,
      activity: undefined,
      ...(tokens ? { tokens } : {}),
      ...patch,
    };
    turn.line = line;
    this.show(turn);
    const spent = agents.flatMap(a => (a.spent ? [a.spent] : []));
    const sum = (of: 'input' | 'cached' | 'output' | 'reasoning') =>
      spent.reduce((n, used) => n + used[of], 0);
    this.requests.tell({
      kind: 'ended',
      request: turn.id,
      status: line.status,
      agents: turn.agents.size,
      tools: agents.reduce((n, a) => n + a.tools, 0),
      firstChangeMs: turn.firstChange === null ? null : Math.round(turn.firstChange - turn.started),
      tokens: spent.length
        ? {
            input: sum('input'),
            cached: sum('cached'),
            output: sum('output'),
            reasoning: sum('reasoning'),
          }
        : null,
      windowPercent: turn.windowPercent,
      fresh: turn.fresh,
      ...(error ? { error } : {}),
    });
    const end = performance.now();
    const work = agents.reduce((n, a) => n + ((a.ended ?? end) - a.started), 0);
    this.bridge.telemetry({
      kind: 'llm',
      id: turn.id,
      text: line.text,
      status: line.status,
      ms: line.ms,
      tools: agents.reduce((n, a) => n + a.tools, 0),
      landed: agents.reduce((n, a) => n + a.ws.landed, 0),
      steps: line.steps,
      message: line.message,
      agents: turn.agents.size,
      firstChangeMs: turn.firstChange === null ? null : Math.round(turn.firstChange - turn.started),
      workMs: Math.round(work),
      parallelism: line.ms ? Math.round((work / line.ms) * 100) / 100 : null,
      tokens: tokens || null,
      leadTokens: turn.lead.usage,
    });
  }

  private step(turn: Turn, agent: Agent, text: string) {
    if (agent === turn.lead) {
      this.update(turn, { steps: [...(turn.line.steps ?? []), text].slice(-MAX_STEPS) });
      return;
    }
    agent.steps = [...agent.steps, text].slice(-MAX_AGENT_STEPS);
    this.syncLanes(turn);
  }

  private activity(turn: Turn, agent: Agent, text: string) {
    if (agent === turn.lead) {
      if (!turn.stopping) turn.newWork?.progress?.(text);
      this.update(turn, { activity: text });
      return;
    }
    agent.activity = text;
    this.syncLanes(turn);
  }

  /** The sub-agents' lanes under the request line. */
  private syncLanes(turn: Turn) {
    if (!turn.agents.size) return;
    const now = performance.now();
    const agents: AgentLane[] = [...turn.agents.values()].map(a => ({
      id: a.id,
      name: a.name,
      color: a.color,
      status: a.status,
      activity: a.status === 'working' ? (a.activity ?? 'thinking…') : undefined,
      step: a.steps.at(-1),
      ms: Math.round((a.ended ?? now) - a.started),
      scope: a.holding ? shortScope(a.holding.scope) : '',
      tokens: a.usage?.total,
      message:
        a.status === 'failed'
          ? this.bridge.wording.failure(a.error === undefined ? undefined : { message: a.error })
              .message
          : a.message || undefined,
    }));
    this.update(turn, { agents });
  }

  private touch(agent: Agent, ids: string[]) {
    if (!ids.length) return;
    const now = performance.now();
    this.touches.value = [
      ...this.touches.value.filter(t => now - t.at < TOUCH_MS),
      { ids, color: agent.color, ink: agent.ink, name: agent.name, at: now },
    ];
  }

  private update(turn: Turn, patch: Partial<Outcome>) {
    if (this.turn !== turn) return;
    turn.line = { ...turn.line, ...patch, ms: Math.round(performance.now() - turn.started) };
    this.show(turn);
  }

  /** The request's line, in the panel of the work it is about (another work's panel does not show it). */
  private show(turn: Turn) {
    if (turn.newWork) {
      if (!turn.line.live)
        turn.newWork.failed(
          [turn.line.message, turn.line.fix].filter(Boolean).join(' ') ||
            'The request did not start. Try again.',
        );
      return;
    }
    if (this.session.doc.value.id === turn.work) this.requests.upsert(turn.line);
  }
}

const tail = (text: string) => (text.length > 700 ? `…${text.slice(-700)}` : text);
function describeSteps(steps: string[]): string {
  const edits = steps.filter(
    s =>
      !/^(read|looked|listened|skipped|you added|started|checking)/.test(s) &&
      !s.endsWith('not applied') &&
      !/ (finished|stopped|failed) \(\d/.test(s),
  );
  return edits.length ? edits.slice(-2).join(' · ').replace(/ ✓/g, '').slice(0, 120) : 'LLM edit';
}
