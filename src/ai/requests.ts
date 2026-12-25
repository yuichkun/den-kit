// The prompt and the requests of this session; what was said earlier in the
// work's conversation is read from the runtime, which keeps it. Every request
// goes to the LLM.
import { computed, shallowRef, watch } from 'vue';
import { withDeadline } from '../work/deadline.ts';
import type { AiSession } from './session.ts';
import { randomId } from '../work/schema.ts';
import type { Attachment } from './attachments.ts';
import type { SentSketch } from './sketch.ts';
import type { ConversationLine, TokenUsage } from '../host/ai.ts';

export type OutcomeStatus =
  | 'working'
  | 'applied'
  | 'nothing'
  | 'thinking'
  | 'reply'
  | 'stopped'
  | 'failed'
  | 'merged';
export type RouteKind = 'llm' | 'none';

/** The most characters a request carries; the prompt fields hold no more, so nothing is cut unseen. */
export const MAX_REQUEST = 1000;

export const NO_LLM_REASON = 'The AI is not available.';

export interface AgentLane {
  id: string;
  name: string;
  color: string;
  status: 'working' | 'done' | 'failed' | 'stopped';
  activity?: string;
  step?: string;
  ms: number;
  scope: string;
  tokens?: number;
  message?: string;
}

export interface Outcome {
  id: string;
  text: string;
  via?: 'typed' | 'voice';
  undone?: boolean;
  status: OutcomeStatus;
  route: RouteKind;
  ms: number;
  label?: string;
  note?: string;
  message?: string;
  txId?: string;
  live?: boolean;
  activity?: string;
  steps?: string[];
  reply?: string;
  fix?: string;
  screen?: boolean;
  attached?: Attachment[];
  where?: { path: string[]; part: string; name: string };
  agents?: AgentLane[];
  tokens?: number;
  sketch?: SentSketch;
}

/** What happens to the person's requests and to the AI's tool calls, for whoever follows along (src/editor/usage). */
export type RequestMoment =
  /** A request began to run. */
  | { kind: 'started'; request: string; line: Outcome }
  /** A request did not start: the AI could not take it. */
  | { kind: 'refused'; line: Outcome }
  /** What the person added reached the running request. */
  | { kind: 'added'; request: string | null; line: Outcome }
  | {
      kind: 'ended';
      request: string;
      status: OutcomeStatus;
      /** Sub-agents it started, and tool calls of all its agents. */
      agents: number;
      tools: number;
      /** From its start to its first change of the work. */
      firstChangeMs: number | null;
      /** What all its agents used; null when the runtime did not say. */
      tokens: Omit<TokenUsage, 'total'> | null;
      /** How full the context window was at its last model call, in percent. */
      windowPercent: number | null;
      /** It ran in a new conversation because the work's earlier one could not be opened or was too long. */
      fresh: boolean;
      /** The runtime's code for why it failed. */
      error?: string;
    }
  /** A tool call began (`call`: the runtime's id for it; `sub`: a sub-agent made it), and ended. */
  | { kind: 'tool'; request: string; call: string; tool: string; sub: boolean }
  | { kind: 'tool.done'; request: string; call: string; ok: boolean };

/** What was said earlier in a conversation, as request lines (the person's words, and what the AI said). */
export function earlierLines(lines: readonly ConversationLine[]): Outcome[] {
  const out: Outcome[] = [];
  for (const [i, line] of lines.entries()) {
    if (line.who === 'person')
      out.push({ id: `earlier-${i}`, text: line.text, status: 'reply', route: 'llm', ms: 0 });
    else if (out.length) {
      const last = out.at(-1)!;
      out[out.length - 1] = {
        ...last,
        reply: last.reply ? `${last.reply}\n${line.text}` : line.text,
      };
    }
  }
  return out;
}

export class AiRequests {
  readonly outcome = shallowRef<Outcome | null>(null);
  /** This session's requests about the open work. */
  readonly history = shallowRef<Outcome[]>([]);
  /** What was said before, in the open work's conversation. */
  readonly earlierRead = shallowRef<
    { is: 'idle' | 'loading' | 'failed' } | { is: 'read'; lines: Outcome[] }
  >({ is: 'idle' });
  readonly earlier = computed(() =>
    this.earlierRead.value.is === 'read' ? this.earlierRead.value.lines : [],
  );
  readonly session: AiSession;
  private followers = new Set<(moment: RequestMoment) => void>();

