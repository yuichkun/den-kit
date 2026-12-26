// The page receives public state and opaque route IDs. Each host owns the runtime,
// credentials, model selection, and lifetime of its conversations.
import type { Ref } from 'vue';
import type { Absent, ScreenCapture } from './index.ts';

export interface AICapabilities {
  /** Check the latest sound and screen before accepting a completion. */
  verifyEdits?: boolean;
  images: boolean;
  subAgents: number;
  webSearch: boolean;
  conversations: 'kept' | 'while-open';
}

export interface PlanLimit {
  usedPercent: number;
  /** Unix time in seconds, if reported. */
  resetsAt: number | null;
}

export type RuntimeStatus =
  | { state: 'starting' }
  | { state: 'setup'; fix: string }
  | { state: 'error'; detail: string; fix?: string }
  | {
      state: 'ok';
      model: string;
      capabilities: AICapabilities;
      plan: {
        name: string;
        rateLimit: PlanLimit | null;
      } | null;
    };

export type AIState =
  | { connection: 'connecting' }
  | { connection: 'offline' | 'refused'; detail: string }
  | { connection: 'online'; runtime: RuntimeStatus };

export interface AIWay {
  id: string;
  kind: 'sign-in' | 'key' | 'local' | 'account';
  name: string;
  note?: string;
  enableLabel?: string;
  usage: boolean;
  /** The account a sign-in way is signed in to, as the person knows it. */
  account?: string;
  /** What the way uses when it is in use: the model's name, the effort, and the speed's name ('' is standard). */
  choice?: { model: string; effort: string; speed: string };
  state:
    | { is: 'off' }
    | { is: 'on'; setupError?: string }
    | { is: 'turning-on'; step: 'starting' | 'waiting' | 'checking' | 'canceling' }
    | { is: 'error'; message: string };
}

export interface AccessInfo {
  ways: AIWay[];
  using: string | null;
  aiBusy: boolean;
}

export interface AIAccess {
  info(): Promise<AccessInfo>;
  turnOn(way: string): Promise<void>;
  cancel(way: string): Promise<void>;
  use(way: string): Promise<void>;
  remove(way: string): Promise<void>;
  reconnect(): Promise<void>;
  openUsage(way: string): Promise<void>;
}

/** Tokens, as the runtime counts them for one conversation. */
export interface TokenUsage {
  input: number;
  cached: number;
  output: number;
  reasoning: number;
  total: number;
}
/** What a kit_* tool returns to the model (the page runs the tools; see src/ai/llm-workspace.ts). */
export interface ToolOutput {
  success: boolean;
  text: string;
  imageDataUrl?: string;
}
export interface LlmError {
  message: string;
  code?: string;
  fix?: string;
}
/** Progress of one LLM request (`id`), in order. Exactly one `done` ends it. */
export type LlmEvent =
  /**
   * The conversation this turn runs in. `fresh`: why the AI starts without what was said in the one
   * asked for: it could not be opened, or its last request was too long for this model.
   */
  | { kind: 'thread'; thread: string; fresh: false | 'unopened' | 'too-long' }
  /** A sub-agent the request's AI started (the runtime's id for it), and when it ends. */
  | { kind: 'agent'; agent: string; name: string; state: 'started' }
  | {
      kind: 'agent';
      agent: string;
      name: string;
      state: 'ended';
      status: 'completed' | 'interrupted' | 'failed';
    }
  /**
   * Tokens the turn's conversation has used so far (all of it, and the last model call), and what this
   * request used of them when the runtime can tell.
   */
  | {
      kind: 'usage';
      total: TokenUsage;
      last: TokenUsage;
      window: number | null;
      request?: TokenUsage;
    }
  | { kind: 'started'; turn: string }
  | { kind: 'delta'; text: string }
  | { kind: 'message'; text: string }
  /** thinking, or something den-kit refused (a shell command, a file change, …). */
  | { kind: 'activity'; what: string; detail?: string }
  | { kind: 'retrying'; message: string }
  /** A steer request reached the running turn. */
  | { kind: 'steered'; target: string }
  | { kind: 'done'; status: 'completed' | 'interrupted'; ms: number; rateLimit?: PlanLimit }
  | { kind: 'done'; status: 'failed'; error: LlmError; ms: number; rateLimit?: PlanLimit };