  constructor(session: AiSession) {
    this.session = session;
    // Another work opened, or the work starts afresh (a starter loaded over it, a new conversation):
    // its own requests and conversation show.
    const clear = () => {
      this.history.value = [];
      this.outcome.value = null;
      this.earlierRead.value = { is: 'idle' };
    };
    watch(() => session.doc.value.id, clear, { flush: 'sync' });
    watch(
      () => session.conversation.value,
      (thread, before) => {
        if (before === null) return;
        // A connection change or recovery can open a different conversation
        // for the same work while its request and additions are already visible.
        const pending = thread ? this.history.value.filter(line => line.live) : [];
        clear();
        for (const line of pending) this.upsert(line);
      },
      { flush: 'sync' },
    );
    // The work's conversation became known (read from the host's storage), or the runtime came online.
    watch(
      () => session.conversation.value,
      () => void this.readEarlier(),
    );
    watch(
      () => {
        const state = session.bridge?.state.value;
        return state?.connection === 'online' ? state.runtime.state : state?.connection;
      },
      () => void this.readEarlier(),
    );
    void this.readEarlier();
    session.onHistory((kind, tx) => {
      // Undoing or redoing a fresh start opens the conversation it left (what was said there shows).
      if (tx.replaced && tx.author.kind === 'human') {
        clear();
        void this.readEarlier();
        return;
      }
      if (tx.author.kind !== 'ai-llm') return;
      const past = this.history.value.find(
        o => o.txId === tx.id || (tx.author.kind === 'ai-llm' && o.id === tx.author.take),
      );
      if (kind === 'undo' && past && this.outcome.value?.id === past.id) this.outcome.value = null;
      if (past) this.remember({ ...past, undone: kind === 'undo' });
      session.bridge?.telemetry({
        kind: kind === 'undo' ? 'undo' : 'redo',
        author: tx.author.kind,
        trace: tx.author.trace,
        label: tx.label,
      });
    });
  }

  /** Read what was said earlier in the open work's conversation (the runtime keeps it); not this session's own requests. */
  async readEarlier() {
    const thread = this.session.conversation.value;
    const bridge = this.session.bridge;
    if (
      !thread ||
      bridge?.state.value.connection !== 'online' ||
      bridge.state.value.runtime.state === 'starting' ||
      bridge.state.value.runtime.state === 'error' ||
      this.earlierRead.value.is === 'read' ||
      this.earlierRead.value.is === 'loading' ||
      this.history.value.length
    )
      return;
    const reading = { is: 'loading' } as const;
    this.earlierRead.value = reading;
    const lines = await withDeadline(30_000, () => bridge.conversation(thread)).catch(() => null);
    if (this.earlierRead.value !== reading || this.session.conversation.value !== thread) return;
    this.earlierRead.value = lines
      ? { is: 'read', lines: earlierLines(lines).slice(-60) }
      : { is: 'failed' };
  }

  /** The part the person is inside: only while they look at the patch, the one place a part shows its insides. */
  where(): Outcome['where'] {
    if (this.session.seeingNow().view !== 'sound') return undefined;
    const path = this.session.partPath.value,
      doc = this.session.doc.value;
    const part = path.length ? doc.nodes[path.at(-1)!]?.part : undefined;
    return part && doc.parts[part]
      ? { path: [...path], part, name: doc.parts[part]!.name }
      : undefined;
  }

  upsert(outcome: Outcome) {
    const isNew = !this.history.value.some(o => o.id === outcome.id);
    this.remember(outcome);
    if (isNew || this.outcome.value?.id === outcome.id) this.outcome.value = outcome;
  }

  private remember(outcome: Outcome) {
    const list = this.history.value;
    const i = list.findIndex(o => o.id === outcome.id);
    this.history.value =
      i >= 0 ? [...list.slice(0, i), outcome, ...list.slice(i + 1)] : [...list, outcome].slice(-30);
  }

  run(
    raw: string,
    options: { via?: 'typed' | 'voice'; attached?: Attachment[]; sketch?: SentSketch } = {},
  ): Outcome {
    const text = raw.trim().slice(0, MAX_REQUEST);
    if (text && this.session.llm) return this.session.llm.run(text, options);
    const line: Outcome = {
      id: randomId('rq'),
      text,
      status: text ? 'failed' : 'nothing',
      route: text ? 'llm' : 'none',
      ms: 0,
      via: options.via,
      attached: options.attached?.length ? options.attached : undefined,
      ...(options.sketch ? { sketch: options.sketch } : {}),
      message: text ? NO_LLM_REASON : 'Type what you want to make or change.',
    };
    this.upsert(line);
    if (text) this.tell({ kind: 'refused', line });
    return line;
  }

  /** Follow what happens to requests and tool calls. Returns a function that stops following. */
  follow(listener: (moment: RequestMoment) => void): () => void {
    this.followers.add(listener);
    return () => this.followers.delete(listener);
  }

  /** Something happened to a request (src/ai/llm.ts says so). A follower that fails does not stop the request. */
  tell(moment: RequestMoment) {
    for (const follower of this.followers) {
      try {
        follower(moment);
      } catch {
        /* the follower missed it */
      }
    }
  }
}