export const MAX_TOOL_TEXT = 100_000;
export const MAX_TOOL_IMAGE = 2_000_000;
export const MAX_INSTRUCTIONS = 60_000;
/** A request's text, and den-kit's notes that come with it. */
export const MAX_LLM_TEXT = 40_000;
/** Pictures that come with a request or an addition (a sketch over the screen). */
export const MAX_LLM_IMAGES = 4;
/** What comes with the person's words: den-kit's notes about the moment, sent before them, and pictures. */
export interface LlmStartOptions {
  context?: string;
  images?: string[];
}

/** One message of a conversation, as the runtime keeps it. */
export interface ConversationLine {
  who: 'person' | 'ai';
  text: string;
}

/** What den-kit hears about its requests: their progress, the runtime's tool calls, and errors. */
export type LlmInbound =
  /** `agent`: the sub-agent the event is about (none: the request's own AI). */
  | { t: 'llm.event'; id: string; event: LlmEvent; agent?: string }
  /**
   * Run a kit_* tool for request `id` and answer with toolResult (the same callId may arrive again after
   * a reconnect). `agent`: the sub-agent that called it (none: the request's own AI).
   * `deadline`: when the host stops waiting, in Unix milliseconds.
   */
  | {
      t: 'tool.call';
      id: string;
      callId: string;
      tool: string;
      args: unknown;
      agent?: string;
      deadline?: number;
    }
  | { t: 'error'; message: string; ref: string }
  /** `running`: the requests the host still knows after a reconnect (others were lost). */
  | { t: 'welcome'; running: string[] };

/** How the host words what happens to requests, for the people who use it. */
export interface AIWording {
  /** Show what developers need: token counts, the runtime's own messages, sub-agents by that name. */
  technical: boolean;
  /** Why no request can be sent now. */
  unavailable(state: AIState): string;
  /** A failed request: what happened, and what the person can do. */
  failure(error: LlmError | undefined): { message: string; fix?: string };
  /** A request that was stopped. */
  stopped(): string;
  /** The runtime did or tried something besides thinking; null says nothing. */
  activity(what: string, detail?: string): string | null;
  retrying(message: string): string;
}

/** The model, how hard it thinks and how fast it answers, as den-kit shows them. */
export interface AISettingsInfo {
  settings: AISettings;
  models: AIModel[];
  /** The runtime's state: the settings wait while it starts. */
  runtime: RuntimeStatus;
  /** A request is running. A choice made now applies from the next request. */
  aiBusy: boolean;
  /** What the host says about the settings, such as how long a choice lasts. */
  note?: string;
}
export interface AISettings {
  model: string;
  effort: string;
  /** One of the model's speeds, by id; '' is the standard speed. */
  speed: string;
}
/** A speed besides the standard one, as the runtime names and describes it. */
export interface AISpeed {
  id: string;
  name: string;
  description: string;
}
export interface AIModel {
  id: string;
  name: string;
  isDefault: boolean;
  efforts: string[];
  /** Empty when only the standard speed is offered. */
  speeds: AISpeed[];
}

/** Choosing the model, how hard it thinks and how fast it answers inside den-kit, when the host lets the person do that here. */
export interface AISettingsControl {
  /** Null while there is nothing to choose (the AI is off or out of reach). */
  info(): Promise<AISettingsInfo | null>;
  save(settings: AISettings): Promise<AISettingsInfo>;
}

export interface AI {
  readonly state: Readonly<Ref<AIState>>;
  start(): void;
  stop(): void;
  restart(): boolean;
  onLlm(listener: (message: LlmInbound) => void): () => void;
  llmStart(
    id: string,
    text: string,
    instructions: string,
    thread?: string,
    options?: LlmStartOptions & { workspace: boolean; newWork?: boolean },
  ): boolean;
  llmSteer(id: string, target: string, text: string, options?: LlmStartOptions): boolean;
  llmStop(id: string): boolean;
  /** Resolves once the runtime no longer has the conversation. */
  llmForget(thread: string): Promise<void>;
  conversation(thread: string): Promise<ConversationLine[] | null>;
  toolResult(id: string, callId: string, output: ToolOutput): boolean;
  telemetry(record: Record<string, unknown>): void;
  readonly wording: AIWording;
  readonly settings: AISettingsControl;
  /** Connecting and choosing the ways the AI is reached, where the host lets the person do that here. */
  readonly access: AIAccess | Absent;
  /** Pictures of den-kit as the person sees it. */
  readonly screenCapture: ScreenCapture | Absent;
}
